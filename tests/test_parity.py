"""Parity behaviours (final round): AI status, station hero, regional model card, locality
matching, input labels, the sources list and free-text hazard routing. All offline.

Test IDs: P01 status, P02 hero/greeting, P03 regional card, P04 regional never ranks without a
fresh observation, P05 locality matching, P06 user vs example labels, P07 sources page data,
P08 free-text hazards in Ask (question and pasted notice) with zero provider calls.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import AsyncIterator
from datetime import date, datetime, time, timedelta

import httpx
import pytest

from app.adapters.archive import load_archive
from app.adapters.forecast import parse_forecast
from app.conditions import greeting_for, regional_block, replay_hour
from app.config import ROOT, load_json
from app.main import asgi
from app.models import PlanRequest
from app.planner import IST, build_plan, demo_request
from tests.test_api import JSON, KEY, SAFE, YES, Upstream, plan_body, settings

FORECAST = json.loads((ROOT / "tests/fixtures/forecast.json").read_text(encoding="utf-8"))
ARCHIVE_DAY = date.fromisoformat(str(load_json("demo.json")["archive_date"]))


@pytest.fixture
async def stack() -> AsyncIterator[tuple[httpx.AsyncClient, Upstream, object]]:
    upstream = Upstream()
    controls = asgi(settings(), transport=httpx.MockTransport(upstream))
    inner = controls.app
    async with inner.router.lifespan_context(inner):
        transport = httpx.ASGITransport(app=controls)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client, upstream, inner


def _parse(body: dict[str, object]) -> PlanRequest:
    return PlanRequest.model_validate_json(json.dumps(body))


def _request(**changes: object) -> PlanRequest:
    body = json.loads(demo_request().model_dump_json())
    for dotted, value in changes.items():
        group, field = dotted.split("__")
        body[group][field] = value
    body["context"]["locality"] = body["profile"]["locality"]
    return _parse(body)


# ---------------------------------------------------------------- P01 status


async def test_p01_status_reports_names_and_mode_never_a_key(stack) -> None:
    client, _, _ = stack
    response = await client.get("/v1/status")
    body = response.json()
    assert body == {
        "providerEnabled": True,
        "provider": "anthropic",
        "model": body["model"],
        "mode": "model",
        "liveStation": False,
        "lastProvider": None,
    }
    assert KEY not in response.text
    assert "sk-" not in response.text


async def test_p01_status_is_template_mode_when_paid_ai_is_off() -> None:
    controls = asgi(settings(ENABLE_PAID_AI="false"))
    inner = controls.app
    async with inner.router.lifespan_context(inner):
        transport = httpx.ASGITransport(app=controls)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
            body = (await client.get("/v1/status")).json()
    assert body["providerEnabled"] is False
    assert body["mode"] == "template"


# ---------------------------------------------------------------- P02 hero and greeting


def test_p02_greeting_switches_at_registry_hours() -> None:
    def at(hh: int, mm: int) -> datetime:
        return datetime(2026, 11, 26, hh, mm, tzinfo=IST)

    assert greeting_for(at(11, 59)) == "morning"
    assert greeting_for(at(12, 0)) == "afternoon"
    assert greeting_for(at(16, 59)) == "afternoon"
    assert greeting_for(at(17, 0)) == "evening"


def test_p02_hero_hour_is_the_newest_recorded_hour_by_this_time_of_day() -> None:
    hours = load_archive()
    nine = replay_hour(hours, ARCHIVE_DAY, time(9, 5), IST)
    assert nine is not None
    assert nine.start.astimezone(IST).time() == time(8, 0)
    # 11:00–12:00 is missing in the archive: the hero falls back to the newest hour with a value.
    noon = replay_hour(hours, ARCHIVE_DAY, time(12, 16), IST)
    assert noon is not None
    assert noon.start.astimezone(IST).time() == time(10, 0)
    assert noon.value is not None
    assert replay_hour(hours, ARCHIVE_DAY, time(0, 30), IST) is None


async def test_p02_archive_conditions_carry_greeting_and_an_honest_recorded_hero(stack) -> None:
    client, _, _ = stack
    body = (await client.get("/v1/conditions", params={"locality": "anand_vihar"})).json()
    assert body["greeting"] in ("morning", "afternoon", "evening")
    assert body["live_feed"] is False
    assert body["station_distance"] is None
    hero = body["hero"]
    assert hero["status"] == "recorded"
    assert hero["recorded_on"] == "12 Nov 2026"
    if hero["slot"] is not None:
        assert hero["slot"]["source_id"] == "obs.av.nov"
        assert hero["slot"]["evidence_kind"] == "archived observation"
        assert hero["slot"]["period"].endswith("IST, 12 Nov 2026")


# ---------------------------------------------------------------- P03 regional card


def test_p03_regional_block_is_labelled_model_with_valid_time_and_never_a_station() -> None:
    fetched = datetime.fromisoformat(FORECAST["recorded_at"])
    forecast = parse_forecast(FORECAST["body"], fetched)
    now = forecast.hours[0].start + timedelta(minutes=30)
    block = regional_block(forecast, now, IST, rank_eligible=False, rank_reason="no_key")
    assert block["state"] == "available"
    assert "CAMS" in block["label"]
    assert block["evidence_kind"] == "forecast"
    assert block["source_id"] == "cams.model"
    assert block["rank_eligible"] is False
    assert block["rank_reason"] == "no_key"
    assert block["current"]["period"].split(",")[0].endswith("IST")
    assert {s["source_id"] for s in block["hours"]} == {"cams.model"}
    assert {s["evidence_kind"] for s in block["hours"]} == {"forecast"}


async def test_p03_archive_conditions_keep_station_hours_and_model_apart(stack) -> None:
    client, upstream, _ = stack
    body = (await client.get("/v1/conditions", params={"locality": "anand_vihar"})).json()
    assert any(r.url.host == "air-quality-api.open-meteo.com" for r in upstream.requests)
    regional = body["regional"]
    assert regional["label"].startswith("regional model")
    assert regional["rank_eligible"] is False
    assert regional["rank_reason"] == "archive_mode"
    assert {row["slot"]["source_id"] for row in body["hours"]} == {"obs.av.nov"}
    assert all(s["source_id"] == "cams.model" for s in regional["hours"])


# ---------------------------------------------------------------- P04 never ranks unfresh


async def test_p04_regional_model_never_ranks_without_a_fresh_observation(stack) -> None:
    client, _, _ = stack
    latest = (
        await client.get("/v1/conditions", params={"locality": "anand_vihar", "mode": "latest"})
    ).json()
    assert latest["regional"]["rank_eligible"] is False
    assert latest["regional"]["rank_reason"]
    assert latest["hero"]["status"] == "unavailable"
    body = plan_body()
    body["context"]["mode"] = "latest"
    plan = (await client.post("/v1/plan", json=body, headers=JSON)).json()
    assert plan["ranking"]["state"] != "ranked"
    assert plan["ranking"]["reason_id"].startswith("latest_")


# ---------------------------------------------------------------- P05 localities


def test_p05_localities_match_the_nearest_station_with_data_or_say_none() -> None:
    near = build_plan(_request(profile__locality="karkarduma"))
    assert near.station_state == "matched"
    assert near.matched_station is not None
    assert 0 < near.matched_station.distance_km < 10
    assert len(near.series) == len(load_archive())
    far = build_plan(_request(profile__locality="dwarka_sector_21"))
    assert far.station_state == "distant"
    assert far.matched_station is not None
    assert far.matched_station.distance_km >= 10
    assert far.series == ()
    assert far.ranking is not None
    assert far.ranking.reason_id == "station_distant"


async def test_p05_distant_locality_never_shows_another_stations_readings(stack) -> None:
    client, _, _ = stack
    body = (await client.get("/v1/conditions", params={"locality": "dwarka_sector_21"})).json()
    assert body["station_state"] == "distant"
    assert body["hours"] == []
    assert body["hero"] is None
    assert body["station_distance"]["unit"] == "km"
    near = (await client.get("/v1/conditions", params={"locality": "karkarduma"})).json()
    assert near["station_state"] == "matched"
    assert near["station_distance"]["display"] != "0"


def test_p05_locality_coordinates_keep_their_raw_bytes_and_hashes() -> None:
    record = load_json("stations.json")["locality_coordinates"]
    for raw in record["raw"].values():  # type: ignore[index]  # Provenance fixture has these keys.
        data = (ROOT / raw["path"]).read_bytes()
        assert len(data) == raw["bytes"]
        assert hashlib.sha256(data).hexdigest() == raw["sha256"]


# ---------------------------------------------------------------- P06 labels


def test_p06_user_entries_are_user_reported_and_example_entries_simulated() -> None:
    example = {r.metric: r for r in build_plan(demo_request()).receipts}
    assert example["errand_direct_pm25"].evidence_kind == "simulated"
    assert example["errand_direct_pm25"].source_ids == ("input.demo",)
    user = {r.metric: r for r in build_plan(_request(inputs__origin="user")).receipts}
    assert user["errand_direct_pm25"].evidence_kind == "user-reported"
    assert user["errand_direct_pm25"].source_ids == ("input.user",)
    assert user["meal_direct_pm25"].input_ids == ("input.user",)
    assert user["smoke_cadr"].input_ids == ("input.user",)


def test_p06_a_room_typed_on_the_example_household_is_the_users_entry() -> None:
    body = json.loads(demo_request().model_dump_json())
    body["inputs"]["room"] = {
        "length_m": "5",
        "width_m": "4",
        "height_m": "3",
        "evidence": "user-reported",
    }
    receipts = build_plan(_parse(body)).receipts
    room = next(r for r in receipts if r.metric == "smoke_cadr")
    assert room.input_ids == ("input.user",)
    assert room.baseline_slot is not None
    assert room.baseline_slot.evidence_kind == "user-reported"


def test_p06_user_entries_change_the_receipts() -> None:
    first = build_plan(_request(inputs__origin="user"))
    body = json.loads(demo_request().model_dump_json())
    body["inputs"]["origin"] = "user"
    body["inputs"]["event_windows"][1]["start"] = "09:00"
    second = build_plan(_parse(body))
    contact = {p.metric: p for p in first.receipts}["outdoor_contact"]
    moved = {p.metric: p for p in second.receipts}["outdoor_contact"]
    assert contact.baseline_slot is not None
    assert moved.baseline_slot is not None
    assert contact.baseline_slot.display != moved.baseline_slot.display


# ---------------------------------------------------------------- P07 sources page


async def test_p07_sources_list_has_every_source_hashes_and_missing_hours(stack) -> None:
    client, _, _ = stack
    body = (await client.get("/v1/sources")).json()
    ids = {s["id"] for s in body["sources"]}
    listed = {s["id"] for s in load_json("sources.json")["sources"]}  # type: ignore[union-attr]  # The source registry is a list.
    assert ids == listed
    provenance = load_json("provenance.json")
    assert body["archive"]["raw"]["sha256"] == provenance["raw"]["sha256"]  # type: ignore[index]  # Provenance fixture has these keys.
    obs = next(s for s in body["sources"] if s["id"] == "obs.av.nov")
    assert obs["sha256"] == provenance["raw"]["sha256"]  # type: ignore[index]  # Provenance fixture has these keys.
    assert body["archive_missing"] == ["11:00–12:00 IST, 12 Nov 2026"]
    assert "EnviroCatalysts" in body["archive"]["distributor"]
    example = next(s for s in body["sources"] if s["id"] == "input.demo")
    assert "demo" not in example["publisher"].lower()


# ---------------------------------------------------------------- P08 free-text hazards


def _ask(question: str, notice: str | None = None, safety: object = SAFE) -> dict[str, object]:
    return {
        "question": question,
        "pasted_notice": notice,
        "language": "en",
        "locality": "anand_vihar",
        "as_of": "2026-11-12",
        "consent": YES,
        "safety": safety,
        "ventilation": "open",
    }


async def test_p08_hazards_typed_in_ask_route_to_help_with_zero_calls(stack) -> None:
    client, upstream, _ = stack
    for text in (
        "कमरे में अभी अंगीठी जल रही है",
        "kamre mein angeethi jal rahi hai, sabko chakkar aa raha hai",
        "The angithi is burning in the closed room and my head hurts",
    ):
        result = (await client.post("/v1/ai/ask", json=_ask(text))).json()
        assert result["mode"] == "blocked"
        assert result["reason"] == "safety_emergency"
    assert upstream.model_calls == []


async def test_p08_hazard_in_a_pasted_notice_routes_to_help(stack) -> None:
    client, upstream, _ = stack
    body = _ask("Do plants clean smoke?", notice="kamre mein angeethi jal rahi hai, sabko chakkar")
    result = (await client.post("/v1/ai/ask", json=body)).json()
    assert result["mode"] == "blocked"
    assert upstream.model_calls == []


async def test_p08_ask_works_before_any_household_answers(stack) -> None:
    client, _, _ = stack
    body = _ask("Do plants clean smoke?", safety=None)
    body["ventilation"] = "unknown"
    result = (await client.post("/v1/ai/ask", json=body)).json()
    assert result["mode"] != "blocked"
    hazard = _ask("kamre mein angeethi jal rahi hai, sabko chakkar aa raha hai", safety=None)
    assert (await client.post("/v1/ai/ask", json=hazard)).json()["mode"] == "blocked"


# ---------------------------------------------------------------- U-6 (replay clock)


def test_u6_replay_clock_setting_is_off_by_default_and_validated() -> None:
    from datetime import time

    assert settings().replay_clock is None
    assert settings(REPLAY_CLOCK="13:05").replay_clock == time(13, 5)
    for bad in ("25:00", "1305", "noon", "13:5"):
        with pytest.raises(RuntimeError):
            settings(REPLAY_CLOCK=bad)


async def test_u6_a_pinned_replay_clock_fixes_the_hero_hour_and_the_notice_hour() -> None:
    """Reproducible screenshots: the hero and the notice quote the same pinned hour."""
    controls = asgi(settings(REPLAY_CLOCK="13:05"), transport=httpx.MockTransport(Upstream()))
    inner = controls.app
    async with inner.router.lifespan_context(inner):
        transport = httpx.ASGITransport(app=controls)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            where = {"locality": "anand_vihar"}
            conditions = (await client.get("/v1/conditions", params=where)).json()
            notice = (
                await client.post(
                    "/v1/ai/notice",
                    json={
                        "as_of": "2026-11-12",
                        "locality": "anand_vihar",
                        "language": "en",
                        "consent": {"adult_managed": False, "allow_remote": False},
                        "safety": None,
                        "ventilation": "unknown",
                    },
                )
            ).json()
    assert conditions["hero"]["hour"] == "12:00–13:00"
    assert "12:00–13:00" in conditions["hero"]["slot"]["period"]
    assert any("for 12:00–13:00, 12 Nov 2026" in line["text"] for line in notice["rendered"])


def test_low04_parity_doc_treats_the_ui_fixture_as_a_contract() -> None:
    """The parity record names the fixture contents, readers and regeneration command."""
    doc = (ROOT / "docs" / "history" / "PARITY.md").read_text(encoding="utf-8")
    heading = "## UI fixture contract (`web/src/fixtures/server.json`)"
    assert heading in doc
    section = doc.split(heading, 1)[1].split("\n## ", 1)[0]
    fixture = json.loads((ROOT / "web/src/fixtures/server.json").read_text(encoding="utf-8"))
    for key in sorted(set(fixture) - {"note"}):
        assert f"`{key}`" in section, key
    readers = sorted(
        p.relative_to(ROOT).as_posix()
        for p in (ROOT / "web" / "src").rglob("*.test.ts*")
        if "fixtures/server.json" in p.read_text(encoding="utf-8")
    )
    assert readers
    for reader in readers:
        assert f"`{reader}`" in section, reader
    for phrase in ("contract, not a snapshot", "make fixtures", "13:05 IST", "--require-complete"):
        assert phrase in section, phrase
