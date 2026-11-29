"""Dated legal-order resolver for GRAP stages and scoped directions.

Orders are archived observations of documents. A stage is never inferred from an AQI value.
Orders here are date-only, so on a transition day the state is "transition time unverified"
unless the caller says which order has already taken effect (`after_order_id`).
"""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Sequence
from datetime import date, datetime, timedelta
from functools import lru_cache, partial

from pydantic import TypeAdapter

from app.calculators import text_slot
from app.config import load_json, registry
from app.models import OrderEvent, OrderState, Slot

GRAP_STAGE = "III"
GRAP_JURISDICTION = "delhi_ncr"


@lru_cache(maxsize=1)
def load_orders() -> tuple[OrderEvent, ...]:
    """Load and validate `data/orders.json` once."""
    raw = json.dumps(load_json("orders.json")["orders"])
    return tuple(TypeAdapter(list[OrderEvent]).validate_json(raw))


def _grap_events(orders: Sequence[OrderEvent]) -> list[OrderEvent]:
    """GRAP Stage III invoke/revoke events in time order."""
    events = [o for o in orders if o.stage == GRAP_STAGE and o.jurisdiction == GRAP_JURISDICTION]
    return sorted(events, key=lambda o: (o.effective_from, o.id))


def _order_slots(event: OrderEvent) -> tuple[Slot, ...]:
    """Date and context-AQI slots for the governing order (values from the order record)."""
    slots = [
        text_slot(
            slot_id="order.date",
            value=event.issued_date.isoformat(),
            display=f"{event.issued_date:%d %b %Y}",
            unit="date",
            fmt="date",
            source_id=event.source_id,
            evidence_kind="archived observation",
        )
    ]
    if event.context_aqi is not None:
        slots.append(
            text_slot(
                slot_id="order.aqi",
                value=str(event.context_aqi),
                display=str(event.context_aqi),
                unit=f"city AQI as stated in the order ({event.context_aqi_label})",
                fmt="count",
                source_id=event.source_id,
                evidence_kind="archived observation",
            )
        )
    return tuple(slots)


SCOPED_DIRECTION = "scoped_direction"


def _scoped_slots(events: Iterable[OrderEvent]) -> tuple[Slot, ...]:
    """Date slots for a time-bounded direction in force on the day (e.g. the 30 Oct direction).

    The slots carry its issue date and window. What it covers (construction and office
    attendance) is copy taken from para 5 of the signed 17 Nov 2026 order, cited by its source.
    """
    slots: list[Slot] = []
    for event in events:
        if not event.stage.startswith(SCOPED_DIRECTION) or event.effective_until is None:
            continue
        start, until = event.effective_from, event.effective_until
        window = (
            f"{start.day}–{until.day} {until:%b}"
            if (start.year, start.month) == (until.year, until.month)
            else f"{start.day} {start:%b}–{until.day} {until:%b}"
        )
        slots += [
            text_slot(
                slot_id="order.scoped_date",
                value=event.issued_date.isoformat(),
                display=f"{event.issued_date:%d %b %Y}",
                unit="date",
                fmt="date",
                source_id=event.source_id,
                evidence_kind="archived observation",
            ),
            text_slot(
                slot_id="order.scoped_window",
                value=f"{start.isoformat()}/{until.isoformat()}",
                display=window,
                unit="date",
                fmt="date",
                source_id=event.source_id,
                evidence_kind="archived observation",
            ),
        ]
    return tuple(slots)


def _latest_held(events: Sequence[OrderEvent]) -> tuple[Slot, ...]:
    """Slot naming the newest GRAP order the build holds (Latest mode tells families to check)."""
    if not events:
        return ()
    newest = max(events, key=lambda e: (e.issued_date, e.id))
    return (
        text_slot(
            slot_id="order.latest_held",
            value=newest.issued_date.isoformat(),
            display=f"{newest.issued_date:%d %b %Y}",
            unit="date",
            fmt="date",
            source_id=newest.source_id,
            evidence_kind="archived observation",
        ),
    )


def _checked(last_checked: date | None) -> tuple[Slot, ...]:
    """Slot for the date the order records were last compared with the signed list."""
    if last_checked is None:
        return ()
    return (
        text_slot(
            slot_id="order.checked",
            value=last_checked.isoformat(),
            display=f"{last_checked:%d %b %Y}",
            unit="date",
            fmt="date",
            source_id="contract.build",
            evidence_kind="archived observation",
        ),
    )


def resolve_order(
    jurisdiction: str,
    as_of: date,
    after_order_id: str | None = None,
    *,
    now: datetime | None = None,
    orders: Sequence[OrderEvent] | None = None,
) -> OrderState:
    """Resolve the GRAP Stage III state and scoped rules for a jurisdiction on a date.

    Args:
        jurisdiction: e.g. "delhi_ncr"; anything else is out of scope.
        as_of: the local date being described.
        after_order_id: on a transition day, the order already known to have taken effect.
        now: current time in Latest mode; enables the 24 h verification check.
        orders: override records (tests); defaults to `data/orders.json`.
    """
    records = tuple(load_orders() if orders is None else orders)
    last_checked, recent = _last_check(records, now)
    state = partial(OrderState, as_of=as_of, last_verified=last_checked, verified_recently=recent)
    if jurisdiction != GRAP_JURISDICTION:
        return state(
            status="out_of_scope",
            stage=None,
            continuing_stages=(),
            order_ids=(),
            scoped_rule_ids=(),
            signed_url=None,
            slots=(),
        )
    return _grap_state(records, jurisdiction, as_of, after_order_id, last_checked, state)


def _last_check(records: Sequence[OrderEvent], now: datetime | None) -> tuple[date | None, bool]:
    """When the records were last compared with the signed list, and whether that was recent."""
    last_checked = max((o.checked_at for o in records), default=None)
    if now is None or last_checked is None:
        return last_checked, False
    checked = datetime.combine(last_checked, datetime.min.time(), tzinfo=now.tzinfo)
    return last_checked, now - checked <= timedelta(hours=registry().int("policy_age"))


def _apply(
    events: Sequence[OrderEvent], as_of: date, after_order_id: str | None
) -> tuple[list[OrderEvent], OrderEvent | None]:
    """Orders in effect by `as_of`, and a same-day order not yet known to have taken effect."""
    applied: list[OrderEvent] = []
    for event in events:
        if event.effective_from < as_of:
            applied.append(event)
        elif event.effective_from == as_of:
            if after_order_id == event.id:
                applied.append(event)
            elif after_order_id is None or after_order_id not in {e.id for e in applied}:
                return applied, event
    return applied, None


def _grap_state(
    records: Sequence[OrderEvent],
    jurisdiction: str,
    as_of: date,
    after_order_id: str | None,
    last_checked: date | None,
    state: Callable[..., OrderState],
) -> OrderState:
    """GRAP Stage III in the jurisdiction: transition, no record, in force or revoked."""
    scoped = tuple(
        o.id
        for o in records
        if o.stage != GRAP_STAGE
        and o.jurisdiction == jurisdiction
        and o.effective_from <= as_of
        and (o.effective_until is None or as_of <= o.effective_until)
    )
    events = _grap_events(records)
    extra = (*_scoped_slots(o for o in records if o.id in scoped), *_latest_held(events))
    applied, pending = _apply(events, as_of, after_order_id)
    if pending is not None:
        return state(
            status="transition_unverified",
            stage=GRAP_STAGE,
            continuing_stages=(),
            order_ids=tuple(e.id for e in (*applied, pending)),
            scoped_rule_ids=scoped,
            signed_url=pending.signed_url,
            slots=(*_order_slots(pending), *_checked(last_checked), *extra),
        )
    if not applied:
        return state(
            status="no_record",
            stage=None,
            continuing_stages=(),
            order_ids=(),
            scoped_rule_ids=scoped,
            signed_url=None,
            slots=extra,
        )
    governing = applied[-1]
    return state(
        status="stage_active" if governing.action == "invoke" else "stage_revoked",
        stage=GRAP_STAGE,
        continuing_stages=governing.continuing_stages,
        order_ids=tuple(e.id for e in applied),
        scoped_rule_ids=scoped,
        signed_url=governing.signed_url,
        slots=(*_order_slots(governing), *_checked(last_checked), *extra),
    )


BLANKET_CONSTRUCTION = (
    "all construction may resume",
    "all construction can resume",
    "all construction is allowed",
    "all construction allowed",
    "construction can resume everywhere",
    "construction may resume everywhere",
)


def claims_blanket_construction(text: str) -> bool:
    """True when `text` claims all construction may resume; such a claim is always rejected.

    Revoking Stage III never authorises a blanket construction notice: the 17 Nov order retains the
    separate 30 Oct direction for its own period, and this build does not model its details.
    """
    lowered = text.lower()
    return any(phrase in lowered for phrase in BLANKET_CONSTRUCTION)
