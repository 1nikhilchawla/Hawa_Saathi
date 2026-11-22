"""Keyword retrieval over the vetted corpus (`data/passages.json`).

Casefold + NFKC tokens are mapped through reviewed Hindi/Hinglish synonyms to topic tokens.
Passages are filtered by jurisdiction, date and review status, ranked by distinct matched topic
tokens, tie-broken by passage ID, and capped at `max_passages`. Zero relevance means abstain.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import cast

from pydantic import TypeAdapter

from app.config import load_json, registry
from app.models import Passage

TOKEN = re.compile(r"[^\W\d_]+|[0-9a-z]+", re.UNICODE)
REJECTED_STATUS = ("rejected", "withdrawn")
JURISDICTIONS: Mapping[str, tuple[str, ...]] = {
    "delhi_ncr": ("delhi_ncr", "delhi", "india", "international guidance"),
    "unknown": ("india", "international guidance"),
}


@dataclass(frozen=True, slots=True)
class Corpus:
    """Validated passages, synonym map and FAQ topics."""

    version: str
    passages: tuple[Passage, ...]
    synonyms: Mapping[str, str]
    faq: tuple[dict[str, object], ...]


@lru_cache(maxsize=1)
def corpus() -> Corpus:
    """Load the vetted corpus once."""
    doc = load_json("passages.json")
    passages = TypeAdapter(list[Passage]).validate_json(json.dumps(doc["passages"]))
    synonyms = {_fold(k): v for k, v in cast(dict[str, str], doc["synonyms"]).items()}
    return Corpus(
        str(doc["version"]),
        tuple(passages),
        synonyms,
        tuple(cast(list[dict[str, object]], doc["faq"])),
    )


def _fold(text: str) -> str:
    """NFKC then casefold."""
    return unicodedata.normalize("NFKC", text).casefold()


def topics(text: str) -> frozenset[str]:
    """Map free text to reviewed topic tokens; unknown words are dropped."""
    table = corpus().synonyms
    words = TOKEN.findall(_fold(text))
    # Devanagari words include combining marks; split on whitespace for them as well.
    words += _fold(text).split()
    return frozenset(table[w] for w in words if w in table)


def _valid(passage: Passage, jurisdiction: str, as_of: date) -> bool:
    """Jurisdiction, date window and review-status filter."""
    allowed = JURISDICTIONS.get(jurisdiction, JURISDICTIONS["unknown"])
    if passage.jurisdiction not in allowed:
        return False
    if passage.effective_from is not None and as_of < passage.effective_from:
        return False
    if passage.effective_until is not None and as_of > passage.effective_until:
        return False
    return not passage.review_status.startswith(REJECTED_STATUS)


def retrieve(text: str, jurisdiction: str, as_of: date) -> tuple[Passage, ...]:
    """Return at most `max_passages` passages ranked by distinct matched topic tokens."""
    wanted = topics(text)
    if not wanted:
        return ()
    scored = []
    for passage in corpus().passages:
        if not _valid(passage, jurisdiction, as_of):
            continue
        score = len(wanted & set(passage.keywords))
        if score > 0:
            scored.append((-score, passage.id, passage))
    scored.sort(key=lambda item: (item[0], item[1]))
    return tuple(p for _, _, p in scored[: registry().int("max_passages")])


def faq_match(text: str) -> str | None:
    """Return a fixed-FAQ ID when the question is about a bypass topic."""
    wanted = topics(text)
    for item in corpus().faq:
        needed = set(cast(list[str], item["all"]))
        if needed <= wanted:
            return str(item["id"])
    return None


def faq_disposition(faq_id: str) -> str:
    """'answer' or 'abstain' for a fixed FAQ entry."""
    for item in corpus().faq:
        if item["id"] == faq_id:
            return str(item["disposition"])
    raise KeyError(faq_id)
