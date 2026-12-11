from pathlib import Path
from PIL import Image
import re
import shutil
import urllib.request

site = Path(__file__).resolve().parents[1]
assets = site/'src/assets/facility'
assets.mkdir(exist_ok=True)
for name, size in [('ryno', 320), ('stack', 240), ('autopilot', 560)]:
    im = Image.open(site/'out/logo-originals'/f'{name}.png')
    im.thumbnail((size, size))
    dest = assets/f'{name}-20261211.webp'
    im.save(dest, quality=88, method=6)
    print(name, im.size, dest.stat().st_size)
for name in ['scrollcraft.js', 'scrollcraft.css']:
    shutil.copyfile(Path('/home/elvis/tools/scroll-craft/plugins/nateherk-design/skills/scroll-craft/engine')/name, site/'src'/name)
(site/'content').mkdir(exist_ok=True)
for family, name in [('Archivo:wght@400;600;700', 'archivo'), ('Geist:wght@400;500;600', 'geist')]:
    request = urllib.request.Request('https://fonts.googleapis.com/css2?family='+family+'&display=swap', headers={'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'})
    with urllib.request.urlopen(request, timeout=30) as response:
        css = response.read().decode()
    matches = re.findall(r'/\* latin \*/\s*(@font-face\s*\{[^}]+\})', css)
    if not matches:
        raise RuntimeError('No Latin font source')
    rules = []
    for rule in matches:
        match = re.search(r'url\(([^)]+)\)', rule)
        if match is None:
            raise RuntimeError('Font rule lacks source URL')
        url = match.group(1)
        with urllib.request.urlopen(url, timeout=30) as response:
            font = response.read()
        dest = site/'src/fonts'/f'{name}-latin-20261211.woff2'
        dest.write_bytes(font)
        rules.append(rule.replace(url, '/fonts/'+dest.name))
    (site/'content'/f'{name}-font.css').write_text('\n'.join(rules))
    print(name, len(font))
