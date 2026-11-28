// Apply video/edit.json: compress idle runs in each recorded clip, place every narration line at
// its anchor (freezing the video on the anchor frame when the previous line runs long), encode one
// silent edited clip per chapter and write video/raw/edit/timeline.json for the master composition.
// Usage: node video/plan_edit.mjs [--report]   (--report plans without encoding)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const RAW = join(ROOT, 'video/raw');
const OUT = join(RAW, 'edit');
mkdirSync(OUT, { recursive: true });
const plan = JSON.parse(readFileSync(join(ROOT, 'video/edit.json'), 'utf-8'));
const voice = JSON.parse(readFileSync(join(RAW, 'vo/lines.json'), 'utf-8'));
const reportOnly = process.argv.includes('--report');

/**
 * Frames of one clip with idle runs cut to `keep` seconds and the `cuts` ([from, to] raw seconds)
 * removed, plus a raw-to-edited time map. Idle frames that start inside a `pauses` range (the
 * hold before a submit, with the typed input on screen) keep their real length.
 */
function compress(clip, keep, cuts = [], pauses = []) {
  const text = readFileSync(join(RAW, 'frames', `${clip}.txt`), 'utf-8').split('\n');
  const raw = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i].startsWith('file ') && text[i + 1]?.startsWith('duration ')) {
      raw.push({ file: text[i].slice(6, -1), d: Number(text[i + 1].slice(9)) });
    }
  }
  const frames = [];
  const map = [];
  let rawT = 0;
  let outT = 0;
  let runLeft = null;
  const cutAt = [];
  for (const f of raw) {
    const r0 = rawT;
    const r1 = rawT + f.d;
    let shown = f.d;
    for (const [a, b] of cuts) shown -= Math.max(0, Math.min(r1, b) - Math.max(r0, a));
    shown = Math.max(0, shown);
    const held = pauses.some(([a, b]) => r0 >= a && r0 < b);
    const idle = f.d >= 0.4 && !held;
    if (shown === 0) runLeft = null;
    else if (!idle) runLeft = null;
    else if (runLeft === null) runLeft = keep;
    const d = idle && shown > 0 ? Math.min(shown, runLeft) : shown;
    if (idle && shown > 0) runLeft -= d;
    map.push({ r0, r1, o0: outT, d });
    // Where a cut starts inside this frame, the edit jumps after the part of it that still shows.
    for (const [a] of cuts) if (a >= r0 && a < r1) cutAt.push(+(outT + Math.min(a - r0, d)).toFixed(3));
    if (d > 0.0005) frames.push({ file: f.file, d });
    rawT += f.d;
    outT += d;
  }
  const toOut = (t) => {
    const seg = map.find((s) => t >= s.r0 && t < s.r1) ?? map.at(-1);
    return seg.o0 + Math.min(t - seg.r0, seg.d);
  };
  return { frames, length: outT, toOut, cutAt };
}

const timeline = { chapters: [] };
for (const ch of plan.chapters) {
  let frames = [];
  const markers = {};
  // Every chapter opens on its title card (frozen first frame), Ch 4 then on its pipeline card.
  const lead = plan.title_card + (ch.card ?? 0);
  markers.title = { t: 0, box: null };
  markers.card = { t: plan.title_card, box: null };
  let offset = lead;
  let first = null;
  const cutsAt = [];
  for (const clip of ch.clips) {
    const c = compress(clip, plan.idle_keep, plan.cuts[clip] ?? [], plan.pauses[clip] ?? []);
    if (offset > lead) cutsAt.push(+offset.toFixed(3));
    for (const t of c.cutAt) cutsAt.push(+(offset + t).toFixed(3));
    const events = JSON.parse(readFileSync(join(RAW, `${clip}.events.json`), 'utf-8'));
    for (const e of events) markers[`${clip}:${e.label}`] = { t: offset + c.toOut(e.t), box: e.box ?? null };
    first ??= c.frames[0];
    frames = frames.concat(c.frames);
    offset += c.length;
  }
  frames.unshift({ file: first.file, d: lead });
  const at = (m) => {
    if (!markers[m]) throw new Error(`${ch.id}: no marker ${m}`);
    return markers[m].t;
  };
  /** Hold the frame showing at time t for h more seconds; markers at or after t move by h. */
  function freeze(t, h, label) {
    let acc = 0;
    for (const f of frames) {
      if (t < acc + f.d || f === frames.at(-1)) {
        f.d += h;
        break;
      }
      acc += f.d;
    }
    for (const m of Object.values(markers)) if (m.t >= t) m.t += h;
    for (let k = 0; k < cutsAt.length; k += 1) if (cutsAt[k] >= t) cutsAt[k] += h;
    for (const f of freezes) if (f.at >= t) f.at += h;
    freezes.push({ at: t, hold: h, label });
  }
  const freezes = [];
  for (const [m, after, h] of ch.holds ?? []) freeze(at(m) + after, h, `hold ${m}`);
  const lines = voice[ch.id];
  if (lines.length !== ch.lines.length) throw new Error(`${ch.id}: ${lines.length} voice lines, ${ch.lines.length} anchors`);
  const placed = [];
  let prevEnd = -plan.min_gap;
  let prevAnchor = null;
  ch.lines.forEach(([anchor, shift], i) => {
    const line = lines[i];
    let start = prevEnd + plan.min_gap;
    if (anchor) {
      const target = at(anchor) + shift;
      if (start > target) {
        // Freeze on what the running line is about: the last frame before a cut that lies between
        // the previous anchor and this one, else the frame just before this anchor.
        const lo = prevAnchor === null ? 0 : at(prevAnchor);
        const cut = cutsAt.filter((c) => c >= lo - 0.001 && c <= at(anchor)).sort((a, b) => b - a)[0];
        const t = cut === undefined ? at(anchor) - 0.05 : cut - 0.05;
        freeze(Math.max(0, t), start - target, cut === undefined ? `before ${anchor}` : `before cut to ${anchor}`);
      }
      else start = target;
    }
    if (anchor) prevAnchor = anchor;
    placed.push({ wav: line.wav, start: +start.toFixed(3), dur: line.dur, caption: line.caption });
    prevEnd = start + line.dur;
  });
  let length = frames.reduce((s, f) => s + f.d, 0);
  if (prevEnd + plan.tail > length) {
    frames.at(-1).d += prevEnd + plan.tail - length;
    length = prevEnd + plan.tail;
  }
  const gaps = placed.map((p, i) => +(i === 0 ? p.start : p.start - (placed[i - 1].start + placed[i - 1].dur)).toFixed(2));
  gaps.push(+(length - prevEnd).toFixed(2));
  const frz = freezes.map((f) => `${f.label} +${f.hold.toFixed(1)}`).join(', ');
  const over = gaps.some((g) => g > plan.max_gap);
  console.log(`${ch.id}: ${length.toFixed(1)} s, voice ${placed.reduce((s, p) => s + p.dur, 0).toFixed(1)} s, gaps ${gaps.join(' ')}${over ? '  <-- over max_gap' : ''}
   freezes: ${frz || 'none'}`);
  const list = frames.flatMap((f) => [`file '${f.file}'`, `duration ${f.d.toFixed(4)}`]);
  list.push(`file '${frames.at(-1).file}'`);
  writeFileSync(join(OUT, `${ch.id}.txt`), list.join('\n'));
  if (!reportOnly) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(OUT, `${ch.id}.txt`), '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-crf', '16', '-preset', 'slow', '-movflags', '+faststart', join(OUT, `${ch.id}.mp4`)]);
  }
  const marks = Object.fromEntries(Object.entries(markers).map(([k, m]) => [k, { t: +m.t.toFixed(3), box: m.box }]));
  timeline.chapters.push({ id: ch.id, chip: ch.chip, title_card: plan.title_card, card: ch.card ?? 0, length: +length.toFixed(3), lines: placed, markers: marks, cuts: [...new Set(cutsAt.map((t) => +t.toFixed(3)))], freezes: freezes.map((f) => ({ at: +f.at.toFixed(3), hold: +f.hold.toFixed(3), label: f.label })), gaps });
}
writeFileSync(join(OUT, 'timeline.json'), JSON.stringify(timeline, null, 1));
console.log(`total ${timeline.chapters.reduce((s, c) => s + c.length, 0).toFixed(1)} s for chapters 1-7`);
