"""Picture sheets for two charts on visualizations.html, written to img/viz/.

  time.webp        one meme per format, from the year in which the format has most entries
  popularity.webp  the most viewed memes of each format, enough for one per 10,000 average views
  atlas.json     for each sheet its cell size and columns, and for each group the cells' numbers and slugs

Pictures come from img/wall/ (build_wall_thumbs.py). Memes listed in wall_exclude.json are left out of the
pictures; they still count in every number. Run again after meme_data.json or wall_exclude.json changes.

Usage: python build_viz_atlas.py
"""
import hashlib
import json
import math
import os
import re

from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'img', 'viz')
COLS = 20
PER_PICTURE = 10000   # average views per picture in the popularity chart


def load(name):
    with open(os.path.join(HERE, name), encoding='utf-8') as f:
        return json.load(f)


data = load('meme_data.json')
memes = data['memes']
excluded = {name for group in load('wall_exclude.json').values() for name in group}


def thumb(slug):
    name = 'm-' + re.sub(r'[^a-z0-9_-]', '_', slug.lower())
    path = os.path.join(HERE, 'img', 'wall', name + '.webp')
    return None if name in excluded or not os.path.exists(path) else path


def ranked(slugs):
    """Slugs that have a picture, most viewed first."""
    have = [s for s in dict.fromkeys(slugs) if s in memes and thumb(s)]
    return sorted(have, key=lambda s: -(memes[s].get('popularityViews') or 0))


def sheet(name, cell, groups):
    order = list(dict.fromkeys(s for slugs in groups.values() for s in slugs))
    index = {s: i for i, s in enumerate(order)}
    img = Image.new('RGB', (COLS * cell, math.ceil(len(order) / COLS) * cell), '#ecebe6')
    for s, i in index.items():
        with Image.open(thumb(s)) as im:
            tile = ImageOps.fit(im.convert('RGB'), (cell, cell), Image.LANCZOS, centering=(0.5, 0.25))
        img.paste(tile, (i % COLS * cell, i // COLS * cell))
    path = os.path.join(OUT, name + '.webp')
    img.save(path, quality=74, method=6)
    print(name, len(order), 'pictures', img.size, os.path.getsize(path) // 1024, 'KB')
    return {'cell': cell, 'cols': COLS, 'w': img.width, 'h': img.height, 'slugs': order,
            'groups': {k: [index[s] for s in v] for k, v in groups.items()}}


os.makedirs(OUT, exist_ok=True)
graphs = data['graphs']

time_groups, used = {}, set()
node = graphs['time']['nodeToMemes']
formats = [n for n in graphs['time']['nodes'] if n['group'] == 'format']
counts = {}
for link in graphs['time']['links']:
    years = counts.setdefault(link['target'], {})
    years[int(link['source'])] = years.get(int(link['source']), 0) + link.get('value', 1)
for fmt in sorted(formats, key=lambda n: n['count']):       # small formats choose first
    years = counts[fmt['id']]
    peak = min(y for y in years if years[y] == max(years.values()))
    in_year = set(node.get(str(peak), []))
    pick = ranked([s for s in node.get(fmt['id'], []) if s in in_year])
    if pick:
        one = next((s for s in pick if s not in used), pick[0])
        used.add(one)
        time_groups[fmt['id']] = [one]

pop = graphs['popularity']
# no meme (and no picture) appears twice: the formats with the least to spare choose first
need = {p['format']: math.ceil((p['avgViews'] or 0) / PER_PICTURE) for p in pop['points'] if p.get('format')}
choice = {f: ranked(pop['nodeToMemes'].get(f, [])) for f in need}
pop_groups, shown = {}, set()
for fmt in sorted(need, key=lambda f: len(choice[f]) - need[f]):
    pop_groups[fmt] = []
    for slug in choice[fmt]:
        with open(thumb(slug), 'rb') as f:
            picture = hashlib.md5(f.read()).hexdigest()
        if len(pop_groups[fmt]) < need[fmt] and not {slug, picture} & shown:
            shown |= {slug, picture}
            pop_groups[fmt].append(slug)
    if len(pop_groups[fmt]) < need[fmt]:
        print(fmt, 'has', len(pop_groups[fmt]), 'pictures for', need[fmt])

atlas = {'time': sheet('time', 104, time_groups), 'popularity': sheet('popularity', 68, pop_groups)}
atlas['popularity']['perPicture'] = PER_PICTURE
with open(os.path.join(OUT, 'atlas.json'), 'w', encoding='utf-8', newline='\n') as f:
    json.dump(atlas, f, ensure_ascii=False, separators=(',', ':'))
print('atlas.json', os.path.getsize(os.path.join(OUT, 'atlas.json')) // 1024, 'KB')
