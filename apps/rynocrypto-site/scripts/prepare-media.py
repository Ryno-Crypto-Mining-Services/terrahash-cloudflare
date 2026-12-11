from pathlib import Path
import json
import subprocess
from PIL import Image, ImageDraw, ImageEnhance
ROOT=Path(__file__).resolve().parents[1]
RAW=ROOT/'out/facility-approved'
ASSETS=ROOT/'src/assets/facility'
REVIEW=ROOT/'lab/asset-review'
REVIEW.mkdir(exist_ok=True)
accepted=['modern-hall','before-hall','planning-detail','portrait-hall']
# Exclude the still as well: hand contact is too ambiguous for the requested quality bar.
(ASSETS/'inspection-20261211.webp').unlink(missing_ok=True)
records=[]
for name in accepted:
    im=Image.open(RAW/(name+'.png')).convert('RGB')
    im.thumbnail((1600,1600))
    if name == 'before-hall':
        # Deliberate pre-coordination low-light grade, not a text-contrast overlay.
        im=ImageEnhance.Color(im).enhance(.65)
        im=ImageEnhance.Brightness(im).enhance(.60)
    dest=ASSETS/(name+'-20261211.webp')
    im.save(dest,quality=81,method=6)
    records.append({'asset':name,'disposition':'accepted as fictional concept artwork','width':im.width,'height':im.height,'bytes':dest.stat().st_size})
for name in ['inspection-loop','service-loop']:
    samples=[]
    for i,sec in enumerate([0,.5,1,1.5,2,2.5,3,3.5,4,4.5,4.95]):
        dest=REVIEW/(name+f'-{i:02d}.jpg')
        subprocess.run(['ffmpeg','-v','error','-y','-ss',str(sec),'-i',str(RAW/(name+'.mp4')),'-frames:v','1','-vf','scale=640:-2',str(dest)],check=True)
        samples.append(Image.open(dest).convert('RGB'))
    sheet=Image.new('RGB',(1200,3*252),'#edf4f7');draw=ImageDraw.Draw(sheet)
    for i,im in enumerate(samples):
        im.thumbnail((390,220));x=i%3*400;y=i//3*252
        # Four rows for eleven samples.
        if y+252>sheet.height:
            expanded=Image.new('RGB',(1200,y+252),'#edf4f7');expanded.paste(sheet,(0,0));sheet=expanded;draw=ImageDraw.Draw(sheet)
        sheet.paste(im,(x,y));draw.text((x+4,y+224),f'{name} sample {i}',fill='#102a38')
    sheet.save(REVIEW/(name+'-sheet.jpg'))
# No delivery encode for S4/V2: unsecured tilted load and ambiguous grippers.
records.extend([{'asset':'inspection','disposition':'excluded: ambiguous gripper contact'}, {'asset':'inspection-loop','disposition':'rejected: unstable grippers and no start-end closure'}, {'asset':'sled-handling','disposition':'rejected: unsupported tilted load, unclear gripper contacts; no retry'}, {'asset':'service-loop','disposition':'rejected with source S4: unsafe-looking mechanical support; no retry'}])
(ROOT/'lab/asset-review/dispositions.json').write_text(json.dumps(records,indent=2))
print(json.dumps(records,indent=2))
