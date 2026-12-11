from pathlib import Path
import urllib.request
ROOT=Path(__file__).resolve().parents[1]
parts=['Third-party notices\n\nScroll-craft engine, copied without project edits from checkout 75d81f74e83692add18cd7a8a8e078b8a887a579:\n']
parts.append(Path('/home/elvis/tools/scroll-craft/LICENSE').read_text())
for name in ['archivo','geist']:
    url=f'https://raw.githubusercontent.com/google/fonts/main/ofl/{name}/OFL.txt'
    with urllib.request.urlopen(url,timeout=30) as response:
        text=response.read().decode()
    parts += ['\n\n'+name.title()+' font, '+url+'\n\n',text]
parts += ['\n\nPlugin installation documentation is reproduced from Ryno Crypto Mining Services / terrahash-autopilot-plugin at 6adff2eb09bef6488f9024385382970a664aab35. Source links on each section identify the pinned originals.\n']
(ROOT/'src/licenses.txt').write_text(''.join(parts))
print('Wrote font and engine copyright/license notices; no font runtime hotlinks.')
