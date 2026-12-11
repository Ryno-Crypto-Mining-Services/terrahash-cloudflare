# Asset plan: TerraHash Autopilot facility refresh

Status: proposed, waiting for Elvis's approval. No generation submitted. Spend: $0.
Date: 2026-12-11 UTC. Target: apps/rynocrypto-site only.

## Pricing evidence and hard limits

Fetched directly:

- https://kie.ai/seedream-5-pro: Seedream 5 Pro high/2K = 14 credits ($0.07). First image reference free; extra references cost 0.5 credits each. Use at most one reference per call.
- https://kie.ai/kling/v2-1?model=kling%2Fv2-1-pro: Kling 2.1 Pro 5 seconds = 88 credits ($0.44). Standard's 50.5-credit price is not Pro.
- Snapshot text: lab/discovery-2026-12-11/{seedream,kling}-pricing.txt.

Six stills: 84 credits / $0.42. Two short robot clips: 176 credits / $0.88. Total requested ceiling for this wave: 260 credits / $1.30, no retries included. Running totals below are planning estimates, not actual debits.

Current rate is $0.005/credit: dollar hard cap $4 = 800 credits. Stop at or before $3.20 / 640 credits and ask before continuing. The user's approximate 1,000-credit figure does not raise the $4 cap. Do not submit a call that could cross either the approved wave ceiling or the applicable stop threshold. No automatic regeneration loops. If a result fails inspection, log rejection and ask before another paid attempt. Recheck pricing before spending; a price increase requires a revised plan.

Only read KIE_AI_API_KEY from environment. Do not fall back to .env, print environment, log request headers, or commit credentials. Record task IDs, model, expected cost, returned charge if exposed, result disposition, and balance bounds in ASSET_LEDGER.md. Polling existing tasks is not permission to submit replacement jobs. Account balance deltas are not attribution if other consumers are active.

## Style preamble (verbatim for every generated asset)

Architectural concept imagery of a fictional advanced Bitcoin mining facility, corrected verticals and 24mm-equivalent perspective, cool white overhead light from the left, restrained blue-teal ambient fill and a single warm orange practical accent. Clean silver equipment, engineered service clearances, physically coherent contact shadows and fine brushed-metal texture. Stylized non-human maintenance robots represent coordinated software agents, not commercially available machines. No people, real equipment brands, logos, words, lettering, screens, dashboards, holographic UI, banknotes, coins, trading or payment imagery. No clay miniature, neon glow or purple gradients. Keep all robot limbs and carried equipment complete within the frame.

## Paid wave and prompts

Each prompt is the preamble above, a blank line, then the scene text below. All stills PNG, high quality, nsfw checker enabled. Image-to-image uses one reference only.

| ID  | Asset / model                                                                | Scene prompt                                                                                                                                                                                                                                                                                                              | Credits | Running credits / USD |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------: | --------------------: |
| S1  | Modern hall / seedream/5-pro-text-to-image, 16:9                             | Eye-level long hall of generic miner racks with repeating service bays, coordinated robots small in the middle distance inspecting racks. Clear center aisle and generous negative space across upper left. Clean background plate suitable for a restrained before/after transition.                                     |      14 |            14 / $0.07 |
| S2  | Before plate / seedream/5-pro-image-to-image, S1 reference, 16:9             | Preserve the exact camera, rack geometry, frame and vanishing point of the reference. Show the same fictional hall before coordination: dimmer practical light, some neatly bounded service clutter, no robots. No damage, hazards, brand identifiers or claims about real operators. Preserve upper-left negative space. |      14 |            28 / $0.14 |
| S3  | Inspection / seedream/5-pro-text-to-image, 16:9                              | One stylized service robot at right checking a generic miner rack with a simple optical inspection head, no display. Rack and robot grounded on the same floor, full articulated hands and tool visible. Broad negative space at left.                                                                                    |      14 |            42 / $0.21 |
| S4  | Sled handling / seedream/5-pro-text-to-image, 16:9                           | Two stylized service robots supporting one unbranded miner sled on a stationary service trolley; mechanically believable grippers and feet. No live electrical work or sparks. Leave upper-right negative space and keep all subjects in the center third for a phone crop.                                               |      14 |            56 / $0.28 |
| S5  | Planning detail / seedream/5-pro-text-to-image, 16:9                         | Close architectural detail of unbranded ventilation channels and a rack service aisle in the same modern hall, tangible metal fins and cable management, no readouts. Warm accent distant at right; generous negative space above.                                                                                        |      14 |            70 / $0.35 |
| S6  | Portrait hall / seedream/5-pro-image-to-image, S1 reference, 9:16            | Portrait companion of the same hall with the same materials and left-hand lighting, centered aisle, complete stylized inspection robot in the lower middle, generous clear upper quarter for separate HTML. No text or logos.                                                                                             |      14 |            84 / $0.42 |
| V1  | Inspection loop source / kling/v2-1-pro, S3 start frame, 5 seconds           | Locked architectural camera. The inspection robot makes one small measured sensor sweep and returns its inspection head to its original pose while its feet stay planted. Unchanging geometry and constant light, no cuts or camera reversal. Keep the left negative space clear.                                         |      88 |           172 / $0.86 |
| V2  | Service coordination loop source / kling/v2-1-pro, S4 start frame, 5 seconds | Locked architectural camera. Both robots make a small coordinated gripper adjustment while the miner sled remains supported on its trolley. Return to the opening rest pose. No camera move, no reversed playback, no scene change. Keep the upper-right negative space clear.                                            |      88 |           260 / $1.30 |

Loop instructions are requests, not guarantees. Inspect temporal behavior, hands, geometry, lighting and opening/end states. Reject rather than ship a morphing or discontinuous clip. Do not claim the supplied source or generated clips represent deployed physical robots or actual facility performance.

## Reuse at no generation cost

- Hero source: out/01-hall.mp4, H.264 Main, 1920x1080, 24 fps, 121 frames, 5.041667 seconds, 10,729,438 bytes. Existing delivery version src/assets/01-hall.mp4 is H.264 High, same resolution/fps/duration, 4,754,966 bytes. No audio.
- Local preferred-method assessment: current upstream helper advertises tail_image_url but the current Kling 2.1 API example does not establish end-frame support. No paid hero rerender is authorized by this wave. First attempt repeating-rack period search plus a short forward-motion blend locally (user method 2), never ping-pong. If the geometry cannot conceal the seam, report the failed quality gate and propose a separately priced supported constrained model rather than fake continuity.
- Original hero analysis at 160x90 grayscale: median adjacent-frame MAD 2.09514; end-to-start MAD 17.77542 (8.48412x median). Best raw matches at least 2 seconds apart remain substantially larger than adjacent motion. Original is not a verified endless loop.
- Deliver local dense-GOP desktop/mobile MP4, playback MP4/WebM, encoded-first-frame poster and motion-off still. Verify final last-second + first-second sequence with metrics and a visual contact sheet. Originals stay unchanged.
- Approved logos downloaded once to out/logo-originals. Preserve original PNG bytes, self-host optimized complete-frame WebP derivatives. Ryno/Stack use light plates; Autopilot retains its opaque dark square. No recolor/crop/effects.
- Existing launch/open-for-business/banner art and coming-soon video are excluded from delivery because of baked payment/availability claims. Existing robot/Bitcoin lockup art is not a substitute for the three required marks.
- An authored SVG showing only sourced relationships (host, read-only client, MCP tools, HTTP 402 stop) can be animated locally. No fake dashboard or invented telemetry.

## Delivery budget (targets, not measured outcomes)

First-view static transfer <=650 KB phone / <=900 KB desktop including HTML, CSS, JS, fonts, logos and poster. Lazy-load below-fold stills. Six optimized stills <=1.5 MB total. Total fetched video per selected device <=8 MB, never both desktop and phone variants. Entire route visit target <=11 MB; reduced-motion visit <=2.5 MB with no video fetches. Raw originals, review sheets and source documentation stay outside dist. Verify actual asset and network weights before claiming these budgets met.

## Approval scope

Approve only the eight createTask calls above via POST https://api.kie.ai/api/v1/jobs/createTask, their necessary generated-asset uploads and result downloads, total <=260 credits / $1.30 at verified prices. No other uploads, paid retries, deployment or Cloudflare mutations. Generation approval is separate from beta backend and deployment approval.
