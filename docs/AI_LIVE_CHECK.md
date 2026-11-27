# AI live check (round 4, ALIGN-04)

Run on 27 Nov 2026 with `uv run python tools/ai_live_check.py --yes-paid-calls`. The tool
sends one real call per task through the app's own code path: `AIService` → `make_provider` →
the Anthropic Messages API.

Settings for both runs:
- API version `2026-10-21`, model `claude-haiku-5-5`.
- The repo's caps: `max_output_tokens` 384, `llm_deadline` 5 s.
- A fresh cache for each run.

The key was confirmed by length only. No key, header, prompt or model text is recorded here, and
the inputs are fixed example sentences with no personal details. **Provider calls used: 8 of the 8
allowed** (4 per run, no retries).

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

This is the designed safety behaviour, not an outage. The causes were not investigated further:
the model text is deliberately not recorded, and the 8-call budget for this round was spent. Both
are listed as open in `docs/FIXES_ROUND4.md`.

## API version (G-2)

- **Version:** both runs used `2026-10-21` with HTTP 200 on every call. It is now the setting
  default (`ANTHROPIC_VERSION`); `2023-06-01` was not exercised live.
- **Sampling parameters:** a grep of `app/llm` finds no `temperature`, `top_p` or `top_k`.
  `test_align04_request_body_never_carries_sampling_parameters` keeps it that way.

## Cost per call

Measured on run 2, worst case (1,237 tokens in and 270 out), at the Claude Haiku 5.5 list price of
$0.10 per million input tokens and $0.50 per million output tokens (prompts up to 100K;
<https://platform.claude.com/docs/en/about-claude/pricing>):

- one call costs about $0.00026;
- 300 calls a day cost about $0.08.
