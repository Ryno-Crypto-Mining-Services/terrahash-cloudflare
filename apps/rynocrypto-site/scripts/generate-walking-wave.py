"""Walking and working facility media on the Bitwarden Kie key only. No retries."""
import base64
import datetime
import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out/walking-wave"
OUT.mkdir(parents=True, exist_ok=True)
STATE = OUT / "jobs.json"


def bws_key():
    env = {}
    for raw in Path.home().joinpath(".hermes/.env").read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        env[key.strip()] = value.strip().strip('"').strip("'")
    proc = subprocess.run(
        ["bws", "secret", "list", "72974d0e-81af-4678-bab7-b46000985859", "-o", "json"],
        capture_output=True,
        text=True,
        env={**os.environ, "BWS_ACCESS_TOKEN": env["BWS_ACCESS_TOKEN"]},
    )
    if proc.returncode:
        raise SystemExit("Bitwarden list failed; no job submitted")
    return next(row["value"] for row in json.loads(proc.stdout) if row.get("key") == "KIE_AI_API_KEY")


KEY = bws_key()
PREAMBLE = (
    "Architectural concept of a fictional advanced Bitcoin mining hall, corrected verticals, "
    "cool white overhead light and one warm orange accent. Generic unbranded miner racks. "
    "Stylized non-human maintenance robots, complete limbs, feet on the floor, no people, "
    "no logos, no words, no screens, no brands."
)
JOBS = [
    (
        "S1",
        "walking-still",
        "still",
        None,
        14,
        "Wide eye-level view down a clean modern aisle. Three stylized robots are captured mid-stride, walking between the racks and toward service bays. One robot reaches toward a rack with a complete hand. Bright, coordinated, not dim.",
    ),
    (
        "V1",
        "walking-video",
        "video",
        "walking-still.png",
        88,
        "The robots walk naturally along the aisle and one stops to inspect a rack. Continuous forward motion, no cut, no reverse, no morphing limbs.",
    ),
    (
        "S2",
        "working-still",
        "still",
        None,
        14,
        "Closer bay in the same bright hall. Two stylized robots work at adjacent racks: one walks into the bay, the other inspects a miner sled that stays supported on a low trolley. Hands and feet complete.",
    ),
    (
        "V2",
        "working-video",
        "video",
        "working-still.png",
        88,
        "The robots continue working: one walks a few steps along the rack, the other makes a careful inspection movement. The sled stays supported. No camera whip, no cut, no malformed hands.",
    ),
]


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


def upload(path):
    encoded = "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()
    result = request(
        "https://kieai.redpandaai.co/api/file-base64-upload",
        {"base64Data": encoded, "uploadPath": "scrollcraft", "fileName": path.name},
    )
    url = (result.get("data") or {}).get("downloadUrl") or (result.get("data") or {}).get("fileUrl")
    if not isinstance(url, str) or not url.startswith("https://"):
        raise RuntimeError("upload failed")
    return url


if STATE.exists():
    raise SystemExit("walking wave state exists; refusing a rerun")
opening = request("https://api.kie.ai/api/v1/chat/credit")
if opening.get("code") != 200 or opening.get("data") == 232.0:
    raise SystemExit("refusing the stale 232-credit account")
state = {"balance_before": opening.get("data"), "jobs": [], "account": "bitwarden-kie"}
save(state)
print("bitwarden_balance", opening.get("data"), flush=True)
try:
    for ident, name, kind, reference, credits, scene in JOBS:
        spent = sum(row["credits"] for row in state["jobs"])
        if spent + credits > 220:
            raise RuntimeError("wave ceiling reached")
        prompt = PREAMBLE + " " + scene
        if kind == "still":
            payload = {
                "prompt": prompt,
                "aspect_ratio": "16:9",
                "quality": "high",
                "output_format": "png",
                "nsfw_checker": True,
            }
            model = "seedream/5-pro-text-to-image"
        else:
            payload = {
                "prompt": prompt,
                "image_url": upload(OUT / reference),
                "duration": "5",
                "cfg_scale": 0.5,
                "negative_prompt": "text, logos, cuts, malformed limbs, people, brands, screens",
                "nsfw_checker": True,
            }
            model = "kling/v2-1-pro"
        row = {"id": ident, "model": model, "credits": credits, "state": "submitting"}
        state["jobs"].append(row)
        save(state)
        created = request("https://api.kie.ai/api/v1/jobs/createTask", {"model": model, "input": payload})
        task = (created.get("data") or {}).get("taskId")
        row.update(task_id=task, submit_code=created.get("code"), timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat())
        if created.get("code") != 200 or not task:
            row["state"] = "submission failed; no retry"
            save(state)
            raise RuntimeError("submission failed")
        proof = request("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=" + task)
        if proof.get("code") != 200:
            row["state"] = "not on this key; stopped"
            save(state)
            raise RuntimeError("task not on Bitwarden key")
        row["state"] = "submitted"
        save(state)
        print(ident, "submitted", task, flush=True)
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
                    raise RuntimeError("no result URL")
                dest = OUT / (name + (".png" if kind == "still" else ".mp4"))
                with urllib.request.urlopen(urls[0], timeout=180) as response:
                    dest.write_bytes(response.read())
                row.update(state="downloaded", path=str(dest), bytes=dest.stat().st_size)
                state["balance_last"] = request("https://api.kie.ai/api/v1/chat/credit").get("data")
                save(state)
                print(ident, "downloaded", dest.name, dest.stat().st_size, flush=True)
                break
            if status in ("fail", "failed"):
                row["state"] = "failed; no retry"
                save(state)
                raise RuntimeError("generation failed")
            time.sleep(8)
        else:
            row["state"] = "timed out; no retry"
            save(state)
            raise RuntimeError("timed out")
except Exception as exc:
    print("STOP", type(exc).__name__, flush=True)
    raise SystemExit(1)
print("walking wave downloaded; visual review still required", flush=True)
