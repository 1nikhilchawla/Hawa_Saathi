"""Strict typed records shared by adapters, calculators, planner, AI tasks and the API.

Every model forbids unknown keys and is immutable. Decimals travel as strings so no float ever
touches a displayed number. Datetimes must be timezone-aware.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    StringConstraints,
    model_validator,
)

EvidenceKind = Literal[
    "archived observation", "forecast", "user-reported", "study-based scenario", "simulated"
]
EVIDENCE_KINDS: tuple[str, ...] = (
    "archived observation",
    "forecast",
    "user-reported",
    "study-based scenario",
    "simulated",
)


def _to_decimal(value: object) -> Decimal:
    """Accept a Decimal or a decimal string; reject floats, bools, NaN and infinity.

    Raises:
        ValueError: if the input is not a finite decimal.

    """
    if isinstance(value, Decimal):
        parsed = value
    elif isinstance(value, str):
        try:
            parsed = Decimal(value)
        except InvalidOperation as exc:
            raise ValueError("not a decimal string") from exc
    else:
        raise ValueError("decimals must be sent as strings")
    if not parsed.is_finite():
        raise ValueError("decimal must be finite")
    return parsed


def decimal_text(value: Decimal) -> str:
    """Serialise a Decimal in plain positional notation (never exponent form)."""
    text = format(value, "f")
    return "0" if text in ("-0", "") else text


Dec = Annotated[
    Decimal,
    BeforeValidator(_to_decimal),
    PlainSerializer(decimal_text, return_type=str, when_used="always"),
]
Id = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_.\-]{0,63}$")]
HHMM = Annotated[str, StringConstraints(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
ShortText = Annotated[str, StringConstraints(max_length=120)]


class Strict(BaseModel):
    """Base: strict types, unknown keys forbidden, immutable."""

    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)


# ---------------------------------------------------------------- records (§4.2)


class Source(Strict):
    """A citable source record from `data/sources.json`."""

    id: str
    publisher: str
    year: int
    url: str
    locator: str
    retrieved_on: date | None
    jurisdiction: str
    sha256: str | None = None


Quality = Literal["reported", "missing", "partial", "suspect"]


class Hour(Strict):
    """One hourly PM2.5 interval `[start, end)` with exactly one evidence label."""

    station_id: str
    parameter: Literal["pm25"]
    unit: Literal["µg/m³"]
    start: AwareDatetime
    end: AwareDatetime
    value: Dec | None
    source_id: str
    evidence_kind: EvidenceKind
    coverage_pct: Dec | None
    quality: Quality

    @model_validator(mode="after")
    def _check(self) -> Hour:
        """Enforce one-hour intervals and value/quality consistency."""
        if (self.end - self.start).total_seconds() != 3600:
            raise ValueError("an hour must last exactly one hour")
        if (self.value is None) != (self.quality == "missing"):
            raise ValueError("value is empty if and only if quality is missing")
        if self.value is not None and self.value < 0:
            raise ValueError("negative concentration")
        return self


class OrderEvent(Strict):
    """A dated legal state change (archived observation of a document)."""

    id: str
    record_type: Literal["order"]
    source_id: str
    jurisdiction: str
    issued_date: date
    effective_at: AwareDatetime | None
    effective_from: date
    effective_until: date | None
    action: Literal["invoke", "revoke"]
    stage: str
    continuing_stages: tuple[str, ...]
    applicable_audiences: tuple[str, ...]
    signed_url: str
    corroborating_url: str | None
    checked_at: date
    supersedes_id: str | None
    context_aqi: int | None
    context_aqi_label: str | None
    evidence_kind: Literal["archived observation"]


class Passage(Strict):
    """A vetted corpus passage: an original summary with its source locator."""

    id: str
    source_id: str
    topic: str
    jurisdiction: str
    audience: str
    effective_from: date | None
    effective_until: date | None
    approved_claim_ids: tuple[str, ...]
    summary: str
    summary_hi: str
    locator: str
    review_status: str
    keywords: tuple[str, ...]


Direction = Literal["less", "more", "same", "none"]
SlotFormat = Literal["decimal", "range", "dial", "time", "date", "count"]


class Slot(Strict):
    """A server-rendered value: exact value, display text, unit and provenance."""

    id: str
    value: str
    unit: str
    format: SlotFormat
    precision: int | None
    display: str
    direction: Direction
    period: str | None
    source_id: str
    year: int
    evidence_kind: EvidenceKind
    input_ids: tuple[str, ...]
    uncertainty: str


ReceiptState = Literal["estimated", "known_zero", "unknown", "blocked"]


class Receipt(Strict):
    """An immutable calculator result. `delta_slot` carries the headline quantity."""

    metric: str
    state: ReceiptState
    unit: str
    boundary: str
    period: str | None
    baseline_slot: Slot | None
    alternative_slot: Slot | None
    delta_slot: Slot | None
    low_slot: Slot | None
    high_slot: Slot | None
    range_kind: str | None
    reason_id: str
    source_ids: tuple[str, ...]
    input_ids: tuple[str, ...]
    calc_version: str
    evidence_kind: EvidenceKind


# ---------------------------------------------------------------- ranking


class WindowScore(Strict):
    """Outdoor station concentration-time for one candidate window."""

    start: AwareDatetime
    end: AwareDatetime
    label: str
    contact: Dec


class NotCompared(Strict):
    """A candidate window left out of the comparison, with the reason."""

    start: AwareDatetime
    end: AwareDatetime
    label: str
    reason: Literal["no_reading", "fixed_event", "no_data"]


RankingState = Literal["ranked", "no_clear_comparison", "fixed", "withheld", "no_eligible"]


class Ranking(Strict):
    """The result of searching every eligible window for one flexible event."""

    state: RankingState
    event_id: str
    reason_id: str
    baseline: WindowScore | None
    best: WindowScore | None
    candidates: tuple[WindowScore, ...]
    not_compared: tuple[NotCompared, ...]


# ---------------------------------------------------------------- household inputs (§10.1)

EventKind = Literal["pickup", "errand", "shift", "meal"]
TravelMode = Literal["walk", "cycle", "auto", "bus", "car", "shared", "unknown"]


class Event(Strict):
    """A household event; times live in `Inputs.event_windows`."""

    id: Id
    kind: EventKind
    activity: Literal["walk", "strenuous"] = "walk"
    # How the family travels for this event; never assumed: unknown until they say.
    mode: TravelMode = "unknown"


Burning = Literal["none", "charcoal", "biomass", "gas_heater", "kerosene", "unknown"]


class SafetyFlags(Strict):
    """Structured safety answers. Explicit positives always win."""

    burning_now: Burning
    suspected_co: bool
    severe_breathlessness: bool
    chest_pain: Literal["none", "new_or_concerning", "other"]
    blue_lips: bool
    child_distress: bool
    child_fast_at_rest: bool
    new_breathlessness: bool


Ventilation = Literal["open", "closed", "unknown"]
Fuel = Literal["lpg", "solid", "mixed", "electric", "unknown"]


class Profile(Strict):
    """An adult-managed household profile. Only confirmed fields live here."""

    locality: Id
    language: Literal["en", "hi", "pa"]
    fixed: tuple[Event, ...] = Field(max_length=12)
    flexible: tuple[Event, ...] = Field(max_length=12)
    room: Literal["single", "multiple", "unknown"]
    budget: Literal["zero", "flexible", "unknown"]
    adult_managed: bool
    risk_group: Literal["general", "vulnerable", "unknown"]
    current_fuel: Fuel
    ventilation: Ventilation
    safety: SafetyFlags
    reason: Literal["school", "work", "money", "housing", "time", "other", "unknown"]
    revision: int = Field(ge=0)

    @model_validator(mode="after")
    def _disjoint(self) -> Profile:
        """Reject an event that is both fixed and flexible."""
        fixed_ids = {e.id for e in self.fixed}
        flexible_ids = {e.id for e in self.flexible}
        if fixed_ids & flexible_ids:
            raise ValueError("an event cannot be both fixed and flexible")
        return self


class EventWindow(Strict):
    """When an event happens, from a confirmation widget."""

    event: Id
    start: HHMM
    duration_min: int = Field(ge=1, le=720)


class Span(Strict):
    """The span within which a flexible event may be placed."""

    event: Id
    start: HHMM
    end: HHMM


class Constraint(Strict):
    """A family constraint on the flexible event, e.g. only after 14:00."""

    kind: Literal["not_before", "not_after"]
    time: HHMM


DecPair = tuple[Dec, Dec]


class TripLeg(Strict):
    """A dedicated vehicle leg that the family may replace."""

    event_id: Id
    vehicle: Literal["car", "two_wheeler", "auto", "bus"]
    bs: Literal["BS-IV", "BS-VI"]
    fuel: Literal["diesel", "petrol", "cng"]
    original_runs: bool
    km: DecPair
    detour_km: DecPair
    km_evidence: Literal["user-reported", "simulated"]


class FuelUse(Strict):
    """Kilograms of one fuel burned on one stove for a meal."""

    fuel: Literal["solid", "lpg", "electric", "kerosene"]
    stove: Literal["traditional", "lpg", "induction", "kerosene"]
    kg: Dec


class Meal(Strict):
    """Two scenarios of the same meal."""

    equivalent: bool
    before: tuple[FuelUse, ...] = Field(max_length=12)
    after: tuple[FuelUse, ...] = Field(max_length=12)


class RoomDims(Strict):
    """Room dimensions in metres."""

    length_m: Dec
    width_m: Dec
    height_m: Dec
    evidence: Literal["user-reported", "simulated"] = "simulated"


class Inputs(Strict):
    """Per-plan inputs. A missing group yields an `unknown` receipt, never zero.

    `origin` says whose numbers these are: the family's own entries (`user`, labelled
    user-reported) or the example household (`example`, labelled simulated).
    """

    event_windows: tuple[EventWindow, ...] = Field(max_length=12)
    allowed_span: Span | None = None
    constraint: Constraint | None = None
    trip: TripLeg | None = None
    meal: Meal | None = None
    room: RoomDims | None = None
    action_confirmed: bool = False
    origin: Literal["example", "user"] = "example"


class Context(Strict):
    """Which data the plan uses: the archive replay or latest live data."""

    mode: Literal["archive", "latest"]
    locality: Id
    as_of: date
    scenario_version: str
    language: Literal["en", "hi", "pa"]


class PlanRequest(Strict):
    """Body of `POST /v1/plan`."""

    profile: Profile
    inputs: Inputs
    context: Context


# ---------------------------------------------------------------- safety / orders / plan

SafetyState = Literal["clear", "clarify", "urgent", "emergency"]


class SafetyResult(Strict):
    """Outcome of the safety gate. Template IDs index `data/safety.json` copy."""

    state: SafetyState
    kinds: tuple[str, ...]
    template_ids: tuple[str, ...]
    question_id: str | None
    medicine: bool
    matched: tuple[str, ...]


class OrderState(Strict):
    """Resolved legal state for a jurisdiction and date."""

    status: Literal[
        "stage_active", "stage_revoked", "transition_unverified", "out_of_scope", "no_record"
    ]
    stage: str | None
    continuing_stages: tuple[str, ...]
    order_ids: tuple[str, ...]
    scoped_rule_ids: tuple[str, ...]
    as_of: date
    last_verified: date | None
    verified_recently: bool
    signed_url: str | None
    slots: tuple[Slot, ...]


class Station(Strict):
    """A matched monitoring station."""

    id: str
    name: str
    distance_km: Dec
    source_id: str


class SeriesPoint(Strict):
    """One hour of the chart series (published value or a gap), IST labels."""

    start: AwareDatetime
    end: AwareDatetime
    label: str
    value: Dec | None
    status: Literal["reported", "missing"]


class WindowMark(Strict):
    """A time window drawn on the chart."""

    start: AwareDatetime
    end: AwareDatetime
    label: str


class EventMark(Strict):
    """A fixed event drawn on the chart."""

    label_id: str
    at: AwareDatetime
    label: str


class Markers(Strict):
    """Chart annotations derived from the inputs and the ranking (no new numbers)."""

    baseline_window: WindowMark | None
    best_window: WindowMark | None
    allowed_span: WindowMark | None
    fixed_events: tuple[EventMark, ...]
    axis_ticks: tuple[Dec, ...]


class Plan(Strict):
    """Deterministic plan: safety, ranking, receipts and every displayed slot."""

    version: str
    context: Context
    matched_station: Station | None
    station_state: Literal["matched", "distant", "unmapped"]
    safety: SafetyState
    safety_result: SafetyResult
    action_ids: tuple[str, ...]
    fixed_events: tuple[str, ...]
    ranking: Ranking | None
    receipts: tuple[Receipt, ...]
    slots: tuple[Slot, ...]
    source_ids: tuple[str, ...]
    free_action_id: str | None
    order: OrderState | None
    generation_mode: Literal["template"]
    revision: int
    series: tuple[SeriesPoint, ...] = ()
    series_source_id: str | None = None
    series_evidence: EvidenceKind | None = None
    markers: Markers | None = None


# ---------------------------------------------------------------- AI (§8)


class Consent(Strict):
    """Explicit consent for a remote provider call. Both default to false."""

    adult_managed: bool = False
    allow_remote: bool = False


class Rendered(Strict):
    """A rendered line: text plus the slots and sources it uses."""

    text: str
    lang: Literal["en", "hi", "pa"]
    slot_ids: tuple[str, ...]
    source_ids: tuple[str, ...]


AIMode = Literal["model", "template", "abstained", "blocked"]


class AIResult(Strict):
    """Envelope for every `/v1/ai/*` response."""

    task: Literal["profile", "explain", "ask", "notice"]
    mode: AIMode
    reason: str | None
    candidate_ids: tuple[str, ...]
    rendered: tuple[Rendered, ...]
    citations: tuple[str, ...]
    request_id: str
    proposal: dict[str, str | list[str]] | None = None
    slots: tuple[Slot, ...] = ()


class ErrorBody(Strict):
    """Sanitised error. Never echoes request text or provider bodies."""

    code: int
    message_id: str
    request_id: str
