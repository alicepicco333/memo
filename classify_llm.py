"""
Second classification of the Know Your Meme dataset with an LLM agreement pipeline.

The CLIP pass (classify_images.py) labels each image with zero-shot similarity scores.
This script asks three local open-weight vision-language models (three labs, three
vision encoders) the same questions, with the same written class definitions, and keeps
a label only where the models agree. Items where all three disagree go to an
adjudication step. Everything runs locally through llama.cpp, so there is no API cost.

Pipeline
  1. serve <judge>      download the judge's GGUF files (once) and start llama-server
  2. judge <judge>      label every image; votes go to llm_classification/votes/<judge>.jsonl
  3. aggregate          majority vote per field -> llm_classification/classifications_llm.json
  4. adjudicate         re-ask the adjudicator model on fields with no majority
  5. aggregate          again, to fold the adjudicated labels in
  6. report             agreement statistics and comparison with CLIP -> report.md
  7. audit              blind labelling page for a gold sample (audit.html)
     report --gold FILE precision of CLIP and of the LLM consensus against the gold sample
  run-all               steps 1 to 6 for everything still to do (run_llm_classification.bat)
  drop <judge>          delete a judge's model files (disk space)

Fields (same ontology classes as the CLIP pass)
  hasImageType      Photograph | Drawing | Illustration | Cartoon | Painting
  hasTextPresence   ContainsText | NoText
  hasSubjectMatter  PersonPresent | AnimalPresent | CharacterPresent | ObjectOnly | TextOnly | MultipleSubjects
  hasPersonType     PublicFigure | UnknownPerson | NoPerson   (compares with clipPublicFigureScore)
hasColorMode and all metadata fields are copied from classifications.json unchanged.
"""

import argparse
import base64
import collections
import concurrent.futures as cf
import ctypes
import datetime as dt
import hashlib
import io
import json
import math
import os
import random
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image

# ── Paths ──────────────────────────────────────────────────────────────────────

HERE = Path(__file__).resolve().parent
OUT_DIR = HERE / "llm_classification"
VOTES_DIR = OUT_DIR / "votes"
LLAMA_DIR = Path(os.environ.get("MEMO_LLAMA_DIR", Path.home() / "llama.cpp"))
SERVER = "http://127.0.0.1:8090"
USER_AGENT = "memo-classifier/1.0"  # project-only, no contact details
KEEP_FREE_GB = 4.0  # never let a model download take the disk below this
MIN_FREE_GB = 2.0   # labelling pauses below this
NEED_RAM_GB, NEED_COMMIT_GB = 4, 8  # free memory needed before a model is loaded (Gemma measured: 3.2 and 4.1)
MAX_UNLABELLED = 25  # run-all moves on if a judge could not answer for this few images
MIN_BATTERY = 50    # labelling pauses below this percentage when not plugged in


def find_data_dir():
    """The scraped data (metadata.json, images_flat/, classifications.json) is gitignored,
    so it lives in the main checkout. Walk up from this file until it is found; this works
    from the repo root and from a worktree under .claude/worktrees/."""
    for d in [HERE, *HERE.parents]:
        if (d / "metadata.json").exists() and (d / "images_flat").is_dir():
            return d
    sys.exit("Could not find metadata.json + images_flat/ in this folder or any parent.")


# ── Judges ─────────────────────────────────────────────────────────────────────
# Three model families with different vision encoders, so their errors are as
# independent as an 8 GB laptop GPU allows. Q4 quantisation keeps each under ~6 GB.

JUDGES = {
    "gemma4-e4b": {
        "label": "Gemma 4 E4B-it (Google DeepMind)",
        "repo": "ggml-org/gemma-4-E4B-it-GGUF",
        "model": "gemma-4-E4B-it-Q4_0.gguf",
        "mmproj": "mmproj-gemma-4-E4B-it-Q8_0.gguf",
    },
    "internvl3-8b": {
        "label": "InternVL3-8B-Instruct (Shanghai AI Lab)",
        "repo": "ggml-org/InternVL3-8B-Instruct-GGUF",
        "model": "InternVL3-8B-Instruct-Q4_K_M.gguf",
        "mmproj": "mmproj-InternVL3-8B-Instruct-Q8_0.gguf",
        "server_args": ["--load-mode", "none"],  # measured: RAM 4.8 -> 1.0 GB, same speed
    },
    "qwen3vl-8b": {
        "label": "Qwen3-VL-8B-Instruct (Alibaba Qwen)",
        "repo": "Qwen/Qwen3-VL-8B-Instruct-GGUF",
        "model": "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
        "mmproj": "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf",
    },
}
JUDGE_ORDER = ["gemma4-e4b", "internvl3-8b", "qwen3vl-8b"]
ADJUDICATOR = "qwen3vl-8b"

# ── Label schema ───────────────────────────────────────────────────────────────

FIELDS = {
    # json key       ontology property    labels
    "image_type":    ("hasImageType",     ["Photograph", "Drawing", "Illustration", "Cartoon", "Painting"]),
    "text_presence": ("hasTextPresence",  ["ContainsText", "NoText"]),
    "subject":       ("hasSubjectMatter", ["PersonPresent", "AnimalPresent", "CharacterPresent",
                                           "ObjectOnly", "TextOnly", "MultipleSubjects"]),
    "person":        ("hasPersonType",    ["PublicFigure", "UnknownPerson", "NoPerson"]),
}

DEFINITIONS = {
    "image_type": """image_type: the visual medium or rendering technique of the main picture. Judge the picture itself, not what was added to it: a photo stays Photograph when captions, tweets, stickers, arrows, filters or collage frames are added.
- Photograph: photos and video stills of the real world, including film and TV stills with real actors, screenshots of videos, edited photos and collages of photos.
- Drawing: hand-drawn or sketch-like line work: pencil, ink, MS Paint, stick figures, rage-comic faces, simple doodles.
- Illustration: polished digital or print artwork, graphic design, logos, and digital interface graphics such as screenshots of posts, chats, maps or websites, or text on a plain background.
- Cartoon: stills from 2D or 3D animation, comic strips, anime or manga, and video game graphics, including realistic 3D games.
- Painting: an oil, acrylic or watercolour painting, including classical artworks.
If several apply, choose the one that covers most of the image.""",
    "text_presence": """text_presence: is there readable text in the image?
- ContainsText: readable words, letters or numbers are part of the image (captions, overlays, speech bubbles, signs, interface text).
- NoText: no readable text, or only a tiny website watermark in a corner.""",
    "subject": """subject: the kind of thing the image is mainly about. Captions and text overlays do not change it (a captioned photo of a person is PersonPresent). Objects that are held or in the background do not count. The number does not matter: two men, a crowd or a collage of several people is PersonPresent, three cats are AnimalPresent, a group of cartoon characters is CharacterPresent.
- PersonPresent: one or more human beings, photographed, painted or realistically drawn, including actors in film stills, or part of a body.
- AnimalPresent: one or more real animals.
- CharacterPresent: one or more fictional characters: cartoon, animated, comic, video game or mascot characters, puppets and costumes, stylised drawn faces such as rage comics, cartoon animals.
- ObjectOnly: only objects, food, vehicles, places, scenery or abstract graphics; no people, animals or characters.
- TextOnly: the image is essentially text (a post, a chat, a caption, a sign) with no people, animals or characters; small profile pictures do not count.
- MultipleSubjects: only when two DIFFERENT kinds among person, animal and character share the focus, for example a person next to a dog, or a real person next to a cartoon character.""",
    "person": """person: is a real person shown, and are they famous?
- PublicFigure: a real person who is recognisably famous (celebrity, politician, athlete, streamer, historical figure).
- UnknownPerson: real people who are not recognisably famous.
- NoPerson: no real person is shown (drawn or fictional characters do not count).""",
}

JUDGE_PROMPT = (
    "You are annotating meme images for a research ontology. Look only at the image and "
    "fill in every JSON field.\n\n"
    "visible: name what is shown, in at most 20 words.\n\n"
    + "\n\n".join(DEFINITIONS[f] for f in FIELDS)
)

JUDGE_SCHEMA = {
    "type": "object",
    "properties": {
        "visible": {"type": "string", "maxLength": 160},
        **{f: {"type": "string", "enum": labels} for f, (_, labels) in FIELDS.items()},
    },
    "required": ["visible", *FIELDS],
    "additionalProperties": False,
}

PROMPT_VERSION = hashlib.sha256(
    (JUDGE_PROMPT + json.dumps(JUDGE_SCHEMA, sort_keys=True)).encode()
).hexdigest()[:12]

# Random sample (seed 11) used to test and tighten the definitions on 2026-12-19.
# These images are left out when accuracy is scored against the gold sample.
PILOT_IDS = {123, 247, 293, 344, 488, 518, 743, 772, 1162, 1291, 1513, 1526, 1556, 1559, 1601, 1915, 1982,
             2410, 2486, 2673, 3246, 3609, 3659, 3702, 3706, 3711, 3801, 3815, 3898, 4095, 4161, 4194, 4253,
             4329, 4413, 4586, 4812, 4842, 4878, 4913}

MAX_SIDE = 768  # images are downscaled to this before sending (speed; KYM images are rarely larger)

# ── Small helpers ──────────────────────────────────────────────────────────────


def load_json(p):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def write_json(p, obj):
    p = Path(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)


def read_jsonl(p):
    out = []
    if Path(p).exists():
        with open(p, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except json.JSONDecodeError:
                        pass  # a line cut by a crash; the item is redone
    return out


def image_path(data, filename):
    """images_flat/<filename>; falls back to the same name with another extension
    (0527 is stored as .gif while metadata says .jpg). None if there is no file."""
    p = data / "images_flat" / filename
    if p.exists():
        return p
    for ext in (".jpg", ".jpeg", ".png", ".gif", ".webp"):
        q = p.with_suffix(ext)
        if q.exists():
            return q
    return None


def image_data_url(path, max_side=MAX_SIDE, quality=90):
    img = Image.open(path)
    img.seek(0)  # first frame of GIFs
    img = img.convert("RGB")
    img.thumbnail((max_side, max_side), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def post_json(url, payload, timeout=180):
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode(), method="POST",
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def chat(server, content, schema, max_tokens, seed=7):
    payload = {
        "messages": [{"role": "user", "content": content}],
        "temperature": 0,
        "top_k": 1,
        "seed": seed,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_schema", "json_schema": {"name": "labels", "schema": schema}},
    }
    t0 = time.time()
    r = post_json(server.rstrip("/") + "/v1/chat/completions", payload)
    text = r["choices"][0]["message"]["content"]
    return json.loads(text), r.get("usage", {}), round(time.time() - t0, 2)


# ── serve / drop ───────────────────────────────────────────────────────────────


def model_paths(judge):
    j = JUDGES[judge]
    d = LLAMA_DIR / "models"
    return d / j["model"], d / j["mmproj"]


def download(repo, filename, dest):
    if dest.exists():
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://huggingface.co/{repo}/resolve/main/{filename}"
    part = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        need = int(r.headers.get("Content-Length", 0)) / 1e9
    have = shutil.disk_usage(dest.parent).free / 1e9 + (part.stat().st_size / 1e9 if part.exists() else 0)
    if have - need < KEEP_FREE_GB:
        sys.exit(f"{filename} needs {need:.1f} GB, {have:.1f} GB free: would leave under {KEEP_FREE_GB} GB")
    print(f"downloading {repo}/{filename}", flush=True)
    subprocess.run(["curl", "-L", "-sS", "-f", "-C", "-", "-A", USER_AGENT, "-o", str(part), url], check=True)
    os.replace(part, dest)


def server_command(judge, port=8090, ctx=8192, parallel=2):
    model, mmproj = model_paths(judge)
    return [str(LLAMA_DIR / "bin" / "llama-server.exe"), "-m", str(model), "--mmproj", str(mmproj),
            "--host", "127.0.0.1", "--port", str(port),
            "-ngl", "99", "-c", str(ctx), "--parallel", str(parallel),
            "-fa", "on", "--no-webui", "--reasoning-budget", "0",
            "-cram", "0",  # no prompt cache in RAM: the default may take 8 GB
            *JUDGES[judge].get("server_args", [])]


def fetch_model(judge):
    j = JUDGES[judge]
    model, mmproj = model_paths(judge)
    download(j["repo"], j["model"], model)
    download(j["repo"], j["mmproj"], mmproj)


def cmd_serve(args):
    fetch_model(args.judge)
    cmd = server_command(args.judge, args.port, args.ctx, args.parallel)
    print(" ".join(cmd), flush=True)
    sys.exit(subprocess.call(cmd))


def cmd_drop(args):
    for p in model_paths(args.judge):
        if p.exists():
            gb = p.stat().st_size / 1e9
            p.unlink()
            print(f"deleted {p.name} ({gb:.2f} GB)")


# ── judge ──────────────────────────────────────────────────────────────────────


def keep_awake(on=True):
    """Windows: no automatic sleep while labelling. Ends with the process."""
    if os.name == "nt":
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | (0x00000001 if on else 0))


class PowerStatus(ctypes.Structure):
    _fields_ = [("ac", ctypes.c_ubyte), ("flag", ctypes.c_ubyte), ("percent", ctypes.c_ubyte),
                ("saver", ctypes.c_ubyte), ("left", ctypes.c_ulong), ("full", ctypes.c_ulong)]


class MemoryStatus(ctypes.Structure):
    _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
        (n, ctypes.c_ulonglong) for n in ("ram", "ram_free", "commit", "commit_free", "virt", "virt_free", "ext")]


def wait_for_memory():
    """Before loading a model: wait until the laptop has room for it."""
    if os.name != "nt":
        return
    said = False
    while True:
        m = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
        ram, commit = m.ram_free / 2**30, m.commit_free / 2**30
        if ram >= NEED_RAM_GB and commit >= NEED_COMMIT_GB:
            return
        if not said:
            print(f"WAITING FOR MEMORY: {ram:.1f} GB RAM and {commit:.1f} GB total memory free, "
                  f"needs {NEED_RAM_GB} and {NEED_COMMIT_GB}. Close the browser, Claude sessions and "
                  f"dev servers; this starts by itself.", flush=True)
            said = True
        time.sleep(15)


def why_pause():
    """A reason to pause (battery or disk running low), or None."""
    free = shutil.disk_usage(HERE).free / 1e9
    if free < MIN_FREE_GB:
        return f"disk has {free:.1f} GB free"
    if os.name == "nt":
        ps = PowerStatus()
        if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(ps)) and ps.ac == 0 and ps.percent < MIN_BATTERY:
            return f"on battery, {ps.percent}%"
    return None


def wait_until_safe():
    reason = why_pause()
    if not reason:
        return
    print(f"PAUSED: {reason}", flush=True)
    keep_awake(False)
    while why_pause():
        time.sleep(30)
    keep_awake()
    print("RESUMED", flush=True)


def server_info(server):
    info = {}
    try:
        with urllib.request.urlopen(server.rstrip("/") + "/props", timeout=10) as r:
            p = json.loads(r.read())
        info["model_path"] = Path(p.get("model_path", "")).name
        info["build"] = p.get("build_info")
    except Exception:
        pass
    return info


def cmd_judge(args):
    data = find_data_dir()
    meta = load_json(data / "metadata.json")
    if args.ids:
        wanted = {int(x) for x in args.ids.split(",")}
        meta = [e for e in meta if e["id"] in wanted]
    if args.sample:
        meta = random.Random(args.seed).sample(meta, args.sample)
    if args.limit:
        meta = meta[: args.limit]

    out = Path(args.out) if args.out else VOTES_DIR / f"{args.judge}.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)
    done = {r["id"] for r in read_jsonl(out) if "labels" in r and r.get("prompt") == PROMPT_VERSION}
    absent = [e["id"] for e in meta if image_path(data, e["image_filename"]) is None]
    if absent:
        print(f"no image file for ids {absent}: skipped", flush=True)
    todo = [e for e in meta if e["id"] not in done and e["id"] not in absent]
    print(f"{args.judge}: {len(done)} done, {len(todo)} to do  (prompt {PROMPT_VERSION})", flush=True)
    info = server_info(args.server)
    print(f"server: {info}", flush=True)
    keep_awake()

    lock = threading.Lock()
    stats = {"n": 0, "err": 0, "t": 0.0}
    t_start = time.time()

    def work(entry):
        rec = {"id": entry["id"], "judge": args.judge, "prompt": PROMPT_VERSION}
        path = image_path(data, entry["image_filename"])
        try:
            if path is None:
                raise FileNotFoundError(entry["image_filename"])
            content = [
                {"type": "image_url", "image_url": {"url": image_data_url(path)}},
                {"type": "text", "text": JUDGE_PROMPT},
            ]
            labels, usage, secs = None, {}, 0
            for attempt in range(2):
                try:
                    labels, usage, secs = chat(args.server, content, JUDGE_SCHEMA, max_tokens=300)
                    break
                except (json.JSONDecodeError, KeyError):
                    if attempt:
                        raise
            rec.update(labels=labels, secs=secs,
                       tokens=[usage.get("prompt_tokens"), usage.get("completion_tokens")])
        except Exception as e:  # recorded and retried on the next run
            rec["error"] = f"{type(e).__name__}: {e}"[:300]
        with lock:
            with open(out, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            stats["n"] += 1
            stats["err"] += "error" in rec
            stats["t"] += rec.get("secs", 0)
            n = stats["n"]
            if n % args.every == 0 or n == len(todo):
                el = time.time() - t_start
                eta = el / n * (len(todo) - n)
                print(f"[{args.judge}] {n}/{len(todo)}  errors {stats['err']}  "
                      f"{el / n:.2f}s/img  eta {eta / 60:.0f} min", flush=True)
        return rec

    with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for k in range(0, len(todo), 20):
            wait_until_safe()
            list(ex.map(work, todo[k:k + 20]))
            if stats["n"] >= 20 and stats["err"] == stats["n"]:
                sys.exit("every request failed: is llama-server running?")
    print(f"[{args.judge}] finished: {stats['n']} labelled, {stats['err']} errors", flush=True)


# ── aggregate ──────────────────────────────────────────────────────────────────

AGREEMENT_KEY = {
    "image_type": "imageTypeAgreement",
    "text_presence": "textPresenceAgreement",
    "subject": "subjectMatterAgreement",
    "person": "personTypeAgreement",
}


def latest_votes(judge):
    """Last successful label per id for the current prompt version."""
    votes = {}
    for r in read_jsonl(VOTES_DIR / f"{judge}.jsonl"):
        if "labels" in r and r.get("prompt") == PROMPT_VERSION:
            votes[r["id"]] = r["labels"]
    return votes


def latest_adjudications():
    adj = {}
    for r in read_jsonl(OUT_DIR / "adjudication.jsonl"):
        if "choice" in r and r.get("prompt") == PROMPT_VERSION:
            adj[r["id"]] = r
    return adj


def vote(labels):
    """labels: list of the judges' labels for one field -> (label, status, count)."""
    c = collections.Counter(labels)
    (top, n), *_ = c.most_common()
    if n == len(labels):
        return top, "unanimous", n
    if n * 2 > len(labels):
        return top, "majority", n
    return None, "split", n


def cmd_aggregate(args):
    data = find_data_dir()
    clip = load_json(data / "classifications.json")
    filenames = {e["id"]: e["image_filename"] for e in load_json(data / "metadata.json")}
    judges = [j for j in JUDGE_ORDER if (VOTES_DIR / f"{j}.jsonl").exists()]
    votes = {j: latest_votes(j) for j in judges}
    adj = latest_adjudications()
    print("judges:", {j: len(v) for j, v in votes.items()}, " adjudications:", len(adj))

    out, missing = {}, 0
    for key, crec in sorted(clip.items(), key=lambda kv: int(kv[0])):
        iid = crec["id"]
        jv = {j: votes[j][iid] for j in judges if iid in votes[j]}
        if len(jv) < len(judges) or len(judges) < 3:
            missing += 1
            continue
        rec = {"id": iid, "imageFilename": filenames.get(iid)}
        rec.update({k: v for k, v in crec.items()
                    if k != "id" and not k.startswith("clip")
                    and k not in ("hasImageType", "hasTextPresence", "hasSubjectMatter", "ocrSnippet")})
        for f, (prop, _) in FIELDS.items():
            label, status, _n = vote([jv[j][f] for j in judges])
            if status == "split":
                a = adj.get(iid, {}).get("choice", {})
                if f in a:
                    label, status = a[f], "adjudicated"
                else:
                    label = "Unknown"
            rec[prop] = label
            rec[AGREEMENT_KEY[f]] = status
        # Same consistency rule as the CLIP pass: a TextOnly subject implies text.
        if rec["hasSubjectMatter"] == "TextOnly":
            rec["hasTextPresence"] = "ContainsText"
        rec["llmVotes"] = {j: {FIELDS[f][0]: jv[j][f] for f in FIELDS} | {"visible": jv[j].get("visible")}
                           for j in judges}
        if iid in adj:
            rec["llmAdjudication"] = {"model": ADJUDICATOR, "reasoning": adj[iid].get("reasoning"),
                                      "choice": adj[iid]["choice"]}
        out[key] = rec

    write_json(OUT_DIR / "classifications_llm.json", out)
    write_json(OUT_DIR / "run_info.json", {
        "method": "LLM agreement: three local vision-language models label each image "
                  "independently with the same definitions; majority vote per field; "
                  "fields with no majority are adjudicated by " + JUDGES[ADJUDICATOR]["label"] + ".",
        "judges": {j: JUDGES[j] for j in judges},
        "prompt_version": PROMPT_VERSION,
        "prompt": JUDGE_PROMPT,
        "image_max_side": MAX_SIDE,
        "items": len(out),
        "adjudicated_items": sum("llmAdjudication" in r for r in out.values()),
        "created": dt.datetime.now().isoformat(timespec="seconds"),
        "not_from_llm": "hasColorMode and all KYM metadata fields are copied from classifications.json",
    })
    print(f"classifications_llm.json: {len(out)} items, {missing} skipped (missing votes or image)")


# ── adjudicate ─────────────────────────────────────────────────────────────────


def split_cases():
    """(id, {field: candidate labels}) for items that still need a tie-break."""
    votes = {j: latest_votes(j) for j in JUDGE_ORDER}
    done = latest_adjudications()
    cases = []
    for iid in sorted(set.intersection(*(set(v) for v in votes.values())) - set(done)):
        split = {}
        for f in FIELDS:
            labels = [votes[j][iid][f] for j in JUDGE_ORDER]
            if vote(labels)[1] == "split":
                split[f] = sorted(set(labels), key=labels.index)
        if split:
            cases.append((iid, split))
    return cases


def cmd_adjudicate(args):
    data = find_data_dir()
    meta = {e["id"]: e for e in load_json(data / "metadata.json")}
    done, cases = latest_adjudications(), split_cases()
    print(f"adjudication: {len(done)} done, {len(cases)} to do", flush=True)
    out = OUT_DIR / "adjudication.jsonl"
    lock = threading.Lock()

    def work(case):
        iid, split = case
        cands = {f: c + (["Unknown"] if f == "subject" else []) for f, c in split.items()}
        text = (
            "Three annotators disagreed about this meme image. Decide which of their labels is "
            "correct, using the definitions below. First reason briefly about what is visible, "
            "then choose.\n\n"
            + "\n\n".join(DEFINITIONS[f] + "\nCandidates: " + ", ".join(cands[f]) for f in cands)
        )
        schema = {
            "type": "object",
            "properties": {
                "reasoning": {"type": "string", "maxLength": 500},
                "choice": {"type": "object",
                           "properties": {f: {"type": "string", "enum": c} for f, c in cands.items()},
                           "required": list(cands), "additionalProperties": False},
            },
            "required": ["reasoning", "choice"],
            "additionalProperties": False,
        }
        rec = {"id": iid, "prompt": PROMPT_VERSION, "candidates": cands}
        try:
            path = image_path(data, meta[iid]["image_filename"])
            content = [{"type": "image_url", "image_url": {"url": image_data_url(path)}},
                       {"type": "text", "text": text}]
            res, usage, secs = chat(args.server, content, schema, max_tokens=400)
            rec.update(reasoning=res["reasoning"], choice=res["choice"], secs=secs)
        except Exception as e:
            rec["error"] = f"{type(e).__name__}: {e}"[:300]
        with lock:
            with open(out, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        return rec

    n = 0
    with cf.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for rec in ex.map(work, cases):
            n += 1
            if n % 25 == 0 or n == len(cases):
                print(f"[adjudicate] {n}/{len(cases)}", flush=True)


# ── run-all ────────────────────────────────────────────────────────────────────


def start_server(judge):
    log = open(LLAMA_DIR / f"server-{judge}.log", "w", encoding="utf-8")
    proc = subprocess.Popen(server_command(judge), stdout=log, stderr=subprocess.STDOUT)
    for _ in range(300):
        if proc.poll() is not None:
            sys.exit(f"llama-server stopped while loading {judge}; see {log.name}")
        try:
            with urllib.request.urlopen(SERVER + "/health", timeout=3) as r:
                if r.status == 200:
                    return proc
        except OSError:
            pass
        time.sleep(1)
    proc.terminate()
    sys.exit(f"{judge} did not load within 5 minutes; see {log.name}")


def remaining(judge):
    data = find_data_dir()
    have = {e["id"] for e in load_json(data / "metadata.json") if image_path(data, e["image_filename"])}
    return len(have - set(latest_votes(judge)))


def with_server(judge, job):
    wait_until_safe()
    fetch_model(judge)
    wait_for_memory()
    print(f"loading {JUDGES[judge]['label']}", flush=True)
    proc = start_server(judge)
    try:
        job()
    finally:
        proc.terminate()
        proc.wait(timeout=60)


class Tee:
    """Print to the window and to llm_classification/run.log."""

    def __init__(self, path):
        self.out, self.log = sys.stdout, open(path, "a", encoding="utf-8")

    def write(self, text):
        self.out.write(text)
        self.log.write(text)

    def flush(self):
        self.out.flush()
        self.log.flush()


def cmd_run_all(args):
    """Everything that is still to do, in order. Safe to stop and start again at any point."""
    OUT_DIR.mkdir(exist_ok=True)
    sys.stdout = sys.stderr = Tee(OUT_DIR / "run.log")
    print(f"\n#### started {dt.datetime.now():%Y-%m-%d %H:%M}", flush=True)
    lock = socket.socket()  # held until the process ends
    try:
        lock.bind(("127.0.0.1", 8091))
    except OSError:
        sys.exit("The classification is already running in another window.")
    try:
        urllib.request.urlopen(SERVER + "/health", timeout=3)
        sys.exit("Something already answers on port 8090. Close that window first.")
    except OSError:
        pass
    opts = argparse.Namespace(server=SERVER, workers=2, limit=None, sample=None, ids=None, out=None,
                              every=100, seed=7)
    for judge in JUDGE_ORDER:
        left = remaining(judge)
        print(f"\n== {JUDGES[judge]['label']}: {left} images to do", flush=True)
        if left:
            with_server(judge, lambda: cmd_judge(argparse.Namespace(**{**vars(opts), "judge": judge})))
        left = remaining(judge)
        if left > MAX_UNLABELLED:
            sys.exit(f"{left} images still have no label from {judge}. Start again to retry them.")
        if left:
            print(f"note: {left} images got no valid answer from {judge}; they are left out of the result")
        if judge != ADJUDICATOR:
            cmd_drop(argparse.Namespace(judge=judge))
    if split_cases():
        print("\n== Tie-breaks", flush=True)
        with_server(ADJUDICATOR, lambda: cmd_adjudicate(opts))
    if split_cases():
        sys.exit(f"{len(split_cases())} tie-breaks failed. Start again to retry them.")
    cmd_drop(argparse.Namespace(judge=ADJUDICATOR))
    cmd_aggregate(args)
    cmd_report(argparse.Namespace(gold=None))
    print("\nALL DONE. Results: llm_classification/report.md", flush=True)


# ── statistics ─────────────────────────────────────────────────────────────────


def fleiss_kappa(rows, categories):
    """rows: list of label lists (one list of rater labels per item)."""
    N = len(rows)
    if not N:
        return float("nan")
    n = len(rows[0])
    counts = [collections.Counter(r) for r in rows]
    p = {c: sum(cn[c] for cn in counts) / (N * n) for c in categories}
    P = [(sum(v * v for v in cn.values()) - n) / (n * (n - 1)) for cn in counts]
    Pbar = sum(P) / N
    Pe = sum(v * v for v in p.values())
    return (Pbar - Pe) / (1 - Pe) if Pe < 1 else float("nan")


def cohen_kappa(a, b):
    N = len(a)
    if not N:
        return float("nan")
    po = sum(x == y for x, y in zip(a, b)) / N
    ca, cb = collections.Counter(a), collections.Counter(b)
    pe = sum(ca[k] * cb.get(k, 0) for k in ca) / (N * N)
    return (po - pe) / (1 - pe) if pe < 1 else float("nan")


def fmt(x, d=3):
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x:.{d}f}"


def pct(a, b):
    return f"{100 * a / b:.1f}%" if b else "n/a"


def md_table(header, rows):
    out = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def confusion(rows_lab, cols_lab, pairs):
    c = collections.Counter(pairs)
    return md_table(["CLIP \\ LLM", *cols_lab],
                    [[r, *[c.get((r, k), 0) for k in cols_lab]] for r in rows_lab])


def clip_person_type(crec):
    """CLIP never stored a person class, only P(PublicFigure) from a 3-way softmax.
    For comparison: PublicFigure above 0.5 (the same cut the CLIP pass uses for its veto)."""
    s = crec.get("clipPublicFigureScore")
    if s is None:
        return None
    return "PublicFigure" if s > 0.5 else "NotPublicFigure"


def cmd_report(args):
    data = find_data_dir()
    clip = load_json(data / "classifications.json")
    llm = load_json(OUT_DIR / "classifications_llm.json")
    about = load_json(OUT_DIR / "run_info.json")
    judges = list(about["judges"])
    votes = {j: latest_votes(j) for j in judges}
    ids = [r["id"] for r in llm.values()]
    L = []
    w = L.append

    w("# LLM agreement classification: report\n")
    w(f"Generated {dt.datetime.now():%Y-%m-%d %H:%M} by `classify_llm.py report`. "
      f"Prompt version `{about['prompt_version']}`, images downscaled to {about['image_max_side']} px.\n")
    w("## Judges\n")
    for j in judges:
        jj = about["judges"][j]
        secs = [r.get("secs", 0) for r in read_jsonl(VOTES_DIR / f"{j}.jsonl") if "labels" in r]
        w(f"- **{jj['label']}**: `{jj['repo']}` / `{jj['model']}` + `{jj['mmproj']}`"
          f" ({len(votes[j])} images, median {sorted(secs)[len(secs) // 2] if secs else 0:.1f} s per request)")
    w(f"\nAdjudicator for fields with no majority: {JUDGES[ADJUDICATOR]['label']}.\n")
    w(f"Items classified: **{len(llm)}** of {len(clip)}.\n")

    w("## Agreement between the three judges\n")
    rows = []
    for f, (prop, labels) in FIELDS.items():
        st = collections.Counter(r[AGREEMENT_KEY[f]] for r in llm.values())
        rr = [[votes[j][i][f] for j in judges] for i in ids]
        pair = []
        for a in range(len(judges)):
            for b in range(a + 1, len(judges)):
                pair.append(cohen_kappa([x[a] for x in rr], [x[b] for x in rr]))
        rows.append([prop, pct(st["unanimous"], len(llm)), pct(st["majority"], len(llm)),
                     pct(st["adjudicated"], len(llm)), pct(st["split"], len(llm)),
                     fmt(fleiss_kappa(rr, labels)), fmt(min(pair)) + " to " + fmt(max(pair))])
    w(md_table(["Field", "Unanimous", "2 of 3", "Adjudicated", "Unresolved", "Fleiss' kappa",
                "Pairwise Cohen's kappa"], rows))
    w("\nKappa reading (Landis and Koch): 0.41-0.60 moderate, 0.61-0.80 substantial, above 0.80 almost perfect.\n")

    w("### Each judge against the final label\n")
    rows = []
    for j in judges:
        rows.append([about["judges"][j]["label"],
                     *[pct(sum(votes[j][r["id"]][f] == r[prop] for r in llm.values()), len(llm))
                       for f, (prop, _) in FIELDS.items()]])
    w(md_table(["Judge", *[p for p, _ in FIELDS.values()]], rows))

    w("\n## Final label distribution: LLM consensus and CLIP\n")
    for f, (prop, labels) in FIELDS.items():
        if prop == "hasPersonType":
            continue
        lc = collections.Counter(r[prop] for r in llm.values())
        cc = collections.Counter(clip[k].get(prop) for k in llm)
        keys = labels + sorted((set(lc) | set(cc)) - set(labels), key=str)
        w(f"**{prop}**\n")
        w(md_table(["Label", "LLM", "CLIP"], [[k, lc.get(k, 0), cc.get(k, 0)] for k in keys]))
        w("")

    w("## CLIP compared with the LLM consensus\n")
    rows = []
    for f, (prop, labels) in FIELDS.items():
        if prop == "hasPersonType":
            continue
        pairs = [(clip[k].get(prop), r[prop]) for k, r in llm.items()]
        same = sum(a == b for a, b in pairs)
        rows.append([prop, pct(same, len(pairs)), fmt(cohen_kappa([a for a, _ in pairs], [b for _, b in pairs]))])
    pf = [(clip_person_type(clip[k]), "PublicFigure" if r["hasPersonType"] == "PublicFigure" else "NotPublicFigure")
          for k, r in llm.items()]
    rows.append(["public figure (CLIP score > 0.5)", pct(sum(a == b for a, b in pf), len(pf)),
                 fmt(cohen_kappa([a for a, _ in pf], [b for _, b in pf]))])
    w(md_table(["Field", "Same label", "Cohen's kappa"], rows))
    w("")
    for f, (prop, labels) in FIELDS.items():
        if prop == "hasPersonType":
            continue
        pairs = [(clip[k].get(prop), r[prop]) for k, r in llm.items()]
        rl = labels + sorted({x for p in pairs for x in p} - set(labels), key=str)
        w(f"**{prop}** (rows CLIP, columns LLM)\n")
        w(confusion(rl, rl, pairs))
        w("")
    w("**Public figure** (rows CLIP score > 0.5, columns LLM person type)\n")
    pairs = [(clip_person_type(clip[k]), r["hasPersonType"]) for k, r in llm.items()]
    cols = FIELDS["person"][1] + sorted({b for _, b in pairs} - set(FIELDS["person"][1]), key=str)
    w(confusion(["PublicFigure", "NotPublicFigure"], cols, pairs))
    w("")

    unk = [r for k, r in llm.items() if clip[k].get("hasSubjectMatter") == "Unknown"]
    if unk:
        c = collections.Counter(r["hasSubjectMatter"] for r in unk)
        w(f"CLIP left **{len(unk)}** subjects as Unknown (below its 0.40 confidence threshold). "
          "The LLM consensus labels them: " + ", ".join(f"{k} {v}" for k, v in c.most_common()) + ".\n")

    if args.gold:
        gold = load_json(args.gold)
        gold = {int(k): v for k, v in gold.get("labels", gold).items() if int(k) not in PILOT_IDS}
        w("## Accuracy against the gold sample\n")
        w(f"{len(gold)} images labelled by hand in `audit.html`, blind to both classifications.\n")
        rows = []
        key_of = {str(r["id"]): k for k, r in llm.items()}
        for f, (prop, _) in FIELDS.items():
            if prop == "hasPersonType":
                continue
            g = [(i, v[prop]) for i, v in gold.items() if v.get(prop) and str(i) in key_of]
            if not g:
                continue
            llm_ok = sum(llm[key_of[str(i)]][prop] == lab for i, lab in g)
            clip_ok = sum(clip[key_of[str(i)]].get(prop) == lab for i, lab in g)
            strict = [(i, lab) for i, lab in g if llm[key_of[str(i)]][AGREEMENT_KEY[f]] == "unanimous"]
            strict_ok = sum(llm[key_of[str(i)]][prop] == lab for i, lab in strict)
            rows.append([prop, len(g), pct(clip_ok, len(g)), pct(llm_ok, len(g)),
                         f"{pct(strict_ok, len(strict))} (n={len(strict)})"])
        w(md_table(["Field", "Gold items", "CLIP correct", "LLM consensus correct",
                    "LLM unanimous only"], rows))
        w("")

    (OUT_DIR / "report.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print(f"report written -> {OUT_DIR / 'report.md'}")


# ── audit page (blind gold labelling) ──────────────────────────────────────────


def cmd_audit(args):
    data = find_data_dir()
    meta = load_json(data / "metadata.json")
    meta = [e for e in meta if image_path(data, e["image_filename"])]
    rng = random.Random(args.seed)
    sample = sorted(rng.sample(meta, args.n), key=lambda e: e["id"])
    items = []
    for e in sample:
        url = image_data_url(image_path(data, e["image_filename"]), max_side=640, quality=82)
        items.append({"id": e["id"], "title": e["meme_url"].rsplit("/", 1)[-1], "src": url})
    fields = {FIELDS[f][0]: FIELDS[f][1] for f in ("image_type", "text_presence", "subject")}
    defs = {FIELDS[f][0]: DEFINITIONS[f] for f in ("image_type", "text_presence", "subject")}
    html = (HERE / "llm_classification" / "audit_template.html").read_text(encoding="utf-8")
    html = (html.replace("/*ITEMS*/[]", json.dumps(items))
                .replace("/*FIELDS*/{}", json.dumps(fields))
                .replace("/*DEFS*/{}", json.dumps(defs))
                .replace("/*SEED*/0", str(args.seed)))
    (OUT_DIR / "audit.html").write_text(html, encoding="utf-8")
    print(f"audit.html written with {len(items)} images (seed {args.seed})")


# ── CLI ────────────────────────────────────────────────────────────────────────


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("run-all", help="everything still to do: three judges, tie-breaks, report")
    s.set_defaults(fn=cmd_run_all)

    s = sub.add_parser("serve", help="download a judge and run llama-server")
    s.add_argument("judge", choices=JUDGES)
    s.add_argument("--port", type=int, default=8090)
    s.add_argument("--ctx", type=int, default=8192)
    s.add_argument("--parallel", type=int, default=2)
    s.set_defaults(fn=cmd_serve)

    s = sub.add_parser("drop", help="delete a judge's model files")
    s.add_argument("judge", choices=JUDGES)
    s.set_defaults(fn=cmd_drop)

    s = sub.add_parser("judge", help="label images with the running judge")
    s.add_argument("judge", choices=JUDGES)
    s.add_argument("--server", default="http://127.0.0.1:8090")
    s.add_argument("--workers", type=int, default=2)
    s.add_argument("--limit", type=int)
    s.add_argument("--sample", type=int, help="random sample of N items (pilot)")
    s.add_argument("--seed", type=int, default=7)
    s.add_argument("--ids", help="comma-separated ids")
    s.add_argument("--out", help="votes file (default llm_classification/votes/<judge>.jsonl)")
    s.add_argument("--every", type=int, default=50, help="progress line every N items")
    s.set_defaults(fn=cmd_judge)

    s = sub.add_parser("aggregate", help="majority vote -> classifications_llm.json")
    s.set_defaults(fn=cmd_aggregate)

    s = sub.add_parser("adjudicate", help="resolve fields with no majority")
    s.add_argument("--server", default="http://127.0.0.1:8090")
    s.add_argument("--workers", type=int, default=2)
    s.set_defaults(fn=cmd_adjudicate)

    s = sub.add_parser("report", help="agreement and CLIP comparison -> report.md")
    s.add_argument("--gold", help="gold_labels.json exported from audit.html")
    s.set_defaults(fn=cmd_report)

    s = sub.add_parser("audit", help="blind labelling page for a random gold sample")
    s.add_argument("--n", type=int, default=150)
    s.add_argument("--seed", type=int, default=2026)
    s.set_defaults(fn=cmd_audit)

    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
