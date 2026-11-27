"""Pure Decimal calculators and the only display-rounding function, `render_slot`.

Calculators keep full precision and never touch the network or the clock. Rounding happens only
here, with ROUND_HALF_UP and the precision named in the constants registry.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import ROUND_HALF_UP, Decimal

from app.config import registry, sources_by_id
from app.models import Direction, EvidenceKind, Receipt, Slot, SlotFormat, decimal_text

CALC_VERSION = "calc-2026-11-22.1"
MINUS = "−"
EN_DASH = "–"
DEMO_INPUT = "input.demo"
USER_INPUT = "input.user"


class CalculatorError(ValueError):
    """Invalid calculator input (NaN, negative magnitude, reversed range, zero volume...)."""


def input_evidence(input_id: str) -> EvidenceKind:
    """Evidence label for household inputs: the family's own entries or the example household."""
    return "user-reported" if input_id == USER_INPUT else "simulated"


def check_finite_nonnegative(value: Decimal, what: str) -> None:
    """Reject NaN, infinity and negative magnitudes.

    Raises:
        CalculatorError: if the value is not a finite, nonnegative decimal.
    """
    if not value.is_finite() or value < 0:
        raise CalculatorError(f"{what} must be finite and nonnegative")


def check_range(lo: Decimal, hi: Decimal, what: str) -> None:
    """Reject reversed or invalid ranges.

    Raises:
        CalculatorError: if either bound is invalid or lo > hi.
    """
    check_finite_nonnegative(lo, what)
    check_finite_nonnegative(hi, what)
    if lo > hi:
        raise CalculatorError(f"{what} range is reversed")


def round_display(value: Decimal, rounding: str) -> Decimal:
    """Quantise `value` to the decimal places named by registry entry `rounding` (half up)."""
    places = registry().int(rounding)
    return value.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)


def _signed(value: Decimal, rounding: str) -> str:
    """Render one rounded number; a known zero renders as '0'."""
    rounded = round_display(value, rounding)
    if rounded == 0:
        return "0"
    text = decimal_text(abs(rounded))
    return f"{MINUS}{text}" if rounded < 0 else text


def direction_of(value: Decimal) -> Direction:
    """A positive delta is a reduction ('less'), negative is 'more', zero is 'same'."""
    if value > 0:
        return "less"
    if value < 0:
        return "more"
    return "same"


def render_slot(
    *,
    slot_id: str,
    value: Decimal,
    unit: str,
    rounding: str,
    source_id: str,
    evidence_kind: EvidenceKind,
    input_ids: Sequence[str],
    uncertainty: str,
    period: str | None = None,
    signed_delta: bool = False,
    magnitude: bool = False,
) -> Slot:
    """Render a scalar slot with unit, precision, direction, source, period and evidence label.

    Args:
        slot_id: stable slot identifier used by templates and placeholders.
        value: exact value at full precision.
        unit: unit text shown beside the value.
        rounding: registry entry naming the display precision.
        source_id: source of the value.
        evidence_kind: the single evidence label of this value.
        input_ids: IDs of the inputs that produced it.
        uncertainty: copy ID describing the uncertainty.
        period: optional period text.
        signed_delta: when true, direction follows the sign (reduction = 'less').
        magnitude: when true, display the absolute value (direction carries the sign).
    """
    year = _source_year(source_id)
    shown = abs(value) if magnitude else value
    return Slot(
        id=slot_id,
        value=decimal_text(value),
        unit=unit,
        format="decimal",
        precision=registry().int(rounding),
        display=_signed(shown, rounding),
        direction=direction_of(value) if signed_delta else "none",
        period=period,
        source_id=source_id,
        year=year,
        evidence_kind=evidence_kind,
        input_ids=tuple(input_ids),
        uncertainty=uncertainty,
    )


def render_range_slot(
    *,
    slot_id: str,
    lo: Decimal,
    hi: Decimal,
    unit: str,
    rounding: str,
    source_id: str,
    evidence_kind: EvidenceKind,
    input_ids: Sequence[str],
    uncertainty: str,
    period: str | None = None,
) -> Slot:
    """Render a signed range as a delta slot.

    A range wholly above zero is a reduction ('less'); wholly below zero is 'more' and is shown as
    magnitudes; a sign-crossing range keeps its signs and has no direction (R35).
    """
    if lo > hi:
        raise CalculatorError("range is reversed")
    if lo == hi:
        return render_slot(
            slot_id=slot_id,
            value=lo,
            unit=unit,
            rounding=rounding,
            source_id=source_id,
            evidence_kind=evidence_kind,
            input_ids=input_ids,
            uncertainty=uncertainty,
            period=period,
            signed_delta=True,
            magnitude=True,
        )
    direction: Direction
    if lo > 0:
        direction, text = "less", f"{_signed(lo, rounding)}{EN_DASH}{_signed(hi, rounding)}"
    elif hi < 0:
        direction, text = "more", f"{_signed(-hi, rounding)}{EN_DASH}{_signed(-lo, rounding)}"
    elif lo == 0:
        direction, text = "less", f"0{EN_DASH}{_signed(hi, rounding)}"
    elif hi == 0:
        direction, text = "more", f"0{EN_DASH}{_signed(-lo, rounding)}"
    else:
        direction, text = "none", f"{_signed(lo, rounding)}{EN_DASH}{_signed(hi, rounding)}"
    return Slot(
        id=slot_id,
        value=f"{decimal_text(lo)}/{decimal_text(hi)}",
        unit=unit,
        format="range",
        precision=registry().int(rounding),
        display=text,
        direction=direction,
        period=period,
        source_id=source_id,
        year=_source_year(source_id),
        evidence_kind=evidence_kind,
        input_ids=tuple(input_ids),
        uncertainty=uncertainty,
    )


def text_slot(
    *,
    slot_id: str,
    value: str,
    display: str,
    unit: str,
    fmt: SlotFormat,
    source_id: str,
    evidence_kind: EvidenceKind,
    input_ids: Sequence[str] = (),
    uncertainty: str = "unc.none",
    period: str | None = None,
) -> Slot:
    """Render a non-arithmetic slot: a time window, date, dial string or published count."""
    return Slot(
        id=slot_id,
        value=value,
        unit=unit,
        format=fmt,
        precision=None,
        display=display,
        direction="none",
        period=period,
        source_id=source_id,
        year=_source_year(source_id),
        evidence_kind=evidence_kind,
        input_ids=tuple(input_ids),
        uncertainty=uncertainty,
    )


def help_number_slot() -> Slot:
    """The emergency dial string, from the `india_help` registry entry."""
    entry = registry().entry("india_help")
    number = format(registry().dec("india_help"), "f")
    return text_slot(
        slot_id="help.number",
        value=number,
        display=number,
        unit=entry.unit,
        fmt="dial",
        source_id=entry.source_id,
        evidence_kind="archived observation",
    )


def _source_year(source_id: str) -> int:
    """Look up a source's year in `data/sources.json`."""
    return sources_by_id()[source_id].year


def unknown_receipt(
    metric: str,
    unit: str,
    boundary: str,
    reason_id: str,
    source_ids: Sequence[str],
    evidence_kind: EvidenceKind = "study-based scenario",
    *,
    state: str = "unknown",
    baseline_slot: Slot | None = None,
    period: str | None = None,
) -> Receipt:
    """A receipt with no estimate: unknown or blocked, never a silent zero."""
    return Receipt(
        metric=metric,
        state="blocked" if state == "blocked" else "unknown",
        unit=unit,
        boundary=boundary,
        period=period,
        baseline_slot=baseline_slot,
        alternative_slot=None,
        delta_slot=None,
        low_slot=None,
        high_slot=None,
        range_kind=None,
        reason_id=reason_id,
        source_ids=tuple(source_ids),
        input_ids=(),
        calc_version=CALC_VERSION,
        evidence_kind=evidence_kind,
    )
