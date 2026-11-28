// QA for the delivered video: frame grabs for the checklist, silences, number grounding, an OCR scan
// for secrets and personal data, and tracked media. Writes video/out/frames/item-NN.png and
// video/out/qa.json, which video/CHECKLIST.md reports. make check is run separately.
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
  ['GenAI in action', 'Where AI is used: the pipeline card', chapterStart('ch4') + 5.6],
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

// ---------------------------------------------------------------- problem-statement coverage (docs/SPEC.md §1)
const coverage = [
  ['A caregiver marks the school pickup as fixed and says when an errand can move (GenAI interprets language)', at('ch1a:proposal_a')],
  ['Hawa Saathi compares feasible routines and leads with one move', at('ch2:best')],
  ['One card for the air encountered, another for direct emissions', at('ch2:receipts')],
  ['Explains missing evidence (gap, "estimate unavailable", far locality)', at('ch2:gap')],
  ['A ₹0 indoor action and a room sizer, no purchase', at('ch2:cadr')],
  ['Eligibility and calculations are deterministic (edge cases re-rank or refuse)', at('ch3:after')],
  ['GenAI orders explanations (Hindi), numbers from calculators', at('ch4:explain')],
  ['GenAI answers grounded questions, abstains out of scope', at('ch4:ask1')],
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
const media = tracked.filter((f) => /\.(mp4|mov|webm|wav|mp3|ogg|m4a|aac)$/i.test(f) || /^video\/(out|raw|master\/assets)\//.test(f) || /^brag-output/.test(f));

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
