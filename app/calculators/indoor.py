"""Portable air cleaner room sizer: required operating smoke CADR = target rate × room volume.

The result is a sizing target for a mechanical particle cleaner at its operating speed. It is not
a PM reduction percentage, says nothing about carbon monoxide and implies no purchase.
"""

from __future__ import annotations

from decimal import Decimal

from app.calculators import (
    CALC_VERSION,
    DEMO_INPUT,
    CalculatorError,
    check_finite_nonnegative,
    input_evidence,
    render_slot,
)
from app.config import registry
from app.models import Receipt, Slot


def size_room(
    length_m: Decimal,
    width_m: Decimal,
    height_m: Decimal,
    target: Decimal | None = None,
    *,
    input_id: str = DEMO_INPUT,
) -> Receipt:
    """Return the room volume (m³) and the illustrative smoke CADR (m³/h).

    Args:
        length_m: room length in metres.
        width_m: room width in metres.
        height_m: ceiling height in metres.
        target: clean-air changes per hour; defaults to the registry's `smoke_clean_rate`.
        input_id: `input.user` for the family's own room, `input.demo` for the example.

    Raises:
        CalculatorError: for non-finite, negative or zero dimensions or target.
    """
    rate = registry().dec("smoke_clean_rate") if target is None else target
    _check_positive(
        ((length_m, "length"), (width_m, "width"), (height_m, "height"), (rate, "target rate"))
    )
    volume = length_m * width_m * height_m
    inputs = (input_id,)
    return Receipt(
        metric="smoke_cadr",
        state="estimated",
        unit="m³/h",
        boundary="boundary.room",
        period=None,
        baseline_slot=_volume_slot(volume, input_id),
        alternative_slot=None,
        delta_slot=render_slot(
            slot_id="room.cadr",
            value=rate * volume,
            unit="m³/h",
            rounding="round_cadr",
            source_id="room.epa",
            evidence_kind="study-based scenario",
            input_ids=inputs,
            uncertainty="unc.sizing_target",
        ),
        low_slot=None,
        high_slot=None,
        range_kind=None,
        reason_id="size_room",
        source_ids=("room.epa",),
        input_ids=inputs,
        calc_version=CALC_VERSION,
        evidence_kind="study-based scenario",
    )


def _volume_slot(volume: Decimal, input_id: str) -> Slot:
    """The room volume in m³, sourced to the family's (or the example's) dimensions."""
    return render_slot(
        slot_id="room.volume",
        value=volume,
        unit="m³",
        rounding="round_cadr",
        source_id=input_id,
        evidence_kind=input_evidence(input_id),
        input_ids=(input_id,),
        uncertainty="unc.none",
    )


def _check_positive(values: tuple[tuple[Decimal, str], ...]) -> None:
    """Every dimension and the rate must be finite and greater than zero.

    Raises:
        CalculatorError: naming the first value that is not.
    """
    for value, what in values:
        check_finite_nonnegative(value, what)
        if value == 0:
            raise CalculatorError(f"{what} must be greater than zero")
