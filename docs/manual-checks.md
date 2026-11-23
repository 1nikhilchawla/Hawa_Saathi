# Manual checks

Only results that a person (or the build agent, where stated) actually observed are recorded
here. Anything not yet done says so.

## R30 keyboard, zoom and teach-back

Status: pending — not yet performed. Automated part (jest-axe on every screen, one `h1`,
landmarks, skip link, emergency focus) runs in `web/src/App.test.tsx`.

## A08 live canary

Status: not run. The owner chose to skip the paid model call at the P4 STOP (22 Nov 2026), and no
`ANTHROPIC_API_KEY` or `XAI_API_KEY` exists on the build machine. To run it later:
`ENABLE_PAID_AI=true` plus a key in `.env`, then `uv run python tools/live_smoke.py --paid`.

## Hindi language review

Status: pending. All Hindi strings (help copy, clause bank, passages, UI) are drafts.

## Clinical review of emergency copy

Status: pending. Emergency and urgent templates are marked "clinical and language review
pending"; no reviewer has signed off.

## Screen reader

Status: pending — not yet performed.
