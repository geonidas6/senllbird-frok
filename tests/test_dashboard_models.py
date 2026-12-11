"""The model picker exposes only valid IDs from the selected local CLI."""

import json
import subprocess

import pytest

import sellbird.dashboard as dashboard


def test_model_catalog_uses_selected_cli_and_filters_unusable_entries(monkeypatch):
    calls = []

    def run(command, **kwargs):
        calls.append(command)
        if command[0] == "codex":
            raw = {"models": [
                {"slug": "gpt-test", "visibility": "list", "tool_mode": "direct"},
                {"slug": "hidden-test", "visibility": "hide", "tool_mode": "direct"},
                {"slug": "unsafe-test", "visibility": "list", "tool_mode": "unknown"},
            ]}
            return subprocess.CompletedProcess(command, 0, json.dumps(raw).encode(), b"")
        return subprocess.CompletedProcess(command, 0, b"kilo/model-one\nnot a model\nkilo/model-one\n", b"")

    monkeypatch.setattr(dashboard.shutil, "which", lambda provider: "/bin/" + provider)
    monkeypatch.setattr(dashboard.subprocess, "run", run)
    dashboard._model_catalog_cache.clear()
    assert dashboard._installed_brain_models("codex") == ["gpt-test"]
    assert dashboard._installed_brain_models("kilo") == ["kilo/model-one"]
    assert calls == [["codex", "debug", "models"], ["kilo", "models"]]
    with pytest.raises(ValueError):
        dashboard._installed_brain_models("untrusted")
    dashboard._model_catalog_cache.clear()
