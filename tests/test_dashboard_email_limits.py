"""Editing sending limits from the dashboard keeps the rest of the config."""

import hashlib
from pathlib import Path

import pytest
import yaml

import sellbird.dashboard as dashboard


class RequestData:
    def __init__(self, data):
        self.data = data

    async def json(self):
        return self.data


@pytest.mark.asyncio
async def test_email_limits_save_and_reject_invalid_or_stale_edits(tmp_path, monkeypatch):
    target = tmp_path / "sellbird.local.yaml"
    target.write_text((Path(__file__).parents[1] / "sellbird.yaml").read_text())
    monkeypatch.setattr(dashboard, "_resolve_config_file", lambda: target)
    monkeypatch.setattr(dashboard, "_offer_config_file", lambda: target)
    monkeypatch.setattr(dashboard, "_check_sellbird_pid", lambda: None)

    original = target.read_text()
    data = {
        "revision": hashlib.sha256(original.encode()).hexdigest(),
        "max_daily_sends": 7,
        "per_inbox_daily_cap": 7,
        "start": "09:00",
        "end": "17:00",
        "weekdays_only": True,
        "recipient_timezone": True,
    }
    result = await dashboard.save_email_limits(RequestData(data))
    assert result["success"] is True
    updated = yaml.safe_load(target.read_text())
    assert updated["channels"]["email"]["max_daily_sends"] == 7
    assert updated["channels"]["email"]["send_window"]["start"] == "09:00"
    before = yaml.safe_load(original)
    updated["channels"].pop("email")
    before["channels"].pop("email")
    assert updated == before

    assert (await dashboard.save_email_limits(RequestData(data))).status_code == 409
    invalid = {**data, "revision": result["revision"], "end": "08:00"}
    assert (await dashboard.save_email_limits(RequestData(invalid))).status_code == 400
    monkeypatch.setattr(dashboard, "_check_sellbird_pid", lambda: 123)
    assert (await dashboard.save_email_limits(RequestData({**data, "revision": result["revision"]}))).status_code == 409
