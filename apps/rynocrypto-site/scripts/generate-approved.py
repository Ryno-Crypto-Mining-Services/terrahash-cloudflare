"""Execute only the eight approved ASSET_PLAN jobs, once each.
Environment-only key. No paid retries. Safe ledger contains no headers/key.
"""
import base64
import datetime
import json
import os
from pathlib import Path
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'out/facility-approved'
OUT.mkdir(parents=True, exist_ok=True)
STATE = OUT / 'jobs.json'
LEDGER = ROOT / 'ASSET_LEDGER.md'
KEY = os.environ['KIE_AI_API_KEY']
PREAMBLE = '''Architectural concept imagery of a fictional advanced Bitcoin mining facility, corrected verticals and 24mm-equivalent perspective, cool white overhead light from the left, restrained blue-teal ambient fill and a single warm orange practical accent. Clean silver equipment, engineered service clearances, physically coherent contact shadows and fine brushed-metal texture. Stylized non-human maintenance robots represent coordinated software agents, not commercially available machines. No people, real equipment brands, logos, words, lettering, screens, dashboards, holographic UI, banknotes, coins, trading or payment imagery. No clay miniature, neon glow or purple gradients. Keep all robot limbs and carried equipment complete within the frame.'''
JOBS = [
 ('S1','modern-hall','still',None,'16:9',14,'Eye-level long hall of generic miner racks with repeating service bays, coordinated robots small in the middle distance inspecting racks. Clear center aisle and generous negative space across upper left. Clean background plate suitable for a restrained before/after transition.'),
 ('S2','before-hall','still','modern-hall','16:9',14,'Preserve the exact camera, rack geometry, frame and vanishing point of the reference. Show the same fictional hall before coordination: dimmer practical light, some neatly bounded service clutter, no robots. No damage, hazards, brand identifiers or claims about real operators. Preserve upper-left negative space.'),
 ('S3','inspection','still',None,'16:9',14,'One stylized service robot at right checking a generic miner rack with a simple optical inspection head, no display. Rack and robot grounded on the same floor, full articulated hands and tool visible. Broad negative space at left.'),
 ('S4','sled-handling','still',None,'16:9',14,'Two stylized service robots supporting one unbranded miner sled on a stationary service trolley; mechanically believable grippers and feet. No live electrical work or sparks. Leave upper-right negative space and keep all subjects in the center third for a phone crop.'),
 ('S5','planning-detail','still',None,'16:9',14,'Close architectural detail of unbranded ventilation channels and a rack service aisle in the same modern hall, tangible metal fins and cable management, no readouts. Warm accent distant at right; generous negative space above.'),
 ('S6','portrait-hall','still','modern-hall','9:16',14,'Portrait companion of the same hall with the same materials and left-hand lighting, centered aisle, complete stylized inspection robot in the lower middle, generous clear upper quarter for separate HTML. No text or logos.'),
 ('V1','inspection-loop','video','inspection',None,88,'Locked architectural camera. The inspection robot makes one small measured sensor sweep and returns its inspection head to its original pose while its feet stay planted. Unchanging geometry and constant light, no cuts or camera reversal. Keep the left negative space clear.'),
 ('V2','service-loop','video','sled-handling',None,88,'Locked architectural camera. Both robots make a small coordinated gripper adjustment while the miner sled remains supported on its trolley. Return to the opening rest pose. No camera move, no reversed playback, no scene change. Keep the upper-right negative space clear.'),
]

def request(url, payload=None, auth=True):
    headers = {'Content-Type': 'application/json'}
    if auth:
        headers['Authorization'] = 'Bearer ' + KEY
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=90) as response:
        return json.load(response)

def balance():
    j = request('https://api.kie.ai/api/v1/chat/credit')
    if j.get('code') != 200 or not isinstance(j.get('data'), (float, int)):
        raise RuntimeError('Balance response not numeric; no generation allowed')
    return j['data']

def save(state):
    STATE.write_text(json.dumps(state, indent=2))
    lines = ['# Asset ledger', '', 'User approved eight specific jobs, <=260 credits / $1.30, no paid retries. Turnstile-only CSP exception separately approved. No Cloudflare resources or live collection approved.', '', 'Costs below are per-call published-price reservations, not independently measured invoices. Balance deltas are account-wide bounds; billing attribution is unknown if another consumer is active.', '', '| ID | Task ID | Model | Reserved credits / USD | State | Result |', '|---|---|---|---|---|---|']
    for row in state['jobs']:
        lines.append(f"| {row['id']} | {row.get('task_id','not returned')} | {row['model']} | {row['credits']} / ${row['credits']*.005:.2f} | {row['state']} | {row.get('path','not downloaded')} |")
    lines += ['', f"Total reserved: {sum(r['credits'] for r in state['jobs'])} credits. Account balance before: {state['balance_before']}; last observed: {state.get('balance_last','unknown')}. Accepted for delivery: none until visual review."]
    LEDGER.write_text('\n'.join(lines)+'\n')

if STATE.exists():
    raise SystemExit('State exists: refusing a rerun or paid retry. Inspect ledger manually.')
state = {'approved_at':'2026-12-11', 'balance_before':balance(), 'jobs':[]}
save(state)
try:
    for ident, name, kind, reference, ratio, credits, scene in JOBS:
        total = sum(r['credits'] for r in state['jobs'])
        if total + credits > 260 or total + credits >= 640:
            raise RuntimeError('Approval or 80 percent budget gate reached')
        model = ('kling/v2-1-pro' if kind == 'video' else 'seedream/5-pro-image-to-image' if reference else 'seedream/5-pro-text-to-image')
        prompt = PREAMBLE + '\n\n' + scene
        payload: dict[str, object]
        if kind == 'still':
            payload = {'prompt':prompt,'aspect_ratio':ratio,'quality':'high','output_format':'png','nsfw_checker':True}
        else:
            payload = {'prompt':prompt,'duration':'5','cfg_scale':0.5,'negative_prompt':'text, logos, cuts, camera reversal, morphing, malformed robot limbs, flicker, screens, brands','nsfw_checker':True}
        if reference:
            file = OUT / (reference + '.png')
            encoded = 'data:image/png;base64,'+base64.b64encode(file.read_bytes()).decode()
            upload = request('https://kieai.redpandaai.co/api/file-base64-upload', {'base64Data':encoded,'uploadPath':'scrollcraft','fileName':file.name})
            data = upload.get('data') or {}
            url = data.get('downloadUrl') or data.get('fileUrl') or data.get('url')
            if not isinstance(url,str) or not url.startswith('https://'):
                raise RuntimeError('Asset upload failed; no generation submitted')
            payload['image_urls' if kind == 'still' else 'image_url'] = [url] if kind == 'still' else url
        row = {'id':ident,'model':model,'credits':credits,'state':'reserved-before-submit','timestamp':datetime.datetime.now(datetime.timezone.utc).isoformat()}
        state['jobs'].append(row)
        save(state)
        response = request('https://api.kie.ai/api/v1/jobs/createTask', {'model':model,'input':payload})
        task = (response.get('data') or {}).get('taskId')
        if response.get('code') != 200 or not task:
            row['state']='submission failed or unknown; reserved, no retry'; save(state)
            raise RuntimeError('Generation submission failed; stopped without retry')
        row.update(task_id=task,state='submitted'); save(state)
        print(ident, 'submitted', task, 'reserved', credits, flush=True)
        deadline = time.monotonic() + 1200
        while time.monotonic() < deadline:
            # Read back the exact submitted task before claiming completion.
            record = request('https://api.kie.ai/api/v1/jobs/recordInfo?taskId='+task)
            data = record.get('data') or {}
            status = data.get('state') or data.get('status')
            if status == 'success':
                result = data.get('resultJson')
                result = json.loads(result) if isinstance(result,str) else result
                urls = (result or {}).get('resultUrls') or []
                if not urls: raise RuntimeError('Completed task without asset URL')
                path = OUT / (name + ('.png' if kind=='still' else '.mp4'))
                with urllib.request.urlopen(urls[0],timeout=180) as response:
                    path.write_bytes(response.read())
                row.update(state='downloaded; review pending',path=str(path),bytes=path.stat().st_size)
                state['balance_last'] = balance(); save(state)
                print(ident, 'downloaded', path.name, path.stat().st_size, flush=True)
                break
            if status in ('fail','failed'):
                row['state']='failed; no retry'; save(state)
                raise RuntimeError('Generation failed; stopped without retry')
            time.sleep(8)
        else:
            row['state']='timed out; no retry'; save(state)
            raise RuntimeError('Generation timed out; stopped without retry')
except Exception as exc:
    # Do not serialize provider errors, request objects, headers or secrets.
    print('STOP:', type(exc).__name__, 'Review jobs.json; no retry was made.', flush=True)
    raise SystemExit(1)
print('Approved wave complete; all outputs still require visual review.', flush=True)
