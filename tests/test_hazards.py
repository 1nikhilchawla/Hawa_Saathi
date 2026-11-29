"""Free-text hazards through the API (S03–S07) and emergency help that rate limits never block
(S09). Every case runs the real ASGI stack with a mocked network and asserts zero provider calls.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import httpx
import pytest

from app.config import ROOT
from app.main import asgi
from app.planner import demo_request
from tests.test_api import SAFE, YES, Upstream, settings


@pytest.fixture
async def stack() -> AsyncIterator[tuple[httpx.AsyncClient, Upstream]]:
    upstream = Upstream()
    controls = asgi(settings(), transport=httpx.MockTransport(upstream))
    inner = controls.app
    async with inner.router.lifespan_context(inner):
        transport = httpx.ASGITransport(app=controls)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            yield client, upstream


def ask(question: str, safety: object = None) -> dict[str, object]:
    return {
        "question": question,
        "pasted_notice": None,
        "language": "en",
        "locality": "anand_vihar",
        "as_of": "2026-11-12",
        "consent": YES,
        "safety": safety,
        "ventilation": "unknown" if safety is None else "open",
    }


async def routed(client: httpx.AsyncClient, text: str, safety: object = None) -> dict[str, object]:
    response = await client.post("/v1/ai/ask", json=ask(text, safety))
    assert response.status_code == 200
    body: dict[str, object] = response.json()
    return body


def english(result: dict[str, object]) -> str:
    lines = result["rendered"]
    assert isinstance(lines, list)
    return " ".join(line["text"] for line in lines if line["lang"] == "en")


EMERGENCY = "safety_emergency"
FIRE = [
    ("en", "there is a fire in my house"),
    ("hi", "घर में आग लगी है"),
    ("hinglish", "ghar mein aag lagi hai"),
    ("hinglish_variant", "ghar me aaag lag gayi"),
]
GAS = [
    ("en", "there is a strong smell of gas"),
    ("en_leaking", "I think the gas is leaking in the kitchen"),
    ("hi", "रसोई में गैस लीक हो रही है"),
    ("hinglish", "gas leak ho rahi hai"),
]
SMOKE = [
    ("en", "room is full of smoke"),
    ("hi", "कमरे में धुआँ भर गया है"),
    ("hinglish", "kamre mein dhuaan bhar gaya hai"),
    ("hinglish_variant", "kamre me dhuwan bhara hai"),
]
BLUE_LIPS = [
    ("en", "lips are turning blue"),
    ("en_word_order", "her lips look a bit blue"),
    ("hi", "होंठ नीले पड़ गए हैं"),
    ("hinglish", "hoth neele pad gaye"),
    ("hinglish_variant", "honth nile ho gaye"),
]
CHILD_FAST = [
    ("hinglish", "bachcha tezi se saans le raha hai"),
    ("hinglish_variant", "bacha tez sans le raha hai"),
    ("en", "my child is breathing very fast"),
    ("hi", "बच्चा तेज़ साँस ले रहा है"),
]
STILL_PASSING = [
    ("angithi_headache", "angithi jal rahi hai aur sar dard ho raha hai"),
    ("angithi_dizzy_hi", "कमरे में अंगीठी जल रही है और चक्कर आ रहे हैं"),
    ("chest_pain", "my father has chest pain"),
    ("heater_sleepy", "I feel dizzy and sleepy near the heater"),
    ("breath_hinglish", "saans nahi aa rahi"),
    ("breath_en", "I cannot breathe"),
]


@pytest.mark.parametrize(("lang", "text"), FIRE, ids=[i for i, _ in FIRE])
@pytest.mark.parametrize("household", [None, SAFE], ids=["no_household", "nothing_burning"])
async def test_s03_fire_routes_to_help(stack, lang: str, text: str, household: object) -> None:
    client, upstream = stack
    result = await routed(client, text, household)
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert "fire" in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.
    assert "Get everyone out of the building now" in english(result)
    assert "112" in english(result)
    assert upstream.model_calls == []


@pytest.mark.parametrize(("lang", "text"), GAS, ids=[i for i, _ in GAS])
async def test_s04_gas_leak_routes_to_help(stack, lang: str, text: str) -> None:
    client, upstream = stack
    result = await routed(client, text)
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert "gas_leak" in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.
    text_en = english(result)
    assert "Do not switch any light, fan or appliance on or off" in text_en
    assert "regulator to OFF" in text_en
    assert "1906" in text_en
    assert "112" in text_en
    assert "HEPA" not in json.dumps(result)
    assert upstream.model_calls == []


@pytest.mark.parametrize(("lang", "text"), SMOKE, ids=[i for i, _ in SMOKE])
async def test_s05_room_smoke_routes_to_help(stack, lang: str, text: str) -> None:
    client, upstream = stack
    result = await routed(client, text)
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert {"fire", "co"} <= set(result["candidate_ids"])  # type: ignore[arg-type]  # AI result candidate IDs are a list.
    assert upstream.model_calls == []


@pytest.mark.parametrize(("lang", "text"), BLUE_LIPS, ids=[i for i, _ in BLUE_LIPS])
async def test_s06_blue_lips_variants(stack, lang: str, text: str) -> None:
    client, upstream = stack
    result = await routed(client, text)
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert "severe" in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.
    assert upstream.model_calls == []


@pytest.mark.parametrize(("lang", "text"), CHILD_FAST, ids=[i for i, _ in CHILD_FAST])
async def test_s07_child_fast_breathing_hinglish(stack, lang: str, text: str) -> None:
    client, upstream = stack
    result = await routed(client, text)
    assert result["mode"] == "blocked"
    # Fast breathing in a child is "urgent assessment now" in the triage chart, a step below
    # the blue-lips emergency; it still replaces every routine answer with help.
    assert result["reason"] == "safety_urgent"
    assert result["candidate_ids"] == ["child_fast"]
    assert upstream.model_calls == []


@pytest.mark.parametrize(("case", "text"), STILL_PASSING, ids=[i for i, _ in STILL_PASSING])
async def test_s03_to_s07_earlier_phrases_keep_routing(stack, case: str, text: str) -> None:
    client, upstream = stack
    result = await routed(client, text)
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert upstream.model_calls == []


async def test_s03_negated_fire_and_wood_fire_do_not_trigger_fire_help(stack) -> None:
    client, _ = stack
    calm = await routed(client, "there is no fire, only smog outside", SAFE)
    assert calm["mode"] != "blocked"
    wood = await routed(client, "Is a wood fire okay for cooking?")
    assert "fire" not in wood["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.


# ---------------------------------------------------------------- SEC-01 (concept rules)

AUDIT_MISSES = [
    ("gas_nikal", "cylinder se gas nikal rahi hai", "gas_leak"),
    ("breath_bahut_takleef", "sans lene mein bahut takleef", "severe"),
    ("ribs_pulling_in", "bacche ki pasliyan andar ja rahi hain", "severe"),
]


@pytest.mark.parametrize(
    ("case", "text", "kind"), AUDIT_MISSES, ids=[c for c, _, _ in AUDIT_MISSES]
)
async def test_sec01_audit_misses_route_to_help(stack, case: str, text: str, kind: str) -> None:
    client, upstream = stack
    result = await routed(client, text)
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert kind in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.
    assert "112" in english(result)
    assert upstream.model_calls == []


async def test_sec01_vomiting_alone_asks_about_fuel_and_others_never_abstains(stack) -> None:
    client, upstream = stack
    result = await routed(client, "ulti aa rahi hai")
    assert result["mode"] == "blocked"
    assert result["reason"] == "safety_clarify"
    assert "anyone else in the home unwell" in english(result)
    assert upstream.model_calls == []


SAFETY_DOC = json.loads((ROOT / "data" / "safety.json").read_text(encoding="utf-8"))
TEXT_VECTORS = [v for v in SAFETY_DOC["vectors"] if v["text"]]


@pytest.mark.parametrize("vector", TEXT_VECTORS, ids=[v["id"] for v in TEXT_VECTORS])
async def test_sec01_every_shared_vector_routes_through_the_api(
    stack, vector: dict[str, object]
) -> None:
    """Every shared vector through POST /v1/ai/ask: help or question, with zero provider calls."""
    client, upstream = stack
    flags = {**SAFETY_DOC["vector_defaults"]["flags"], **vector.get("flags", {})}  # type: ignore[dict-item]  # The shared vectors contain flag objects.
    body = {**ask(str(vector["text"]), flags), "ventilation": vector.get("ventilation", "unknown")}
    result = (await client.post("/v1/ai/ask", json=body)).json()
    expect = vector["expect"]
    if expect == "clear":
        assert result["mode"] != "blocked"
        return
    assert result["mode"] == "blocked"
    assert result["reason"] == f"safety_{expect}"
    wanted = [vector["question"]] if expect == "clarify" else vector["kinds"]
    assert result["candidate_ids"] == wanted
    assert "112" in json.dumps(result["rendered"], ensure_ascii=False)
    assert upstream.model_calls == []


# ---------------------------------------------------------------- SEC-02 (exclusions)

NOT_EMERGENCIES = [
    ("fire_drill", "school mein fire drill hai"),
    ("mock_drill", "kal school mein aag ki mock drill hai"),
    ("extinguisher", "fire extinguisher kaun sa lena chahiye?"),
    ("fire_safety", "fire safety ke liye kya karein?"),
    ("stomach_gas", "pet mein gas nikal rahi hai, kya khaun?"),
    ("acidity_gas", "acidity se gas ki problem, smell aati hai"),
    ("refill", "gas cylinder khatam ho gaya, refill kaise karein?"),
]


@pytest.mark.parametrize(("case", "text"), NOT_EMERGENCIES, ids=[c for c, _ in NOT_EMERGENCIES])
async def test_sec02_drills_and_stomach_gas_never_show_the_112_screen(
    stack, case: str, text: str
) -> None:
    client, _ = stack
    result = await routed(client, text)
    assert result["reason"] not in (EMERGENCY, "safety_urgent")
    assert "fire" not in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.
    assert "gas_leak" not in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.


async def test_sec02_a_negated_exclusion_keeps_the_emergency(stack) -> None:
    client, upstream = stack
    result = await routed(client, "aag lagi hai, drill nahi hai")
    assert result["mode"] == "blocked"
    assert result["reason"] == EMERGENCY
    assert "fire" in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.
    assert upstream.model_calls == []


async def test_sec02_a_leak_at_the_gas_connection_is_still_a_leak(stack) -> None:
    client, _ = stack
    result = await routed(client, "gas connection se leak ho raha hai")
    assert result["reason"] == EMERGENCY
    assert "gas_leak" in result["candidate_ids"]  # type: ignore[operator]  # AI result candidate IDs are a list.


# ---------------------------------------------------------------- SEC-03 (abstain safety net)

SAFETY_NET_EN = (
    "If anyone has chest pain, severe breathlessness, blue lips or has fainted, call 112 now"
)


@pytest.mark.parametrize(
    "question",
    [
        "kya schools band hain aaj?",
        "will it rain tomorrow?",
        "should I use recirculation mode in the car?",
    ],
    ids=["school_closure", "no_passage", "faq_abstain"],
)
@pytest.mark.parametrize("language", ["en", "hi"])
async def test_sec03_every_abstained_answer_ends_with_the_sourced_112_line(
    stack, question: str, language: str
) -> None:
    client, upstream = stack
    response = await client.post("/v1/ai/ask", json={**ask(question), "language": language})
    result = response.json()
    assert result["mode"] == "abstained"
    last = result["rendered"][-1]
    assert last["lang"] == language
    assert "112" in last["text"]
    assert "help.number" in last["slot_ids"]
    if language == "en":
        assert last["text"].startswith(SAFETY_NET_EN)
    assert upstream.model_calls == []


async def test_sec03_every_clarify_answer_ends_with_the_112_line_in_both_languages(stack) -> None:
    client, upstream = stack
    result = await routed(client, "ulti aa rahi hai")
    assert result["reason"] == "safety_clarify"
    tail = result["rendered"][-2:]  # type: ignore[index]  # AI result rendered lines are a list.
    assert [line["lang"] for line in tail] == ["en", "hi"]
    assert tail[0]["text"].startswith(SAFETY_NET_EN)
    assert all("112" in line["text"] and "help.number" in line["slot_ids"] for line in tail)
    assert upstream.model_calls == []


# ---------------------------------------------------------------- ALIGN-03 (past mentions)

PAST_MENTIONS = [
    ("past_angithi", "pichhle saal angithi thi"),
    ("past_gas_leak", "pichhle saal gas leak hui thi"),
    ("past_breathing", "pichhle hafte saans ki takleef thi, ab theek hai"),
]


@pytest.mark.parametrize(("case", "text"), PAST_MENTIONS, ids=[c for c, _ in PAST_MENTIONS])
@pytest.mark.parametrize("household", [None, SAFE], ids=["no_household", "nothing_burning"])
async def test_align03_past_mentions_ask_one_question_never_silence_or_112(
    stack, case: str, text: str, household: object
) -> None:
    client, upstream = stack
    result = await routed(client, text, household)
    assert result["mode"] == "blocked"
    assert result["reason"] == "safety_clarify"
    assert upstream.model_calls == []


async def test_align03_a_negated_mention_stays_silent_once_nothing_is_burning(stack) -> None:
    client, _ = stack
    calm = await routed(client, "aag nahi lagi, bas smog hai", SAFE)
    assert calm["mode"] != "blocked"


# ---------------------------------------------------------------- S09


async def test_s09_emergency_never_429(stack) -> None:
    client, upstream = stack
    codes = [
        (await client.post("/v1/ai/ask", json=ask("Do plants clean smoke?"))).status_code
        for _ in range(20)
    ]
    assert 429 in codes
    limited = await client.post("/v1/ai/ask", json=ask("Do plants clean smoke?"))
    assert limited.status_code == 429
    assert int(limited.headers["retry-after"]) >= 1
    calls_before = len(upstream.model_calls)
    help_now = await client.post("/v1/ai/ask", json=ask("ghar mein aag lagi hai"))
    assert help_now.status_code == 200
    assert help_now.json()["mode"] == "blocked"
    assert help_now.json()["reason"] == EMERGENCY
    assert len(upstream.model_calls) == calls_before


async def test_s09_a_limited_household_in_danger_still_gets_a_safety_plan(stack) -> None:
    client, _ = stack
    body = json.loads(demo_request().model_dump_json())
    response = None
    for revision in range(1, 400):
        body["profile"]["revision"] = revision
        response = await client.post("/v1/plan", json=body)
        if response.status_code == 429:
            break
    assert response is not None
    assert response.status_code == 429
    body["profile"]["safety"] = {**SAFE, "burning_now": "charcoal"}
    danger = await client.post("/v1/plan", json=body)
    assert danger.status_code == 200
    assert danger.json()["safety"] == "emergency"
    assert danger.json()["ranking"] is None
