"""The Sefako setup must be able to search francophone categories."""

import pytest
import httpx
import hashlib
import yaml

from sellbird.collectors.discover import DiscoveryQuery, OpenStreetMap
from sellbird.config import BrainConfig
from sellbird import dashboard


@pytest.mark.parametrize("term,tag", [
    ("Commerces", "shop=convenience"),
    ("Restaurants", "amenity=restaurant"),
    ("Hôtels", "tourism=hotel"),
    ("Services professionnels", "office=consulting"),
])
def test_french_osm_categories_are_real_tags(term, tag):
    assert tag in OpenStreetMap()._tags(term)


def test_kilo_is_an_explicit_brain_choice():
    assert BrainConfig(provider="kilo").provider == "kilo"


@pytest.mark.asyncio
async def test_overpass_200_error_is_not_an_empty_market(monkeypatch):
    monkeypatch.setattr(OpenStreetMap, "BACKOFF", 0)
    seen = []

    def handler(request):
        seen.append(str(request.url))
        if len(seen) == 1:
            return httpx.Response(200, json={"error": "query refused"})
        return httpx.Response(200, json={"elements": [{
            "type": "node", "id": 9, "tags": {"name": "Commerce local"},
        }]})

    provider = OpenStreetMap()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        found = await provider.fetch(client, {}, DiscoveryQuery(
            term="Restaurants", coordinate="6.1304,1.2158,40", limit=5))
    assert seen[0] == provider.AFRICA_ENDPOINT
    assert len(found) == 1


def test_complete_configuration_requires_a_current_revision_and_valid_schema(tmp_path, monkeypatch):
    target = tmp_path / "sellbird.local.yaml"
    current = yaml.safe_load((dashboard.PROJECT_ROOT / "sellbird.yaml").read_text())
    current["persona"]["company"] = "Before"
    original = yaml.safe_dump(current)
    target.write_text(original)
    monkeypatch.setattr(dashboard, "_offer_config_file", lambda: target)
    monkeypatch.setattr(dashboard, "_check_sellbird_pid", lambda: None)
    revision = hashlib.sha256(original.encode()).hexdigest()

    updated = current.copy()
    updated["persona"] = {**current["persona"], "company": "Sefako"}
    replacement = yaml.safe_dump(updated)
    with pytest.raises(RuntimeError, match="modifiée ailleurs"):
        dashboard._save_validated_config(replacement, "stale")
    with pytest.raises(ValueError, match="Configuration invalide"):
        dashboard._save_validated_config("persona: []", revision)
    assert target.read_text() == original

    result = dashboard._save_validated_config(replacement, revision)
    assert result["success"] is True
    assert yaml.safe_load(target.read_text())["persona"]["company"] == "Sefako"
