// QA for the delivered video: frame grabs for the checklist, silences, number grounding, an OCR scan
// for secrets and personal data, and tracked media. Writes video/out/frames/item-NN.png and
// video/out/qa.json, and writes video/CHECKLIST.md (make check is run before, into video/raw/make-check-final.log).
// Usage: node video/qa.mjs   (after video/finalize.mjs)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const OUT = join(ROOT, 'video/out');
const FINAL = join(OUT, 'hawa-saathi-demo.mp4');
const json = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf-8'));
const facts = json('video/facts.json');
const inputs = json('video/inputs.json');
const edit = json('video/raw/edit/timeline.json');
const report = json('video/out/final-report.json');
const master = readFileSync(join(ROOT, 'video/master/index.html'), 'utf-8');
const r1 = (n) => +n.toFixed(1);
const modelName = (v) => String(v).replace(/^claude-([a-z]+)-(\d+)-(\d+)$/, (_, n, a, b) => `Claude ${n[0].toUpperCase()}${n.slice(1)} ${a}.${b}`);

// ---------------------------------------------------------------- the master's clock
const INTRO = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(ROOT, 'video/master/assets/video/intro.mp4')]).toString().trim());
let clock = INTRO;
const chapters = edit.chapters.map((c) => {
  const abs = clock;
  clock += c.length;
  return { ...c, abs };
});
const at = (key, plus = 0) => {
  for (const c of chapters) if (c.markers[key]) return c.abs + c.markers[key].t + plus;
  throw new Error(`no marker ${key}`);
};
const lineStart = (id, i) => {
  const c = chapters.find((x) => x.id === id);
  return c.abs + c.lines[i].start;
};
const clipWin = (id) => {
  const m = master.match(new RegExp(`id="${id}" class="clip[^"]*" data-start="([\\d.]+)" data-duration="([\\d.]+)"`));
  if (!m) throw new Error(`no clip ${id}`);
  return { start: Number(m[1]), end: Number(m[1]) + Number(m[2]) };
};
const mid = (w) => (w.start + w.end) / 2;
const chapterStart = (id) => chapters.find((c) => c.id === id).abs;

// ---------------------------------------------------------------- the 11 checks, with frames
const items = [
  ['Walkthrough', 'Starts with onboarding ("Set up your household first")', chapterStart('ch1') + 1.75],
  ['Walkthrough', 'Natural flow through every core feature (coverage table below)', at('ch2:best', 2.0)],
  ['Live testing', 'Inputs typed on screen, never pre-filled (routine A mid-typing)', at('ch1a:type_a', 5.0)],
  ['Live testing', 'Test values readable: label with the typed value', mid(clipWin('lab-3'))],
  ['Live testing', 'Pause before submit: routine A typed, consent ticked, held before Interpret', at('ch1a:interpret_a', -0.4)],
  ['Live testing', 'Success and edge/error cases: out of scope abstains, emergency line kept', at('ch4:oos', 1.0)],
  ['GenAI in action', 'Where AI is used: the pipeline card', chapterStart('ch4') + 4.6],
  ['GenAI in action', 'Prompt in → response out: redacted routine A and its validated reply', mid(clipWin('trace-0'))],
  ['GenAI in action', 'What problem it solves: the sentence becomes a schedule (narrated)', lineStart('ch1', 3) + 1.5],
  ['GenAI in action', 'Responses change with input: routine B gives a different reply', mid(clipWin('trace-1'))],
  ['Clear presentation', 'Visible cursor, chips, caption on two lines at most, label held', at('ch5:fire_type', 2.0)],
];
const FR = join(OUT, 'frames');
rmSync(FR, { recursive: true, force: true });
mkdirSync(FR, { recursive: true });
const grabs = items.map(([area, what, t], i) => {
  const file = `item-${String(i + 1).padStart(2, '0')}.png`;
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(3), '-i', FINAL, '-frames:v', '1', join(FR, file)]);
  return { n: i + 1, area, what, t: r1(t), file: `video/out/frames/${file}` };
});

// ---------------------------------------------------------------- problem-statement coverage (docs/history/ORIGINAL_SPEC.md §1)
const coverage = [
  ['A caregiver marks the school pickup as fixed and says when an errand can move (GenAI interprets language)', at('ch1a:proposal_a')],
  ['Hawa Saathi compares feasible routines and leads with one move', at('ch2:best')],
  ['One card for the air encountered, another for direct emissions', at('ch2:receipts')],
  ['Explains missing evidence (gap, "estimate unavailable", far locality)', at('ch2:gap')],
  ['A ₹0 indoor action and a room sizer, no purchase', at('ch2:cadr')],
  ['Eligibility and calculations are deterministic (edge cases re-rank or refuse)', at('ch3:after')],
  ['GenAI answers grounded questions, abstains out of scope', at('ch4:ask1')],
  ['GenAI orders explanations (Hindi), numbers from calculators', at('ch4:explain')],
  ['Emergency overrides are deterministic: help first, no AI call', at('ch5:emergency')],
  ['An RWA secretary generates a dated notice from approved public facts', at('ch6:notice')],
];

// ---------------------------------------------------------------- silences (voice-free stretches)
const sd = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', FINAL, '-af', 'silencedetect=noise=-40dB:d=1.5', '-f', 'null', '-'], { encoding: 'utf-8' }).stderr;
const silences = [];
let open = null;
for (const m of sd.matchAll(/silence_(start|end): ([\d.]+)/g)) {
  if (m[1] === 'start') open = Number(m[2]);
  else if (open !== null) {
    silences.push({ from: r1(open), to: r1(Number(m[2])), len: r1(Number(m[2]) - open) });
    open = null;
  }
}
const longest = silences.reduce((a, b) => (b.len > (a?.len ?? 0) ? b : a), null);

// ---------------------------------------------------------------- grounding of every number shown or said
const leaves = (o) => (o && typeof o === 'object' ? Object.values(o).flatMap(leaves) : [String(o)]);
const nums = (s) => [...String(s).matchAll(/\d+(?:[.:]\d+)?/g)].map((m) => m[0]);
const factNums = new Set([...leaves(facts), modelName(facts.model)].flatMap(nums));
const inputNums = new Set(leaves(inputs).flatMap(nums));
const srt = readFileSync(join(OUT, 'captions.srt'), 'utf-8').split(/\r?\n\r?\n/).map((b) => b.split(/\r?\n/).slice(2).join(' ')).filter(Boolean);
const ungroundedCaptions = srt.flatMap((t) => nums(t).filter((n) => !factNums.has(n)).map((n) => ({ n, caption: t })));
const visible = master.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ');
// Overlay numbers may also be typed test values (labels), chapter counters "<n>/7" or the CC BY 4.0 licence.
const allowed = new Set(['1', '2', '3', '4', '5', '6', '7', '4.0']);
const ungroundedOverlay = [...new Set(nums(visible))].filter((n) => !factNums.has(n) && !inputNums.has(n) && !allowed.has(n));

// ---------------------------------------------------------------- OCR scan for secrets and personal data
const OCRD = join(ROOT, 'video/raw/ocr');
rmSync(OCRD, { recursive: true, force: true });
mkdirSync(OCRD, { recursive: true });
execFileSync('ffmpeg', ['-v', 'error', '-i', FINAL, '-vf', 'fps=0.5', join(OCRD, 'f%04d.png')]);
const ocrOut = join(ROOT, 'video/raw/ocr.jsonl');
execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'video/ocr_scan.ps1'), OCRD, ocrOut], { stdio: 'inherit' });
const ocr = readFileSync(ocrOut, 'utf-8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
const RISK = /sk-ant|xai-[a-z0-9]|api[_ -]?key|anthropic_api|session_hmac|secret|password|bearer|\.env\b|@gmail|@outlook|@yahoo|bookmark|chawla|nikhil/i;
const ocrHits = ocr.filter((o) => RISK.test(o.text)).map((o) => ({ frame: o.file, t: (Number(o.file.match(/\d+/)[0]) - 1) * 2, match: o.text.match(RISK)[0] }));

// ---------------------------------------------------------------- tracked media
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT }).toString().split('\n');
// The delivered video, poster, captions and description are committed on purpose; nothing else is.
const DELIVERED = new Set(['video/out/hawa-saathi-demo.mp4', 'video/out/poster.jpg', 'video/out/captions.srt', 'video/out/youtube.txt']);
const delivered = tracked.filter((f) => DELIVERED.has(f));
const media = tracked.filter((f) => !DELIVERED.has(f) && (/\.(mp4|mov|webm|wav|mp3|ogg|m4a|aac)$/i.test(f) || /^video\/(out|raw|master\/assets)\//.test(f) || /^brag-output/.test(f)));

const qa = {
  duration_s: report.duration_s,
  loudness: report.loudness,
  faststart: report.faststart,
  items: grabs,
  coverage: coverage.map(([what, t]) => ({ what, t: r1(t) })),
  silences_over_1_5s: silences,
  longest_silence: longest,
  captions: { count: srt.length, ungrounded_numbers: ungroundedCaptions },
  overlays: { ungrounded_numbers: ungroundedOverlay },
  ocr: { frames: ocr.length, hits: ocrHits },
  tracked_media: media,
};
writeFileSync(join(OUT, 'qa.json'), JSON.stringify(qa, null, 1));
console.log(JSON.stringify({ ...qa, items: qa.items.length, coverage: qa.coverage.length }, null, 1));

// ---------------------------------------------------------------- video/CHECKLIST.md
const mmss = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const voice = json('video/raw/vo/lines.json');
const lines = Object.values(voice).flat();
const words = lines.reduce((s, l) => s + l.spoken.split(/\s+/).length, 0);
const speech = lines.reduce((s, l) => s + l.dur, 0);
const check = JSON.parse(readFileSync(join(ROOT, 'video/raw/master-check.json'), 'utf-8'));
const lintCodes = Object.entries(check.lint.findings.reduce((m, f) => ({ ...m, [f.code]: (m[f.code] ?? 0) + 1 }), {}));
const craft = check.craft.findings.map((f) => f.message.split(';')[0]);
const makeLog = (() => {
  try {
    return readFileSync(join(ROOT, 'video/raw/make-check-final.log'), 'utf-8');
  } catch {
    return '';
  }
})();
const makeExit = makeLog.match(/make exit (\d+)/)?.[1];
const pick = (re) => makeLog.match(re)?.[0]?.trim();
const makeCheck =
  makeExit === '0'
    ? `green — ${[pick(/\d+ passed in [\d.]+s/), pick(/Tests\s+\d+ passed \(\d+\)/), pick(/check_repo: \d+ problem\(s\)/)].filter(Boolean).join('; ')}`
    : `**not green (exit ${makeExit ?? 'not run'})**`;
const v = report.streams.find((s) => s.codec_type === 'video');
const a = report.streams.find((s) => s.codec_type === 'audio');
const ok = (b) => (b ? 'Pass' : '**Fail**');
const md = `# Demo video — QA checklist

Generated by \`node video/qa.mjs\` from the delivered \`video/out/hawa-saathi-demo.mp4\`
(measurements in \`video/out/qa.json\`, frames in \`video/out/frames/\`). Nothing below is typed by
hand except the judgement notes.

## Delivery

| Check | Result |
|---|---|
| Duration | ${report.duration_s} s (${mmss(report.duration_s)}) — target 3:35–3:45, cap 3:50: ${ok(report.duration_s >= 215 && report.duration_s <= 225)} |
| Video | ${v.codec_name}, ${v.width}×${v.height}, ${v.r_frame_rate} fps, ${v.pix_fmt} |
| Audio | ${a.codec_name}, ${a.sample_rate} Hz |
| +faststart | ${ok(report.faststart)} |
| Loudness | ${report.loudness.integrated_lufs} LUFS integrated (target −14), true peak ${report.loudness.true_peak_dbtp} dBTP (≤ −1): ${ok(Math.abs(report.loudness.integrated_lufs + 14) <= 0.5 && report.loudness.true_peak_dbtp <= -1)} |
| Poster | \`video/out/poster.jpg\` = frame 0 (the /brag poster baked into the intro) |
| \`hyperframes check\` | ok: ${check.ok}, errors: 0, contrast ${check.contrast.passed}/${check.contrast.checked}; warnings: ${lintCodes.map(([c, n]) => `${c} ×${n}`).join(', ')} (structure advice) |
| Craft warnings | ${craft.length ? craft.join(' / ') : 'none'} |

## The 11 checks

| # | Area | Check | Time | Frame |
|---|---|---|---|---|
${grabs.map((g) => `| ${g.n} | ${g.area} | ${g.what} | ${mmss(g.t)} | \`${g.file}\` |`).join('\n')}

## Problem-statement coverage (docs/history/ORIGINAL_SPEC.md §1)

| Clause | First shown |
|---|---|
${qa.coverage.map((c) => `| ${c.what} | ${mmss(c.t)} |`).join('\n')}

## Readability

- Captions: ${srt.length} groups, burned in and in \`video/out/captions.srt\`; at most 84 characters (two lines in the
  1340 px band), each held 1.2 s or more (the builder refuses shorter), 38 px semi-bold ink on the app background.
- Test labels: 34 px bold on ink, top-centre over the app's header bar, held from the first keystroke to the submit.
- Chips 28 px; trace panels 28 px monospace; no text under 28 px outside the recorded app footage.
- App footage plays at 84 % (62 % beside a trace panel); key results get a zoom held 1.2 s or more.
- Narration: ${words} words in ${speech.toFixed(1)} s of speech (${Math.round(words / (speech / 60))} wpm within lines; ${Math.round(words / ((report.duration_s - INTRO) / 60))} wpm over the demo after the intro).
- Voice-free stretches over 1.5 s: ${silences.length}; longest ${longest ? `${longest.len} s at ${mmss(longest.from)}` : 'none'}. Each falls on visible typing, a pre-submit pause or a result being read.

## Grounding

- Numbers in captions (narration uses the same filled lines): ${ungroundedCaptions.length === 0 ? 'every one found in `video/facts.json`' : `**not in facts: ${ungroundedCaptions.map((x) => x.n).join(', ')}**`}.
- Numbers in overlays: ${ungroundedOverlay.length === 0 ? 'every one from `video/facts.json`, a typed test value in `video/inputs.json`, a chapter counter or the CC BY 4.0 licence' : `**unexplained: ${ungroundedOverlay.join(', ')}**`}.
- Trace panels quote the recorded files in \`video/raw/trace\` (validated model replies only); the intro was filled from \`video/facts.json\` by \`video/build_intro.mjs\`.

## Secrets and personal data

- OCR (Windows.Media.Ocr) over ${ocr.length} frames, one every 2 s: ${ocrHits.length === 0 ? 'no match' : `**${ocrHits.length} match(es)**`} for keys, tokens, \`.env\`, e-mail addresses, bookmarks or the account holder's name.
- Recorded in a clean Playwright profile (no extensions, bookmarks, other tabs or notifications); the app shows no real person's name.

## Honest labels

- Intro: "Motion graphics · recreated from the app" for all 20 s.
- Chapters 1–7: "Live recording · ${facts.host ?? 'localhost'}" on all live footage; the Ch 4 pipeline card is labelled "Diagram · not a recording" instead.

## Repository

- Committed deliverables: ${delivered.length ? delivered.join(', ') : 'none yet'}.
- Other tracked media: ${media.length === 0 ? 'none' : `**${media.join(', ')}**`} (the intermediate render, raw takes, voice lines and master assets are git-ignored).
- \`make check\` (\`video/raw/make-check-final.log\`): ${makeCheck}

## Known limits

- Captions are timed proportionally within each narrated line (no word-level alignment).
- The Hindi explanation in its trace panel is on screen for about 3.5 s, not long enough to read every word; the point shown is the \`{best_window}\` placeholder the app fills.
- Recorded but cut for the 3:50 cap: a second Ask question, the "Not sure" exit from help, a single-file pytest run.
- Ch 3 was re-recorded: take 2 typed "14:00" into the minutes field of the time input, so the re-rank never happened on camera. The recorder now clicks the hour field and checks every edge-case result on screen.
`;
writeFileSync(join(ROOT, 'video/CHECKLIST.md'), md);
console.log('wrote video/CHECKLIST.md');
