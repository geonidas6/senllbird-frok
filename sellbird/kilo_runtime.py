"""Text-only calls through the operator's installed Kilo CLI.

Prospect pages and replies are untrusted input.  Kilo therefore gets no tools,
project configuration, plugins or external skills during Sellbird calls.
"""

import asyncio
import json
import os
import shutil
import tempfile
from pathlib import Path


KILO_CONFIG = json.dumps({
    "permission": {"*": "deny"},
    "instructions": [],
    "share": "disabled",
    "agent": {"sellbird": {
        "mode": "primary", "permission": {"*": "deny"},
        "prompt": "Answer the user's request in plain text. Never invoke tools.",
    }},
})


def executable() -> str | None:
    return shutil.which("kilo")


async def run(prompt: str, model: str = "", timeout: float = 300) -> tuple[str, dict]:
    binary = executable()
    if not binary:
        raise RuntimeError("Kilo CLI is not available on the server.")
    auth_source = os.environ.get("SELLBIRD_KILO_AUTH_SOURCE", "")
    if auth_source:
        source = Path(auth_source)
        if not source.is_file():
            raise RuntimeError("The server's Kilo login is unavailable.")
        target = Path.home() / ".local" / "share" / "kilo" / "auth.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".tmp")
        temporary.write_bytes(source.read_bytes())
        temporary.chmod(0o600)
        temporary.replace(target)
    command = [binary, "run", "--pure", "--agent", "sellbird", "--format", "json",
               "--title", "Sellbird"]
    if model:
        command.extend(["--model", model])
    env = os.environ.copy()
    env.update({
        "KILO_CONFIG_CONTENT": KILO_CONFIG,
        "KILO_DISABLE_PROJECT_CONFIG": "1",
        "KILO_DISABLE_EXTERNAL_SKILLS": "1",
        "KILO_DISABLE_CLAUDE_CODE": "1",
    })
    with tempfile.TemporaryDirectory(prefix="sellbird-kilo-") as cwd:
        process = await asyncio.create_subprocess_exec(
            *command, cwd=cwd, env=env, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            # Kilo reads an absent positional message from stdin. Keep website
            # content and prospect details out of the process command line.
            stdout, _ = await asyncio.wait_for(process.communicate(prompt.encode()), timeout=timeout)
        except BaseException:
            process.kill()
            await process.wait()
            raise
    if process.returncode:
        raise RuntimeError("Kilo CLI did not complete the request.")
    parts = []
    usage = {"input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0}
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        kind = event.get("type")
        part = event.get("part") or {}
        if kind in ("error", "tool_use", "tool_result"):
            raise RuntimeError("Kilo attempted a tool or returned an error.")
        if kind == "text":
            parts.append(str(part.get("text") or ""))
        if kind == "step_finish":
            tokens = part.get("tokens") or {}
            usage["input_tokens"] += int(tokens.get("input") or 0)
            usage["output_tokens"] += int(tokens.get("output") or 0)
            usage["cost_usd"] += float(part.get("cost") or 0)
    return "".join(parts).strip(), usage
