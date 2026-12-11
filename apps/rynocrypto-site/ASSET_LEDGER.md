# Asset ledger

User approved eight specific jobs, <=260 credits / $1.30, no paid retries. Turnstile-only CSP exception separately approved. No Cloudflare resources or live collection approved.

Costs below are per-call published-price reservations, not independently measured invoices. Balance deltas are account-wide bounds; billing attribution is unknown if another consumer is active.

| ID  | Task ID                          | Model                         | Reserved credits / USD | Final disposition                                     |
| --- | -------------------------------- | ----------------------------- | ---------------------- | ----------------------------------------------------- |
| S1  | 0cf02c3d500db59062d8726172dcdf20 | seedream/5-pro-text-to-image  | 14 / $0.07             | Accepted: fictional modern hall                       |
| S2  | 8e6f44d50239342e0842957491c428a5 | seedream/5-pro-image-to-image | 14 / $0.07             | Accepted: before hall, graded dimmer for comparison   |
| S3  | ee0305000eefb6bcb662fcef9b1f5dfc | seedream/5-pro-text-to-image  | 14 / $0.07             | Excluded: ambiguous gripper contact                   |
| S4  | bd730d5368d845307f3c71976d1437c6 | seedream/5-pro-text-to-image  | 14 / $0.07             | Rejected: unsupported tilted load, unclear grippers   |
| S5  | 5a8d9d0a5a6e27cdeb2fc2fc4cee95ee | seedream/5-pro-text-to-image  | 14 / $0.07             | Accepted: fictional service-clearance detail          |
| S6  | e1ee0ce1540b1e7f96d8728a952d2a1e | seedream/5-pro-image-to-image | 14 / $0.07             | Accepted: fictional portrait hall                     |
| V1  | 9abd2e407bbe9107c633ab15885b64ec | kling/v2-1-pro                | 88 / $0.44             | Rejected: unstable grippers; no verified loop closure |
| V2  | 835eaf267b42c1c40f3fa789d9554f8d | kling/v2-1-pro                | 88 / $0.44             | Rejected: unsafe-looking support and temporal defects |

Raw results: out/facility-approved/{modern-hall,before-hall,inspection,sled-handling,planning-detail,portrait-hall}.png and {inspection-loop,service-loop}.mp4. Jobs and downloaded-result evidence: out/facility-approved/jobs.json. Review contact sheets: lab/asset-review/.

Blend, approved 2026-12-11 after the ffmpeg crossfade was rejected: task bea0159726fd89d3fbb8255f1c60df3e, model kling-4.0/reference-to-video, 720p, 6 seconds, Bitwarden account. Balance 876.0 to 672.0, creditsConsumed 204 ($1.02). No retry. Start frame is the dark shelf aisle; end frame is the bright hall with stylized robots. Midpoint has some ghosted geometry and was not rejected because the sequence does transform rather than cut. Audio stripped before delivery. Delivered as src/assets/facility/hero-blend-20261211.mp4.

Account note, corrected 2026-12-11 after Elvis reported no usage on the refreshed KIE account: these eight calls used the KIE key already loaded in this session, not the current Bitwarden secret `KIE_AI_API_KEY`. Read-back of task `0cf02c3d500db59062d8726172dcdf20` succeeds on the session key and is rejected by the current Bitwarden key. Observed balances: session key 492.0 before and 232.0 after; current Bitwarden key 1080.0, with no ownership of that task. No further generation was submitted. The session now uses the Bitwarden key for any later approved call.

Four stills accepted, two stills excluded/rejected, both new videos rejected. Originals remain unchanged; delivery WebPs are in src/assets/facility/. Existing forward-only hallway footage supplies delivered video. The authored SVG read-only connection diagram supplies a second animated concept loop without another generation call. Rejected media is not copied into dist/.
