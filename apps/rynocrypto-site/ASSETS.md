# Asset inventory

Source directory (read-only, not copied yet): `/home/elvis/th-autopilot-media`

Inventory date: 2026-12-05. Recursive listing: 7 files, no subdirectories.

Cloudflare Workers Static Assets limits (docs, 2026-12-05): 25 MiB per file; 20,000 files/version on Workers Free, 100,000 on Paid. No original here exceeds 25 MiB. Encoded delivery copies will be produced only after brief approval, in this package, never by modifying originals.

Status key: USABLE (encode/grade allowed), CAPTION-ONLY (may appear if captioned as artwork, not as product UI), BLOCKED (do not ship without replacement or explicit waiver), UNUSED.

## Files

| ID  | Path                                 | Type            | Dimensions  | Duration                                       | Size        | Alpha                             | Orientation    | Status                                               |
| --- | ------------------------------------ | --------------- | ----------- | ---------------------------------------------- | ----------- | --------------------------------- | -------------- | ---------------------------------------------------- |
| A1  | `autopilot-launch.jpeg`              | JPEG            | 2048 x 1152 | still                                          | 833,122 B   | none                              | landscape 16:9 | BLOCKED                                              |
| A2  | `autopilot-open-for-business.jpeg`   | JPEG            | 1600 x 1600 | still                                          | 1,152,825 B | none                              | square 1:1     | BLOCKED                                              |
| A3  | `coming-soon.mp4`                    | MP4 H.264 + AAC | 720 x 1280  | 10.01 s, 30 fps, 300 frames, mono AAC 44.1 kHz | 2,650,705 B | none                              | portrait 9:16  | BLOCKED for hero copy; possible poster-only if recut |
| A4  | `terrahash-autopilot-banner-ad.jpeg` | JPEG            | 1152 x 2048 | still                                          | 1,264,670 B | none                              | portrait 9:16  | BLOCKED                                              |
| A5  | `terrahash-autopilot-logo-3d-v1.PNG` | PNG             | 2048 x 2048 | still                                          | 5,379,262 B | RGBA but fully opaque (alpha 255) | square         | CAPTION-ONLY                                         |
| A6  | `terrahash-autopilot-logo-3d-v2.PNG` | PNG             | 2048 x 2048 | still                                          | 5,640,087 B | RGBA but fully opaque (alpha 255) | square         | CAPTION-ONLY                                         |
| A7  | `terrahash-stack-logoo-v1.0-cc.JPG`  | JPEG            | 886 x 886   | still                                          | 98,418 B    | none                              | square         | UNUSED unless Stack is in scope                      |

No file is unreadable. None is over the 25 MiB upload limit. Low-resolution relative to a desktop hero: A3 (720 px wide) and A7 (886 px). A5/A6 are high-res CGI, not photography.

## Baked-in claims (do not echo)

These are in the pixels. Using the stills as-is would publish claims that contradict Autopilot Phase 1 and the content rules.

- A1: "Now live in production". "Real payments on mainnet. First service listed on agent markets."
- A2: "NOW LIVE — Open for Business". "AI agents can now discover and pay for services." "Real mainnet payments."
- A4: "NOW LIVE". "AI agents, open for business." "Real payments on mainnet."
- A3 frames: "TerraHash Autopilot Coming Soon". Caption: "Built for AI agents, developers, and everyone using Claude, ChatGPT and Grok." Decorative micro-UI is not a real dashboard.

Verified against `~/projects/terrahash-autopilot/README.md` and `agents/README.md`: Phase 1 is a scaffold / fixture-backed read-only intelligence platform. Payments routes are disabled. Public catalogs are closed. Those stills are therefore not evidence of a live product.

## Brand cues extracted from assets (not a brand kit)

There is no separate brand kit, SVG wordmark, or font files in this directory.

From A5/A6 (Autopilot CGI lockups):

- Ground: near-black navy `#020B15` to `#07172B`
- Cyan / teal energy `#00E5D4` to `#00BFAE`
- Metallic blue `#183853` / `#27618A`
- Bitcoin gold on the coin `#FFAA16` (product art, not a second wordmark)
- Wordmark: "TerraHash" white, "AUTOPILOT" wide-tracked teal, CGI sans
- Style: 3D CGI robots, coin, holograms. Not photography. No usable alpha cutout (A5/A6 alpha channel is unused).

From A7 (TerraHash Stack lockup, different product name):

- White ground, hex/circuit mark, blue-to-teal gradient, charcoal wordmark "TerraHash" / "STACK"
- Filename contains `cc`; no Creative Commons mark is visible in the pixels. Rights: unknown without a license file. Do not use until confirmed.

Hard brand rules from the request (win over skill defaults): technical, direct, credible, no hype; no cream-and-brass palette; no invented stats; Autopilot is advisory and read-only.

## Rights / quality flags

- No watermarks found.
- A1, A2, A4 look like generated or heavily composited ads, not licensed photography. Rights assumed to be yours because they sit in your media folder; still unusable while they contain false stage claims.
- A3 is a 10 s portrait promo with audio. Skill encode will strip audio. Baked title cards remain.
- A5/A6 are CGI promotional plates with baked wordmarks. Skill rule: do not crop or warp a raster lockup to fake a cutout. If used, show the whole plate, captioned as artwork.
- No real Autopilot UI captures. Do not infer product capabilities from hologram panels in A3/A5/A6.

## Missing assets (stop list)

Build is paused until you supply or waive these. Do not generate replacements (no KIE, no paid image APIs).

1. Brand kit: SVG or PDF wordmark for TerraHash Autopilot and Ryno Crypto Mining Services; licensed font files or explicit font names; confirmed six-token palette if the extraction above is wrong.
2. Honest stage art: replacements for A1/A2/A4 without "NOW LIVE", mainnet payments, or agent-market listing claims. Or written waiver to omit those stills entirely.
3. `coming-soon.mp4` recut or replacement without baked "Coming Soon" / third-party assistant names if the public line is "private beta".
4. Real product captures from Autopilot (if any exist): dashboard, invocation result, provenance panel. Caption as captures. None are in this folder.
5. Optional but needed for a dimensional photographic hero: clean background plate, genuine alpha subject, facility or miner photography. Absent those, the proposed grammar is type-led editorial, not a layered photo hero.
6. OG image without false claims (could be derived from A5 only after you approve using CGI artwork).
7. Confirmation which public GitHub repos may be linked. `terrahash-autopilot` returns 404 (private or unpublished). Public org repos observed 2026-12-05: `ryno-assets`, `terrahash-operator`, `terrahash-wiki`, `terrahash-nexus`, `autopilot-admin-portal`, `autopilot-agent-workflows`, `autopilot-rag-api`, `nexus-config-yaml`, `terrahash-autopilot-plugin`, `dotfiles`, `ryno-warp-slackbot`. Linking any of these is a placeholder until you name the allowed set.

## Cloudflare size notes after encode (estimate, not yet encoded)

- A5/A6 WebP/AVIF at 2048: expect well under 1 MiB each.
- A3 scrub encode (dense GOP, no audio) plus a mobile 9:16 sibling: likely 2-8 MiB depending on CRF. Still under 25 MiB. 720 px source will look soft on a desktop scrub; do not upscale as a full-bleed hero.
- If a future clip exceeds 25 MiB, proposed fallback is R2 + public URL, not silent drop. No R2 binding will be created without approval.
