"""Picture sheets for the first three charts on visualizations.html, written to img/viz/.

  time.webp      one meme per format and year: the most viewed that has a picture
  popularity.webp  the most viewed memes of each format, enough for one per 10,000 average views
  platform.webp  the most viewed memes of each period and platform, up to one per 1% of the bar
  atlas.json     for each sheet its cell size and columns, and for each group the cells' numbers and slugs

Pictures come from img/wall/ (build_wall_thumbs.py). Memes listed in wall_exclude.json are left out of the
pictures; they still count in every number. Run again after meme_data.json or wall_exclude.json changes.

Usage: python build_viz_atlas.py
"""
import json
import math
import os
import re

from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'img', 'viz')
COLS = 20
PER_PICTURE = 10000   # average views per picture in the popularity chart
FIRST_YEAR = 2009     # this year and everything before it share the first column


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
years = sorted(n['year'] for n in graphs['time']['nodes'] if n['group'] == 'year')
columns = {FIRST_YEAR: [y for y in years if y <= FIRST_YEAR], **{y: [y] for y in years if y > FIRST_YEAR}}
for fmt in sorted(formats, key=lambda n: n['count']):       # small formats choose first
    for column, members in columns.items():
        in_years = {s for y in members for s in node.get(str(y), [])}
        pick = ranked([s for s in node.get(fmt['id'], []) if s in in_years])
        if pick:
            one = next((s for s in pick if s not in used), pick[0])
            used.add(one)
            time_groups[f"{fmt['id']}|{column}"] = [one]

pop = graphs['popularity']
pop_groups = {p['format']: ranked(pop['nodeToMemes'].get(p['format'], []))[:math.ceil((p['avgViews'] or 0) / PER_PICTURE)]
              for p in pop['points'] if p.get('format')}

period_ids = {'Pre2010': 'Pre2010', '2010-2015': 'Period2010to2015', '2016-2020': 'Period2016to2020',
              '2021-present': 'Period2021toPresent'}
named = {s['platform'] for p in graphs['platformTime']['periods'] for s in p['segments']} - {'Other'}
plat_groups = {}
for p in graphs['platformTime']['periods']:
    for s in p['segments']:
        slugs = graphs['platformTime']['comboToMemes'].get(f"{p['period']}||{s['platform']}")
        if not slugs:
            slugs = [k for k, m in memes.items() if m.get('hasTimePeriod') == period_ids[p['period']]
                     and m.get('hasOriginPlatform') not in named]
        plat_groups[f"{p['period']}|{s['platform']}"] = ranked(slugs)[:max(1, round(s['ratio'] * 100) + 1)]

atlas = {'time': sheet('time', 104, time_groups), 'popularity': sheet('popularity', 68, pop_groups),
         'platform': sheet('platform', 56, plat_groups)}
atlas['time']['firstYear'] = FIRST_YEAR
atlas['popularity']['perPicture'] = PER_PICTURE
with open(os.path.join(OUT, 'atlas.json'), 'w', encoding='utf-8', newline='\n') as f:
    json.dump(atlas, f, ensure_ascii=False, separators=(',', ':'))
print('atlas.json', os.path.getsize(os.path.join(OUT, 'atlas.json')) // 1024, 'KB')
