from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from sellbird.agents.scout import Scout
from sellbird.collectors import discover
from sellbird.offer import save_company
import yaml


def scout_for_markets(state, *, worldwide=True):
    icp = SimpleNamespace(
        geography=["Lomé, Togo", "Paris, France", "Dakar, Sénégal"],
        industries=["commerces", "restaurants", "hôtels", "startups"],
        company_size="Petites et moyennes entreprises",
        geo_coordinates={},
        worldwide=worldwide,
    )
    config = SimpleNamespace(icp=icp)
    return Scout(SimpleNamespace(), state, config, SimpleNamespace())


@pytest.mark.asyncio
async def test_market_rotation_persists_and_includes_worldwide_queries():
    state = SimpleNamespace(increment_setting=AsyncMock(side_effect=range(1, 11)))
    scout = scout_for_markets(state)

    markets = []
    for _ in range(10):
        await scout._select_search_market()
        markets.append(scout._search_geo)
        queries = scout._build_company_search_queries()
        assert all("Petites et moyennes entreprises" not in q for q in queries)
        if scout._search_geo:
            assert any(scout._search_geo in q for q in queries)

    assert markets == [
        "Lomé, Togo", "Paris, France", "Dakar, Sénégal", "Lomé, Togo", "",
        "Dakar, Sénégal", "Lomé, Togo", "Paris, France", "Dakar, Sénégal", "",
    ]
    assert scout._fallback_geo == "Lomé, Togo"
    assert state.increment_setting.await_count == 10


@pytest.mark.asyncio
async def test_worldwide_cycle_keeps_a_local_directory_fallback(monkeypatch):
    state = SimpleNamespace(
        increment_setting=AsyncMock(return_value=5),
        company_exists=AsyncMock(return_value=False),
    )
    scout = scout_for_markets(state)
    scout._scrape_company_info = AsyncMock(return_value={"name": "", "description": ""})
    monkeypatch.setattr(discover, "geocode_city", AsyncMock(return_value="48.85,2.35,20"))
    fetch = AsyncMock(return_value=[
        SimpleNamespace(domain="example.fr", name="Exemple", website="https://example.fr",
                        category="shop", source_url="https://www.openstreetmap.org/node/1"),
    ])
    monkeypatch.setattr(discover.OpenStreetMap, "fetch", fetch)

    await scout._select_search_market()
    companies = await scout._find_companies_via_osm()

    assert scout._search_geo == ""
    assert scout._fallback_geo == "Paris, France"
    assert companies[0]["domain"] == "example.fr"
    assert fetch.await_args.args[2].location == "Paris, France"


@pytest.mark.asyncio
async def test_osm_fallback_keeps_only_new_companies_with_websites(monkeypatch):
    state = SimpleNamespace(company_exists=AsyncMock(return_value=False))
    scout = scout_for_markets(state)
    scout._search_geo = "Paris, France"
    scout._fallback_geo = "Paris, France"
    scout._market_cycle = 1
    scout._scrape_company_info = AsyncMock(return_value={"name": "", "description": ""})
    geocode = AsyncMock(return_value="48.8566,2.3522,20")
    monkeypatch.setattr(discover, "geocode_city", geocode)
    fetch = AsyncMock(return_value=[
        SimpleNamespace(domain="", name="Sans site", website="", category="shop",
                        source_url="https://www.openstreetmap.org/node/1"),
        SimpleNamespace(domain="example.fr", name="Exemple", website="https://example.fr",
                        category="shop", source_url="https://www.openstreetmap.org/node/2"),
    ])
    monkeypatch.setattr(discover.OpenStreetMap, "fetch", fetch)

    companies = await scout._find_companies_via_osm()

    assert len(companies) == 1
    assert companies[0]["domain"] == "example.fr"
    assert companies[0]["source"] == "discover:osm"
    assert fetch.await_args.args[2].location == "Paris, France"
    geocode.assert_awaited_once()


def test_worldwide_targeting_can_be_changed_from_company_settings(tmp_path):
    path = tmp_path / "sellbird.local.yaml"
    path.write_text("icp:\n  geography: [Paris, France]\n  worldwide: false\n")
    save_company(path, "icp", {"worldwide": True})
    assert yaml.safe_load(path.read_text())["icp"]["worldwide"] is True
    with pytest.raises(ValueError, match="true or false"):
        save_company(path, "icp", {"worldwide": "false"})
