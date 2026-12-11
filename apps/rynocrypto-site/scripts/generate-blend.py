"""One Kling 4.0 blend of the dark shelf fly-through into the robot hall.

Uses the Bitwarden Kie key. No retries. Does not print the key.
"""
import base64
import datetime
import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out/blend-wave"
OUT.mkdir(parents=True, exist_ok=True)
STATE = OUT / "jobs.json"
DARK = OUT / "dark-ref.mp4"
ROBOT = OUT / "robot-ref.mp4"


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
PROMPT = (
    "Start inside @video_1, the dark industrial aisle of miner shelves, camera moving forward. "
    "Continuously transform that same aisle into the clean modern hall in @video_2. "
    "Stylized non-human robots from @video_2 walk into the aisle and work along the racks. "
    "No cut, no reverse, no text, no logos, no screens, no people, no brand marks."
)


def request(url, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + KEY},
    )
    with urllib.request.urlopen(req, timeout=180) as response:
        return json.load(response)


def save(state):
    STATE.write_text(json.dumps(state, indent=2) + "\n")


def upload(path):
    encoded = "data:video/mp4;base64," + base64.b64encode(path.read_bytes()).decode()
    result = request(
        "https://kieai.redpandaai.co/api/file-base64-upload",
        {"base64Data": encoded, "uploadPath": "scrollcraft", "fileName": path.name},
    )
    url = (result.get("data") or {}).get("downloadUrl") or (result.get("data") or {}).get("fileUrl")
    if not isinstance(url, str) or not url.startswith("https://"):
        raise RuntimeError("upload failed")
    return url


if STATE.exists():
    raise SystemExit("blend state exists; refusing a paid retry")
if not DARK.is_file() or not ROBOT.is_file():
    raise SystemExit("reference clips missing; no job submitted")
opening = request("https://api.kie.ai/api/v1/chat/credit")
balance = opening.get("data")
if opening.get("code") != 200 or balance == 232.0 or not isinstance(balance, (int, float)) or balance < 250:
    raise SystemExit("refusing this account or balance; no job submitted")
state = {
    "approved": "user approved Kie blend of the two hall videos 2026-12-11",
    "account": "bitwarden-kie",
    "balance_before": balance,
    "model": "kling-4.0/reference-to-video",
    "duration": 6,
    "resolution": "720p",
    "expected_credits_note": "720p with reference video listed at 17 credits per billed second on 2026-11-29; billed seconds may include reference time",
    "state": "uploading",
}
save(state)
try:
    dark_url = upload(DARK)
    robot_url = upload(ROBOT)
    state.update(state="submitting", dark_upload=True, robot_upload=True)
    save(state)
    created = request(
        "https://api.kie.ai/api/v1/jobs/createTask",
        {
            "model": "kling-4.0/reference-to-video",
            "input": {
                "prompt": PROMPT,
                "video_urls": [dark_url, robot_url],
                "duration": 6,
                "resolution": "720p",
                "dynamic_range": "sdr",
                "aspect_ratio": "16:9",
                "keep_original_sound": False,
            },
        },
    )
    task = (created.get("data") or {}).get("taskId")
    state.update(
        task_id=task,
        submit_code=created.get("code"),
        timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
    )
    if created.get("code") != 200 or not task:
        state["state"] = "submission failed; no retry"
        state["submit_msg"] = created.get("msg")
        save(state)
        raise RuntimeError("submission failed")
    proof = request("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=" + task)
    if proof.get("code") != 200:
        state["state"] = "not on this key; stopped"
        save(state)
        raise RuntimeError("task not on Bitwarden key")
    state["state"] = "submitted"
    save(state)
    print("submitted", task, "balance_before", balance, flush=True)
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
            dest = OUT / "blend.mp4"
            with urllib.request.urlopen(urls[0], timeout=180) as response:
                dest.write_bytes(response.read())
            after = request("https://api.kie.ai/api/v1/chat/credit")
            state.update(
                state="downloaded",
                path=str(dest),
                bytes=dest.stat().st_size,
                credits_consumed=data.get("creditsConsumed"),
                balance_after=after.get("data"),
            )
            save(state)
            print("downloaded", dest.name, dest.stat().st_size, "balance_after", after.get("data"), flush=True)
            break
        if status in ("fail", "failed"):
            state.update(state="failed; no retry", fail_msg=data.get("failMsg"), credits_consumed=data.get("creditsConsumed"))
            save(state)
            raise RuntimeError("generation failed")
        time.sleep(8)
    else:
        state["state"] = "timed out; no retry"
        save(state)
        raise RuntimeError("timed out")
except Exception as exc:
    print("STOP", type(exc).__name__, flush=True)
    raise SystemExit(1)
print("blend downloaded; visual review still required", flush=True)
