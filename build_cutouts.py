"""Cut out the memes that fall on the home page (pile.js) into img/cutouts/.

Each pick is a cartoon, animal or object meme from memes_lite.json, never a photo of a real person.
Its full image is downloaded once from Know Your Meme (kept in .cutout_src/, not in git), its background is removed,
its largest piece is kept, and its outline is traced and split into convex polygons for the physics.

  img/cutouts/<slug>.webp    the cutout, 400 px on its long side
  img/cutouts/cutouts.json   [{s slug, w, h, a opaque area in px, p [[x,y,x,y...], ...] convex polygons in px}]

How each background goes:
  isnet   rembg's general model (photos, 3D, film stills); holes inside the outline are filled
  anime   rembg's drawing model (line art)
  flood   flood fill from the border (drawings on plain white or black)
  file    already cut out: a local file

Usage: pip install "rembg[cpu]" opencv-python pillow numpy && python build_cutouts.py
"""
import io
import json
import os
import sys
import urllib.request

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '.cutout_src')
OUT = os.path.join(HERE, 'img', 'cutouts')
CDN = 'https://i.kym-cdn.com/'
USER_AGENT = 'meme-ontology-thumbs/1.0'
SIDE = 400

PICKS = {
    # five characters of the earlier home page, already cut out by hand
    'me-gusta': 'file', 'two-soyjaks-pointing': 'file',
    'pepehands': 'file', 'ironic-doge-memes': 'file', 'stonks': 'file',
    'among-us-twerk': 'isnet', 'awkward-look-monkey-puppet': 'isnet', 'beanos': 'isnet',
    'butter-pikachu': 'isnet', 'cats-can-have-little-a-salami': 'isnet', 'cheems': 'isnet',
    'dumb-patrick-patrick-drooling': 'isnet',
    'kermit-the-dog': 'isnet', 'kowalski': 'isnet', 'maxwell-the-cat-spinning-cat': 'isnet',
    'mike-wazowski-sulley-face-swap': 'isnet', 'mr-incredible-becoming-uncanny': 'isnet',
    'nerd-emoji': 'isnet', 'shocked-turtle-huh': 'isnet',
    'squidward-trying-to-sleep': 'isnet', 'swole-doge-vs-cheems': 'isnet', 'terrified-noot-noot': 'isnet',
    'tired-spongebob': 'isnet', 'tralalero-tralala': 'isnet',
    'youve-been-gnomed': 'isnet',
    'big-brain-wojak': 'anime', 'fat-yoshi': 'flood',
    'pepelaugh': 'flood', 'poggers': 'flood', 'sans': 'flood', 'shadow-wizard-money-gang': 'flood',
    't-pose': 'flood', 'tbh-autism-creature-yippee': 'flood', 'the-weighted-companion-cube': 'flood',
}
# cropped by their picture's edge: that edge becomes a curve, so a tumbled cutout shows no straight cut (B bottom, L left)
CURVE = {'two-soyjaks-pointing': 'B', 'pepehands': 'B', 'ironic-doge-memes': 'B', 'stonks': 'B',
         'awkward-look-monkey-puppet': 'B', 'butter-pikachu': 'B', 'cats-can-have-little-a-salami': 'B',
         'dumb-patrick-patrick-drooling': 'B', 'kermit-the-dog': 'B', 'mr-incredible-becoming-uncanny': 'B',
         'pepelaugh': 'BL'}
# parts the model leaves out, traced by hand on the source picture (px): Kowalski's white belly, its foot rounded
ADD = {'kowalski': [(380, 225), (420, 280), (450, 300), (500, 270), (520, 285), (521, 297), (521, 340), (520, 360), (517, 380),
                    (512, 396), (503, 411), (490, 424), (472, 434), (448, 441), (420, 444), (392, 443), (365, 439), (341, 431),
                    (326, 423), (318, 414), (322, 400), (331, 350),
                    (340, 300), (350, 240)]}
MODELS = {'isnet': 'isnet-general-use', 'anime': 'isnet-anime'}
_sessions = {}


def source(slug, memes):
    path = os.path.join(SRC, slug + '.png')
    if not os.path.exists(path):
        url = memes[slug]['i']
        url = url if url.startswith('http') else CDN + url
        req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
        im = Image.open(io.BytesIO(urllib.request.urlopen(req, timeout=30).read()))
        im.seek(0)
        im = im.convert('RGBA')
        im.thumbnail((1000, 1000))
        os.makedirs(SRC, exist_ok=True)
        im.save(path)
    return Image.open(path).convert('RGBA')


def flood(im):
    flat = Image.new('RGBA', im.size, 'white')
    flat.alpha_composite(im)
    rgb = np.array(flat.convert('RGB'))
    edge = np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]])
    ground = [int(v) for v in np.median(edge, 0)]
    pad = cv2.copyMakeBorder(rgb, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=ground)
    mask = np.zeros((pad.shape[0] + 2, pad.shape[1] + 2), np.uint8)
    cv2.floodFill(pad, mask, (0, 0), 0, (14,) * 3, (14,) * 3,
                  4 | cv2.FLOODFILL_MASK_ONLY | cv2.FLOODFILL_FIXED_RANGE | (255 << 8))
    alpha = cv2.erode(255 - mask[2:-2, 2:-2], np.ones((2, 2), np.uint8))
    return rgb, cv2.GaussianBlur(alpha, (3, 3), 0)


def cut(im, how):
    if how == 'file':
        a = np.array(im)
        return a[..., :3], a[..., 3]
    if how == 'flood':
        return flood(im)
    from rembg import new_session, remove
    if how not in _sessions:
        _sessions[how] = new_session(MODELS[how])
    flat = im.convert('RGB')
    alpha = np.array(remove(flat, session=_sessions[how], only_mask=True)).astype(float)
    return np.array(flat), np.clip((alpha - 60) * 255 / 150, 0, 255).astype(np.uint8)   # crisper edge, no haze


def add(alpha, pts):
    part = cv2.fillPoly(np.zeros(alpha.shape, np.uint8), [np.array(pts) * 16], 255, cv2.LINE_AA, 4)
    return np.maximum(alpha, part)


def largest_piece(alpha, fill):
    n, labels, stats, _ = cv2.connectedComponentsWithStats((alpha > 110).astype(np.uint8))
    keep = (labels == 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])).astype(np.uint8)
    near = cv2.dilate(keep, np.ones((5, 5), np.uint8))
    alpha = alpha * near
    if fill:
        cs, _ = cv2.findContours(keep, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        solid = cv2.drawContours(np.zeros_like(keep), cs, -1, 1, -1)
        alpha = np.where(cv2.erode(solid, np.ones((5, 5), np.uint8)) > 0, 255, alpha)
    return alpha.astype(np.uint8)


def curve(alpha, edges):
    # running it twice changes nothing: the middle of the curve touches the old edge
    for edge in edges:
        turn = {'B': 0, 'L': 1}[edge]
        a = np.rot90(alpha, turn).copy()
        h, w = a.shape
        cols = np.where((a[-3:] > 110).any(0))[0]
        mid, half = (cols[0] + cols[-1]) / 2, max((cols[-1] - cols[0]) / 2, 1)
        rise = np.sqrt(np.clip(1 - ((np.arange(w) - mid) / half) ** 2, 0, 1))
        foot = h - 0.42 * half * (1 - rise)
        a = (a * np.clip(foot[None, :] - np.arange(h)[:, None], 0, 1)).astype(np.uint8)
        alpha = np.rot90(a, -turn).copy()
    return alpha


# ── outline to convex polygons: ear clipping, then merging triangles while the result stays convex ──
def cross(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def triangulate(pts):
    idx, tris = list(range(len(pts))), []
    while len(idx) > 3:
        for k in range(len(idx)):
            i, j, l = idx[k - 1], idx[k], idx[(k + 1) % len(idx)]
            a, b, c = pts[i], pts[j], pts[l]
            if cross(a, b, c) <= 0:
                continue
            if any(cross(a, b, pts[m]) >= 0 and cross(b, c, pts[m]) >= 0 and cross(c, a, pts[m]) >= 0
                   for m in idx if m not in (i, j, l)):
                continue
            tris.append([i, j, l])
            del idx[k]
            break
        else:
            return None
    return tris + [idx]


def merge(pts, polys):
    def convex(p):
        return len(p) <= 8 and all(cross(pts[p[k - 2]], pts[p[k - 1]], pts[p[k]]) > 0 for k in range(len(p)))
    done = False
    while not done:
        done = True
        for x in range(len(polys)):
            for y in range(x + 1, len(polys)):
                p, q = polys[x], polys[y]
                for k in range(len(p)):
                    a, b = p[k - 1], p[k]
                    hit = [m for m in range(len(q)) if q[m - 1] == b and q[m] == a]
                    if not hit:
                        continue
                    m = hit[0]
                    joined = p[k:] + p[:k] + (q[m:] + q[:m])[1:-1]
                    if convex(joined):
                        polys[x] = joined
                        del polys[y]
                        done = False
                    break
                if not done:
                    break
            if not done:
                break
    return polys


def outline(alpha):
    solid = cv2.morphologyEx((alpha > 110).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    cs, _ = cv2.findContours(solid, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    c = max(cs, key=cv2.contourArea)
    for eps in (10, 12, 15, 18, 22):   # px off the true edge (2 to 4 on screen); few points keep the physics fast
        pts = [(int(p[0][0]), int(p[0][1])) for p in cv2.approxPolyDP(c, eps, True)]
        area = sum(pts[k - 1][0] * pts[k][1] - pts[k][0] * pts[k - 1][1] for k in range(len(pts)))
        if area < 0:
            pts.reverse()
        tris = triangulate(pts)
        if tris and len(pts) <= 13:
            return [[v for i in poly for v in pts[i]] for poly in merge(pts, tris)]
    hull = cv2.convexHull(c)
    return [[int(v) for p in cv2.approxPolyDP(hull, 8, True) for v in p[0]]]


def main():
    with open(os.path.join(HERE, 'memes_lite.json'), encoding='utf-8') as f:
        memes = {m['s']: m for m in json.load(f)}
    with open(os.path.join(HERE, 'meme_data.json'), encoding='utf-8') as f:
        full = json.load(f)['memes']
    os.makedirs(OUT, exist_ok=True)
    rows = []
    for slug, how in PICKS.items():
        if slug not in memes:
            sys.exit(f'{slug} is not in memes_lite.json')
        # a hand-made cutout is its own source: it is only rewritten with its polygons
        im = Image.open(os.path.join(OUT, slug + '.webp')).convert('RGBA') if how == 'file' else source(slug, memes)
        rgb, alpha = cut(im, how)
        if slug in ADD:
            alpha = add(alpha, ADD[slug])
        alpha = largest_piece(alpha, how == 'isnet')
        if slug in CURVE:
            ys, xs = np.where(alpha > 20)
            inner = np.s_[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
            alpha[inner] = curve(alpha[inner], CURVE[slug])
        ys, xs = np.where(alpha > 20)
        box = (slice(ys.min(), ys.max() + 1), slice(xs.min(), xs.max() + 1))
        piece = Image.fromarray(np.dstack([rgb[box], alpha[box]]))
        piece.thumbnail((SIDE, SIDE), Image.LANCZOS)
        if how != 'file' or slug in CURVE:
            piece.save(os.path.join(OUT, slug + '.webp'), quality=82, method=6)
        alpha = np.array(Image.open(os.path.join(OUT, slug + '.webp')).convert('RGBA'))[..., 3]
        polys = outline(alpha)
        year = str(full[slug].get('year') or '')      # pile.js sorts the heap by it
        rows.append({'s': slug, 'y': int(year) if year.isdigit() else None, 'w': alpha.shape[1], 'h': alpha.shape[0], 'a': int((alpha > 110).sum()), 'p': polys})
        print(f'{slug:42} {alpha.shape[1]:4}x{alpha.shape[0]:<4} {len(polys)} polygons')
    with open(os.path.join(OUT, 'cutouts.json'), 'w', encoding='utf-8') as f:
        json.dump(rows, f, separators=(',', ':'))


if __name__ == '__main__':
    main()
