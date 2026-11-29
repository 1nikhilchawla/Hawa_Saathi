# AI live check (round 4, ALIGN-04)

Run on 27 Nov 2026 with `uv run python tools/ai_live_check.py --yes-paid-calls`. The tool
sends one real call per task through the app's own code path: `AIService` → `make_provider` →
the Anthropic Messages API.

To repeat it: `make ai-live-check ARGS=--yes-paid-calls` (add `--tasks ask,notice` inside `ARGS`
for a subset). It is paid and opt-in: without `--yes-paid-calls` the script refuses to run, so a
plain `make ai-live-check` makes no call. CI never runs it, and
`test_align04_ai_live_check_is_opt_in_and_never_runs_in_ci` fails if a workflow or `make check`
ever reaches it.

Settings for runs 1 and 2:
- API version `2026-10-21`, model `claude-haiku-5-5`.
- The repo's caps: `max_output_tokens` 384, `llm_deadline` 5 s.
- A fresh cache for each run.

The key was confirmed by length only. No key, header, prompt or model text is recorded here, and
the inputs are fixed example sentences with no personal details. **Provider calls used in round 4:
8 of the 8 allowed** (4 per run, no retries). Run 3 (round 4b, below) used 6 more.

## Run 1: as shipped

| Task | HTTP | Model | Mode | Reason | Latency ms | Tokens in / out | Validator |
|---|---|---|---|---|---:|---|---|
| profile (Hinglish interpret) | 200 | `claude-haiku-5-5` | template | truncated | 4687 | 1238 / 384 | fell back (truncated) |
| explain | 200 | `claude-haiku-5-5` | template | truncated | 3537 | 1194 / 384 | fell back (truncated) |
| ask | 200 | `claude-haiku-5-5` | template | truncated | 3781 | 1192 / 384 | fell back (truncated) |
| notice (Hindi) | 200 | `claude-haiku-5-5` | template | truncated | 3839 | 1038 / 384 | fell back (truncated) |

Every call reached the provider, and every response stopped at the 384-token output cap
(`stop_reason: max_tokens`). Claude Haiku 5.5 runs adaptive thinking by default, and thinking
tokens count against `max_tokens`, so no JSON was left in the answer. Every task fell back to its
checked template. This is the silent failure the audit warned about, with a different cause than
it guessed: the version header was accepted.

**Fix (commit `fix(ALIGN-04): turn off thinking…`):**
- The Anthropic request sends `thinking: {"type": "disabled"}`, which this model accepts at effort
  `high` or below.
- It sends an explicit `output_config.effort: "low"`; the model's default is `medium`.
- The 384-token cap is unchanged.

These are short JSON clause selections that need no reasoning.

## Run 2: after the fix

| Task | HTTP | Model | Mode | Reason | Latency ms | Tokens in / out | Validator |
|---|---|---|---|---|---:|---|---|
| profile (Hinglish interpret) | 200 | `claude-haiku-5-5` | **model** | — | 2504 | 1237 / 98 | **passed** |
| explain | 200 | `claude-haiku-5-5` | template | phrase_off_focus | 3059 | 1193 / 140 | fell back (phrase_off_focus) |
| ask | 200 | `claude-haiku-5-5` | **model** | — | 2594 | 1191 / 87 | **passed** |
| notice (Hindi) | 200 | `claude-haiku-5-5` | template | message_script | 3243 | 1037 / 270 | fell back (message_script) |

Two tasks now produce validated model output. For the other two, the model's candidate was
rejected by the server's own validators, and the checked template was shown instead:
- **explain** picked a phrase outside the requested focus (`phrase_off_focus`).
- **notice (Hindi)** wrote Latin script in a Hindi message (`message_script`).

This is the designed safety behaviour, not an outage. The model text is deliberately not recorded,
so the causes were found in round 4b from the requests themselves (run 3).

## Run 3: after AI-01 (round 4b, 28 Nov 2026)

**Causes, read from the code that builds each request:**
- **explain, `phrase_off_focus`:** for a "time" focus the request offered all eight phrases the
  plan supports, three of them outside that focus (`meal_compare`, `size_room`, `trip_saved`).
  The SPEC instruction "explain exposure and emissions separately when both exist" invites
  exactly those. The request also never said which citations or message placeholders each
  phrase needs, so `citation_mismatch` or `message_missing_placeholder` were the next traps.
- **notice (Hindi), `message_script`:** the validator allows only Devanagari letters in a Hindi
  message. The instructions never said so, and a natural Hindi notice writes GRAP, CAQM, NCR or
  "III" in Latin letters.

**Fix (commit `fix(AI-01): give explain and the notice every fact their validators check`):**
- **Explain request:** offers only the requested focus's phrases, with each phrase's citations
  and required placeholders.
- **Notice request:** each fact lists the placeholders it needs.
- **Narrowed schemas:** both tasks send a schema cut down to what the request offers.
- **Instructions:** both suffixes now state the message rules (Devanagari only for Hindi, no
  digits, every required placeholder) and give one example per language. The SPEC text itself
  is unchanged.
- **Validators:** no validator changed.
- **Output caps:** each task now has its own (profile 384, explain 640, ask 384, notice 768). The
  Hindi notice had used 270 of 384.

Provider calls for round 4b: **6 of the 8 allowed**, no retries.

| Task | HTTP | Model (served) | Mode | Reason | Latency ms | Tokens in / out | Validator |
|---|---|---|---|---|---:|---|---|
| profile (Hinglish interpret) | 200 | `claude-haiku-5-5` | **model** | — | 1902 | 1237 / 98 | **passed** |
| explain (English) | 200 | `claude-haiku-5-5` | **model** | — | 3186 | 1400 / 123 | **passed** |
| explain (Hindi) | 200 | `claude-haiku-5-5` | **model** | — | 2007 | 1401 / 171 | **passed** |
| ask | 200 | `claude-haiku-5-5` | **model** | — | 2379 | 1191 / 78 | **passed** |
| notice (English) | 200 | `claude-haiku-5-5` | **model** | — | 2873 | 1554 / 173 | **passed** |
| notice (Hindi) | 200 | `claude-haiku-5-5` | **model** | — | 2540 | 1555 / 211 | **passed** |

**Before → after:**

| Task | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| profile | truncated | model | model |
| explain (English) | truncated | `phrase_off_focus` | model |
| explain (Hindi) | not run | not run | model |
| ask | truncated | model | model |
| notice (English) | not run | not run | model |
| notice (Hindi) | truncated | `message_script` | model |

All four tasks now reach `mode: model` live, and each output still passes every server
validator before it is shown.

## API version (G-2)

- **Version:** both runs used `2026-10-21` with HTTP 200 on every call. It is now the setting
  default (`ANTHROPIC_VERSION`); `2023-06-01` was not exercised live.
- **Sampling parameters:** a grep of `app/llm` finds no `temperature`, `top_p` or `top_k`.
  `test_align04_request_body_never_carries_sampling_parameters` keeps it that way.

## Cost per call

Measured on run 2, worst case (1,237 tokens in and 270 out; run 3's worst, 1,555 in and 211 out,
costs the same), at the Claude Haiku 5.5 list price of
$0.10 per million input tokens and $0.50 per million output tokens (prompts up to 100K;
<https://platform.claude.com/docs/en/about-claude/pricing>):

- one call costs about $0.00026;
- 300 calls a day cost about $0.08.
