"""Local forward-only rack-geometry overlap loop and measured review artifacts."""
import json
from pathlib import Path
import statistics
import subprocess
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'out/facility-loop'
OUT.mkdir(parents=True, exist_ok=True)
ASSETS = ROOT/'src/assets/facility'
SOURCE = ROOT/'out/01-hall.mp4'
FPS = 24
W, H = 1280, 720
raw = subprocess.run(['ffmpeg','-v','error','-i',str(SOURCE),'-vf',f'scale={W}:{H},fps={FPS},format=rgb24','-f','rawvideo','-'],capture_output=True,check=True).stdout
size = W*H*3
frames = [Image.frombytes('RGB',(W,H),raw[i:i+size]) for i in range(0,len(raw),size)]
# Method 2: same repeating-rack source, forward head/tail overlap only.
# Every input leg runs forward. No duplicate endpoint or reversed playback.
overlap = 12
blend = [Image.blend(frames[-overlap+i],frames[i],i/(overlap-1)) for i in range(overlap)]
loop = frames[overlap:-overlap] + blend

def encode(images, dest, width=W, gop=8, crf=23):
    cmd=['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r',str(FPS),'-i','-','-vf',f'scale={width}:-2','-c:v','libx264','-preset','medium','-crf',str(crf),'-g',str(gop),'-keyint_min',str(gop),'-sc_threshold','0','-pix_fmt','yuv420p','-an','-movflags','+faststart',str(dest)]
    proc=subprocess.Popen(cmd,stdin=subprocess.PIPE)
    assert proc.stdin is not None
    for image in images: proc.stdin.write(image.tobytes())
    proc.stdin.close()
    if proc.wait()!=0:raise RuntimeError('encode failed')

encode(loop,ASSETS/'hall-scrub-20261211.mp4',1280,8,23)
encode(loop,ASSETS/'hall-play-20261211.mp4',1280,48,24)
encode(loop,OUT/'review-loop.mp4',1280,8,23)
subprocess.run(['ffmpeg','-v','error','-y','-i',str(ASSETS/'hall-play-20261211.mp4'),'-vf','crop=ih*9/16:ih,scale=540:960','-c:v','libx264','-crf','25','-g','4','-an','-movflags','+faststart',str(ASSETS/'hall-phone-20261211.mp4')],check=True)
subprocess.run(['ffmpeg','-v','error','-y','-i',str(ASSETS/'hall-play-20261211.mp4'),'-c:v','libvpx-vp9','-b:v','0','-crf','35','-an',str(ASSETS/'hall-play-20261211.webm')],check=True)
subprocess.run(['ffmpeg','-v','error','-y','-i',str(ASSETS/'hall-play-20261211.mp4'),'-frames:v','1','-c:v','libwebp','-quality','84',str(ASSETS/'hall-loop-poster-20261211.webp')],check=True)
encode(loop[-FPS:]+loop[:FPS],OUT/'last-second-first-second.mp4',1280,8,23)
# Evaluate final encoded frames, not just the pre-encode blend.
raw = subprocess.run(['ffmpeg','-v','error','-i',str(ASSETS/'hall-play-20261211.mp4'),'-vf','scale=160:90,format=gray','-f','rawvideo','-'],capture_output=True,check=True).stdout
n=160*90
small=[raw[i:i+n] for i in range(0,len(raw),n)]
def mad(a,b): return sum(abs(x-y) for x,y in zip(a,b))/n
adj=[mad(a,b) for a,b in zip(small,small[1:])]
seam=mad(small[-1],small[0]); median=statistics.median(adj)
metrics={'method':'forward-only 12-frame rack-geometry tail/head blend; rotated sequence; no reverse','source':str(SOURCE),'fps':FPS,'frames':len(small),'duration_s':len(small)/FPS,'overlap_frames':overlap,'analysis':'160x90 grayscale MAD on final playback MP4','adjacent_median_MAD':median,'adjacent_p95_MAD':sorted(adj)[int(len(adj)*.95)],'maximum_adjacent_MAD':max(adj),'wrap_MAD':seam,'wrap_vs_adjacent_median':seam/median,'visual_verdict':'pending manual review; metrics alone do not prove invisible overlap'}
(ROOT/'lab/discovery-2026-12-11/final-loop-metrics.json').write_text(json.dumps(metrics,indent=2))
indices=list(range(max(0,len(loop)-24),len(loop),4))+list(range(0,24,4))
sheet=Image.new('RGB',(1200,3*210),'#edf4f7');draw=ImageDraw.Draw(sheet)
for cell,index in enumerate(indices):
    thumb=loop[index].copy();thumb.thumbnail((295,175));x=(cell%4)*300;y=(cell//4)*210;sheet.paste(thumb,(x,y));draw.text((x+5,y+180),f'frame {index} / {index/FPS:.3f}s',fill='#102a38')
sheet.save(OUT/'seam-contact-sheet.jpg')
print(json.dumps(metrics,indent=2))
print('Seam review:',OUT/'seam-contact-sheet.jpg')
