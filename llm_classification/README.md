# Second classification: LLM agreement pipeline

A second pass over the 5,000 Know Your Meme entries, made to check and sharpen the CLIP pass in
`classify_images.py`. CLIP compares each image with a few prompt sentences and takes the closest one;
when no sentence is close enough the subject becomes `Unknown` (1,722 of 5,000 images).
Here three vision-language models look at each image, answer the same questions with the same written
definitions, and a label is kept by majority vote. Where all three disagree, an adjudication step decides.

Script: `classify_llm.py` (repo root). Everything runs on the laptop through llama.cpp: no API, no cost.

## What is labelled

The same ontology classes as the CLIP pass, so the output can replace its visual fields:

| Property | Classes |
|---|---|
| `hasImageType` | Photograph, Drawing, Illustration, Cartoon, Painting |
| `hasTextPresence` | ContainsText, NoText |
| `hasSubjectMatter` | PersonPresent, AnimalPresent, CharacterPresent, ObjectOnly, TextOnly, MultipleSubjects |
| `hasPersonType` | PublicFigure, UnknownPerson, NoPerson (new; CLIP only stored a public-figure score) |

`hasColorMode` (pixel analysis) and all fields from KYM metadata are copied from `classifications.json`.
The written definitions are in `DEFINITIONS` in the script. They were tightened once, after a test on
40 random images (`PILOT_IDS`, left out of the accuracy scores). Choices worth knowing:
- A photo stays `Photograph` when captions, tweets or collage frames are added. Film stills with actors are
  `Photograph`; 2D and 3D animation, anime and video games are `Cartoon`.
- `MultipleSubjects` needs two different kinds (a person and a dog). Several people are `PersonPresent`.
- Screenshots of posts, chats or websites count as `Illustration` (digital interface graphics), because
  the ontology has no Screenshot class.
- A tiny site watermark alone does not count as `ContainsText`.

## Judges

| Key | Model | Lab | Vision encoder |
|---|---|---|---|
| `gemma4-e4b` | Gemma 4 E4B-it, Q4_0 | Google DeepMind | Gemma 4 vision tower |
| `internvl3-8b` | InternVL3-8B-Instruct, Q4_K_M | Shanghai AI Lab | InternViT-300M |
| `qwen3vl-8b` | Qwen3-VL-8B-Instruct, Q4_K_M | Alibaba Qwen | Qwen3-VL ViT |

Three labs and three vision encoders, so their mistakes are less likely to coincide. Each fits in the
8 GB of the RTX 4060. Qwen3-VL-8B is also the adjudicator.

Every request: temperature 0, fixed seed, image downscaled to 768 px, output forced to a JSON schema
with one enum per field (no free-text parsing). The model first writes `visible` (what is shown, at
most 20 words) and then the labels, which grounds the choice in a description.

## Agreement rule

Per field, per image:
- 3 of 3 agree: `unanimous`
- 2 of 3 agree: `majority`, the majority label is kept
- all different: the adjudicator sees the image, the definitions and only the three candidate labels
  (plus `Unknown` for subject), reasons briefly and picks one: `adjudicated`

The status is stored next to each label (`imageTypeAgreement`, `textPresenceAgreement`,
`subjectMatterAgreement`, `personTypeAgreement`), so an analysis can use only unanimous labels when
precision matters more than coverage. Every judge's vote and description is kept in `llmVotes`.

## Files

| File | What |
|---|---|
| `votes/<judge>.jsonl` | raw answers, one line per image, with seconds and token counts |
| `adjudication.jsonl` | adjudicator answers with reasoning |
| `classifications_llm.json` | final labels, same keys as `classifications.json` |
| `run_info.json` | models, prompt, prompt version, date of the run |
| `report.md` | agreement (Fleiss' and Cohen's kappa), distributions, CLIP vs LLM confusion matrices |
| `audit.html` | blind gold sample: 150 random images to label by hand |
| `audit_template.html` | template for `audit.html` |

## Running it

Double-click `run_llm_classification.bat` in the repo root. It does everything still to do: the three
judges, the tie-breaks and the report. Close the window to stop, double-click again to continue; every
label is saved as it is made. It waits until enough memory is free before loading a model (about 5 GB of
RAM), so close the browser and dev servers first.

The same steps by hand:

Model files and llama.cpp live in `C:\Users\awlic\llama.cpp` (override with `MEMO_LLAMA_DIR`).
Disk is tight, so the judges run one at a time and each model is deleted after its pass.

```
py classify_llm.py serve gemma4-e4b          # terminal 1: downloads the model once, starts llama-server on :8090
py classify_llm.py judge gemma4-e4b          # terminal 2: labels all images, resumable
py classify_llm.py drop gemma4-e4b           # after stopping the server
# same for internvl3-8b, then qwen3vl-8b (keep it running for the next step)
py classify_llm.py adjudicate
py classify_llm.py aggregate
py classify_llm.py report
```

Labelling pauses by itself when the laptop is on battery under 50% or C: has under 2 GB free, and
continues when that changes. Sleep is blocked only while it is labelling.

`judge --sample 40` runs a pilot on a random sample; `--out` writes it to a separate file.

## Measuring precision

Agreement between models is not accuracy. To measure accuracy:
1. Open `audit.html` and label the 150 images (keys 1-5, T/N, A-H; progress stays in the browser).
   The CLIP and LLM labels are hidden, so the gold labels are blind.
2. Export `gold_labels.json` into this folder.
3. `py classify_llm.py report --gold llm_classification/gold_labels.json` adds a table with the share of
   correct labels for CLIP, the LLM consensus, and the unanimous LLM labels only.

## Building the ontology from these labels

`classifications_llm.json` has the same keys as `classifications.json`, so `classify_images.py
--owl-only` can rebuild the ontology from it. That command rewrites the file given as `--out` (keeping
only the CLIP field list), so give it a copy, and give every other output path too, otherwise it
overwrites the CLIP files:

```
cp llm_classification/classifications_llm.json llm_classification/for_owl.json
py classify_images.py --owl-only --out llm_classification/for_owl.json \
  --merged llm_classification/metadata_merged_llm.json --owl meme_ontology_llm.owl \
  --ttl meme_ontology_llm.ttl --unpopulated-owl llm_classification/unpop.owl \
  --unpopulated-ttl llm_classification/unpop.ttl
```
