"""Summarize measured local artifacts without calling services."""
from pathlib import Path
import hashlib
import json
import subprocess
from PIL import Image, ImageChops
ROOT = Path(__file__).resolve().parents[1]
def load(name):
    return json.loads((ROOT/name).read_text())
browser = load('lab/browser-round3/results.json')
a11y = load('lab/accessibility/results.json')
logos = load('lab/discovery-2026-12-11/logos-and-media.json')['logos']
seam = load('lab/discovery-2026-12-11/final-loop-metrics.json')
pixels = {}
changed_counts: dict[str, int] = {}
for label, a, b in [('animated', 'diagram-a.png', 'diagram-b.png'), ('paused', 'diagram-paused-a.png', 'diagram-paused-b.png')]:
    im_a = Image.open(ROOT/'lab/browser-round3'/a).convert('RGB')
    im_b = Image.open(ROOT/'lab/browser-round3'/b).convert('RGB')
    diff = ImageChops.difference(im_a, im_b)
    r,g,b=diff.split()
    changed_counts[label]=diff.width*diff.height-ImageChops.lighter(ImageChops.lighter(r,g),b).histogram()[0]
    pixels[label] = {'bbox':diff.getbbox(),'changed_pixels':changed_counts[label]}
assert changed_counts['animated'] > 0
assert changed_counts['paused'] == 0
assert not browser['errors']
assert not any(row['violations'] for row in a11y['axe'])
def luminance(value):
    rgb=[int(value[i:i+2],16)/255 for i in (1,3,5)]
    rgb=[v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4 for v in rgb]
    return sum(a*b for a,b in zip(rgb,[.2126,.7152,.0722]))
def contrast(a,b):
    x,y=sorted([luminance(a),luminance(b)])
    return (y+.05)/(x+.05)
contrasts = {f'{ink} on {bg}':contrast(ink,bg) for ink in ['#102A38','#405A69','#AC4214'] for bg in ['#EDF4F7','#DCE8EE','#FFFFFF']}
contrasts['#FFFFFF on #AC4214']=contrast('#FFFFFF','#AC4214')
for row in logos:
    original=Path(row['original'])
    assert hashlib.sha256(original.read_bytes()).hexdigest()==row['sha256']
    derivative=ROOT/'src/assets/facility'/f"{row['name']}-20261211.webp"
    row['derivative']={'path':str(derivative),'dimensions':Image.open(derivative).size,'bytes':derivative.stat().st_size}
weights=[]
for row in a11y['weights']:
    if 'documentBytes' in row:
        weights.append({'route':row['route'],'width':row['width'],'static_with_document_bytes':row['documentBytes']+row['staticResourceBodyBytes'],'with_selected_video_bytes':row['documentBytes']+row['resourceBodyBytes']})
harness={}
for profile in ['desktop','phone','reduced']:
    item=load(f'lab/final-{profile}/report.json')
    harness[profile]={'height':item['doc']['height'],'viewport_height':item['doc']['vh'],'viewport_heights':item['doc']['height']/item['doc']['vh'],'samples':len(item['report']),'all_settled':all(r['settled'] for r in item['report'])}
summary={'scope':'Local only; not deployment or field-performance evidence','root_test_groups':[35,358,36,31],'root_tests_total':sum([35,358,36,31]),'browser_checks':len(browser['checks']),'browser_errors':browser['errors'],'axes_scans':len(a11y['axe']),'axe_violations':sum(len(r['violations']) for r in a11y['axe']),'axe_incomplete_nodes':sum(len(v['nodes']) for r in a11y['axe'] for v in r['incomplete']),'diagram_pixels':pixels,'opaque_palette_contrast':contrasts,'weights':weights,'assets':a11y['assets'],'logos':logos,'seam':seam,'harness':harness,'reserved_credits':sum([14]*6+[88]*2),'reserved_usd':sum([14]*6+[88]*2)*.005}
(ROOT/'lab/final-evidence.json').write_text(json.dumps(summary,indent=2)+'\n')
repo=ROOT.parents[1]
changed=subprocess.check_output(['git','diff','--name-only','--','.prettierignore','apps/rynocrypto-site'],cwd=repo,text=True).splitlines()
new=subprocess.check_output(['git','ls-files','--others','--exclude-standard','--','apps/rynocrypto-site'],cwd=repo,text=True).splitlines()
paths=sorted(set(changed+new)-{'apps/rynocrypto-site/package-lock.json'})
(ROOT/'CHANGED_FILES.txt').write_text('\n'.join(str(repo/p) for p in paths)+'\n\nPre-existing untracked .claude/ and site package-lock.json were not authored by this task. Ignored build/lab/out artifacts are listed separately in REPORT.md.\n')
print(json.dumps({k:v for k,v in summary.items() if k not in ['logos','assets']},indent=2))
