"""One approved modern-hall clip on the current Bitwarden Kie key. No retries."""
import base64
import datetime
import json
import os
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out/hero-wave"
OUT.mkdir(parents=True, exist_ok=True)
STATE = OUT / "jobs.json"
KEY = os.environ["KIE_AI_API_KEY"]
SOURCE = ROOT / "out/facility-approved/modern-hall.png"
PROMPT = (
    "Locked architectural camera in the same fictional mining hall. "
    "Stylized non-human maintenance robots already in the frame make one small inspection gesture along the racks, then return to a stable standing pose. "
    "Feet stay planted on the floor. Hands stay complete and never pass through equipment. No carried loads. "
    "Cool white light, one warm orange accent, no text, logos, screens, cuts, flicker, or camera reversal."
)


def request(url, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + KEY},
    )
    with urllib.request.urlopen(req, timeout=120) as response:
        return json.load(response)


def save(state):
    STATE.write_text(json.dumps(state, indent=2) + "\n")


if STATE.exists():
    raise SystemExit("hero wave state exists; refusing a paid retry")
if not SOURCE.is_file():
    raise SystemExit("modern hall source missing")
balance = request("https://api.kie.ai/api/v1/chat/credit")
if balance.get("code") != 200:
    raise SystemExit("balance unreadable; no job submitted")
encoded = "data:image/png;base64," + base64.b64encode(SOURCE.read_bytes()).decode()
upload = request(
    "https://kieai.redpandaai.co/api/file-base64-upload",
    {"base64Data": encoded, "uploadPath": "scrollcraft", "fileName": "modern-hall.png"},
)
url = (upload.get("data") or {}).get("downloadUrl") or (upload.get("data") or {}).get("fileUrl")
if not isinstance(url, str) or not url.startswith("https://"):
    raise SystemExit("upload failed; no generation submitted")
state = {
    "approved": "user approved necessary hero generation 2026-12-11",
    "balance_before": balance.get("data"),
    "reserved_credits": 88,
    "model": "kling/v2-1-pro",
    "state": "reserved-before-submit",
}
save(state)
created = request(
    "https://api.kie.ai/api/v1/jobs/createTask",
    {
        "model": "kling/v2-1-pro",
        "input": {
            "prompt": PROMPT,
            "image_url": url,
            "duration": "5",
            "cfg_scale": 0.5,
            "negative_prompt": "text, logos, cuts, camera move, malformed limbs, flicker, screens, brands",
            "nsfw_checker": True,
        },
    },
)
task = (created.get("data") or {}).get("taskId")
state.update(task_id=task, submit_code=created.get("code"), state="submitted", timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat())
save(state)
if created.get("code") != 200 or not task:
    state["state"] = "submission failed; no retry"
    save(state)
    raise SystemExit("submission failed; no retry")
proof = request("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=" + task)
if proof.get("code") != 200:
    state["state"] = "task not owned by this key; stopped"
    save(state)
    raise SystemExit("task read-back failed; stopped")
print("submitted", task, "balance_before", balance.get("data"), flush=True)
deadline = time.monotonic() + 900
while time.monotonic() < deadline:
    record = request("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=" + task)
    data = record.get("data") or {}
    status = data.get("state") or data.get("status")
    if status == "success":
        result = data.get("resultJson")
        result = json.loads(result) if isinstance(result, str) else result
        urls = (result or {}).get("resultUrls") or []
        if not urls:
            raise SystemExit("completed without URL")
        dest = OUT / "modern-robots.mp4"
        with urllib.request.urlopen(urls[0], timeout=180) as response:
            dest.write_bytes(response.read())
        after = request("https://api.kie.ai/api/v1/chat/credit")
        state.update(state="downloaded", path=str(dest), bytes=dest.stat().st_size, balance_after=after.get("data"))
        save(state)
        print("downloaded", dest.stat().st_size, "balance_after", after.get("data"), flush=True)
        break
    if status in ("fail", "failed"):
        state["state"] = "failed; no retry"
        save(state)
        raise SystemExit("generation failed; no retry")
    time.sleep(8)
else:
    state["state"] = "timed out; no retry"
    save(state)
    raise SystemExit("timed out; no retry")
