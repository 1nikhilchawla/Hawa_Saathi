// Build the Hyperframes master (video/master/index.html) from the edit: the /brag intro, the seven
// edited chapters framed on the app's own background, chips, chapter cards, test labels, zooms, AI
// trace panels (rendered from the real files in video/raw/trace), burned-in captions, voice and the
// outro. Also writes video/out/captions.srt. Media are copied to video/master/assets (git-ignored).
// Usage: node video/build_master.mjs
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const RAW = join(ROOT, 'video/raw');
const MASTER = join(ROOT, 'video/master');
const ASSETS = join(MASTER, 'assets');
const OUT = join(ROOT, 'video/out');
const json = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf-8'));
const facts = json('video/facts.json');
const inputs = json('video/inputs.json');
const ov = json('video/overlays.json');
const edit = json('video/raw/edit/timeline.json');
const voice = json('video/raw/vo/lines.json');

const r3 = (n) => +n.toFixed(3);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const probe = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim());
const get = (obj, path) => path.split('.').reduce((n, k) => (n == null ? undefined : n[k]), obj);
const place = (id) => String(id).split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const modelName = (v) => String(v).replace(/^claude-([a-z]+)-(\d+)-(\d+)$/, (_, n, a, b) => `Claude ${n[0].toUpperCase()}${n.slice(1)} ${a}.${b}`);
/** Fill {path|filter} from inputs (labels) or facts (everything else). */
function fill(text, source) {
  return text.replace(/\{([\w.]+)(?:\|(\w+))?\}/g, (_, path, filter) => {
    const v = get(source, path);
    if (v === undefined) throw new Error(`no value for {${path}}`);
    if (filter === 'dims') return `${v.join(' × ')} m`;
    if (filter === 'place') return place(v);
    return String(v);
  });
}

// ---------------------------------------------------------------- assets
rmSync(ASSETS, { recursive: true, force: true });
for (const d of ['video', 'vo', 'fonts', 'music']) mkdirSync(join(ASSETS, d), { recursive: true });
mkdirSync(OUT, { recursive: true });
copyFileSync(join(ROOT, 'brag-output/brag.mp4'), join(ASSETS, 'video/intro.mp4'));
for (const c of edit.chapters) copyFileSync(join(RAW, 'edit', `${c.id}.mp4`), join(ASSETS, 'video', `${c.id}.mp4`));
for (const lines of Object.values(voice)) for (const l of lines) copyFileSync(join(ROOT, l.wav), join(ASSETS, 'vo', l.wav.split('/').pop()));
copyFileSync(join(ROOT, 'brag-output/composition/assets/fonts/plus-jakarta-sans.woff2'), join(ASSETS, 'fonts/plus-jakarta-sans.woff2'));
copyFileSync(join(ROOT, 'web/node_modules/@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-600-normal.woff2'), join(ASSETS, 'fonts/noto-sans-devanagari-600.woff2'));
const MUSIC = 'happy-beats-business-moves-vol-12-by-ende-dot-app.mp3';
copyFileSync(join(ROOT, 'brag-output/composition/assets/music', MUSIC), join(ASSETS, 'music', MUSIC));
copyFileSync(join(ROOT, 'brag-output/composition/hyperframes.json'), join(MASTER, 'hyperframes.json'));
writeFileSync(join(MASTER, 'meta.json'), JSON.stringify({ id: 'hawa-saathi-demo', name: 'hawa-saathi-demo' }, null, 2));

// ---------------------------------------------------------------- time
const INTRO = r3(probe(join(ASSETS, 'video/intro.mp4')));
let clock = INTRO;
const chapters = edit.chapters.map((c, i) => {
  const abs = r3(clock);
  clock += c.length;
  return { ...c, n: i + 1, abs };
});
const OUTRO_AT = r3(clock);
const TOTAL = r3(OUTRO_AT + ov.outro_seconds);
const marks = {};
for (const c of chapters) for (const [k, m] of Object.entries(c.markers)) if (k.includes(':')) marks[k] = { t: r3(c.abs + m.t), box: m.box, ch: c };
const mark = (k) => {
  if (!marks[k]) throw new Error(`no marker ${k}`);
  return marks[k];
};

// ---------------------------------------------------------------- geometry
const F = { x: 153, y: 22, w: 1613, h: 907 }; // the app, framed (84 %)
const S0 = F.w / 1920;
const TR = { x: 40, y: 150, w: 1190 }; // the app beside a trace panel (62 %)
const TK = TR.w / F.w;
const toFrame = (b) => ({ x: b.x * S0, y: b.y * S0, w: b.w * S0, h: b.h * S0 });
function zoomTo(box, want) {
  const b = toFrame(box);
  const z = Math.max(1, Math.min(want, F.w / (b.w * 1.08), F.h / (b.h * 1.15)));
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const x = Math.min(0, Math.max(F.w - F.w * z, F.w / 2 - cx * z));
  const y = Math.min(0, Math.max(F.h - F.h * z, F.h / 2 - cy * z));
  return { scale: r3(z), x: r3(x), y: r3(y) };
}

// ---------------------------------------------------------------- pieces
const html = [];
const tw = []; // GSAP statements
let z = 10;
const nextChapterMark = (k) => {
  const m = mark(k);
  const later = Object.values(marks).filter((o) => o.ch === m.ch && o.t > m.t + 0.05).map((o) => o.t);
  return later.length ? Math.min(...later) : m.ch.abs + m.ch.length;
};

// Intro (the /brag render, with its own music and voice).
html.push(`<video id="intro" class="clip" data-start="0" data-duration="${INTRO}" data-track-index="0" src="assets/video/intro.mp4" playsinline data-has-audio="true" data-layout-allow-occlusion style="position:absolute;left:0;top:0;width:1920px;height:1080px;z-index:60"></video>`);

// The app frame: chapter videos inside an untimed zoom layer.
const vids = chapters.map((c) => `<video id="v-${c.id}" class="clip" data-start="${c.abs}" data-duration="${r3(c.length)}" data-track-index="1" src="assets/video/${c.id}.mp4" muted playsinline style="position:absolute;left:0;top:0;width:${F.w}px;height:${F.h}px"></video>`);
html.push(`<div id="app-frame" style="position:absolute;left:${F.x}px;top:${F.y}px;width:${F.w}px;height:${F.h}px;z-index:2"><div id="app-zoom" style="position:absolute;left:0;top:0;width:${F.w}px;height:${F.h}px">${vids.join('')}</div></div>`);
tw.push(`tl.set('#app-zoom', { scale: 1, x: 0, y: 0, transformOrigin: '0 0' }, 0);`);
tw.push(`tl.set('#app-frame', { scale: 1, x: 0, y: 0, transformOrigin: '0 0' }, 0);`);

// Chips: chapter (per chapter) and the honest recording label (whole demo).
const demoFrom = chapters[0].abs;
// The recording chip covers the live footage only: while a full-frame diagram card shows, the
// chip says so instead (an animation is never labelled as a live recording).
const diagrams = chapters.filter((c) => c.card).map((c) => [c.abs, r3(c.abs + c.card)]);
let liveFrom = demoFrom;
const liveSpans = [];
for (const [a, b] of diagrams) {
  liveSpans.push([liveFrom, a]);
  liveFrom = b;
}
liveSpans.push([liveFrom, OUTRO_AT]);
liveSpans.forEach(([a, b], i) => {
  html.push(`<div id="chip-live-${i}" class="clip band-chip" data-start="${a}" data-duration="${r3(b - a)}" data-track-index="3" style="z-index:${z++};bottom:26px"><span class="dot"></span>Live recording · ${esc(facts.host ?? 'localhost')}</div>`);
});
diagrams.forEach(([a, b], i) => {
  html.push(`<div id="chip-diagram-${i}" class="clip band-chip" data-start="${a}" data-duration="${r3(b - a)}" data-track-index="3" style="z-index:${z++};bottom:26px">Diagram · not a recording</div>`);
});
for (const c of chapters) {
  html.push(`<div id="chip-${c.id}" class="clip band-chip strong" data-start="${c.abs}" data-duration="${r3(c.length)}" data-track-index="4" style="z-index:${z++};bottom:82px">${esc(c.chip)}</div>`);
}

// Chapter cards (overlay on the live video), Ch 4's is its pipeline card.
const L = (id, i) => {
  const c = chapters.find((x) => x.id === id);
  const l = c.lines[i];
  return { start: r3(c.abs + l.start), end: r3(c.abs + l.start + l.dur), caption: l.caption };
};
for (const c of chapters) {
  const [num, title] = c.chip.split(' · ');
  if (c.card) {
    const l0 = L(c.id, 0);
    const steps = [
      ['Your words', 'typed or chosen in the app', 'Your words'],
      ['Redacted', 'names, numbers and health words removed', 'redacted'],
      [modelName(facts.model), 'answers in strict JSON', modelName(facts.model)],
      ['Validators', 'schema and rule checks', 'validators'],
      ['Calculators', 'own every number on screen', 'calculators'],
    ];
    // Steps reveal in order across the card (the narration runs on past it), each with its arrow.
    const nodes = steps.map(([h, sub], i) => {
      const at = r3(c.abs + 0.6 + (i * (c.card - 2.5)) / (steps.length - 1));
      tw.push(`tl.fromTo('#pipe-${i}', { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power3.out' }, ${at});`);
      if (i > 0) tw.push(`tl.fromTo('#pipe-a${i}', { opacity: 0 }, { opacity: 1, duration: 0.3, ease: 'power2.out' }, ${r3(at - 0.15)});`);
      return `${i > 0 ? `<div id="pipe-a${i}" class="pipe-arrow">→</div>` : ''}<div id="pipe-${i}" class="pipe-node"><div class="pipe-h">${esc(h)}</div><div class="pipe-s">${esc(sub)}</div></div>`;
    });
    html.push(`<div id="card-${c.id}" class="clip overlay" data-start="${c.abs}" data-duration="${r3(c.card)}" data-track-index="5" style="z-index:${z++}"><div class="pipe-card" id="pipe-in"><div class="card-num">${esc(num)}</div><div class="card-title">${esc(title)}</div><div class="pipe-row">${nodes.join('')}</div><div class="pipe-foot">Numbers come from deterministic calculators, never the model.</div></div></div>`);
    tw.push(`tl.fromTo('#pipe-in', { opacity: 0 }, { opacity: 1, duration: 0.35, ease: 'power2.out' }, ${c.abs});`);
    tw.push(`tl.fromTo('#pipe-in', { opacity: 1 }, { opacity: 0, duration: 0.35, ease: 'power2.in' }, ${r3(c.abs + c.card - 0.35)});`);
  } else {
    const d = 1.6;
    html.push(`<div id="card-${c.id}" class="clip overlay" data-start="${c.abs}" data-duration="${d}" data-track-index="5" style="z-index:${z++}"><div class="ch-card" id="chc-${c.id}"><div class="card-num">${esc(num)}</div><div class="card-title">${esc(title)}</div></div></div>`);
    tw.push(`tl.fromTo('#chc-${c.id}', { opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1, duration: 0.3, ease: 'power3.out' }, ${c.abs});`);
    tw.push(`tl.fromTo('#chc-${c.id}', { opacity: 1 }, { opacity: 0, duration: 0.3, ease: 'power2.in' }, ${r3(c.abs + d - 0.3)});`);
  }
}

// AI trace windows (computed first: labels and zooms keep clear of them). Back-to-back panels
// share one "app aside" span so the app does not bounce between them.
const traceWins = ov.traces.map((tr) => {
  const a = L(tr.chapter, tr.lines[0]);
  const b = L(tr.chapter, tr.lines[1]);
  const from = r3(a.start - 0.25);
  return { tr, from, to: r3(Math.max(b.end + 0.5, from + 3.5)) };
});
// A panel ends before the next typed test input starts, so the app is full size again for it.
const labelStarts = ov.labels.map((lb) => mark(lb.at).t + (lb.after ?? 0));
for (const w of traceWins) {
  const nextInput = labelStarts.filter((t) => t > w.from + 1).sort((x, y) => x - y)[0];
  if (nextInput !== undefined) w.to = r3(Math.min(w.to, nextInput - 0.1));
}
traceWins.forEach((w, i) => {
  const next = traceWins[i + 1];
  if (next && next.from < w.to + 0.8) {
    w.to = r3(next.from + 0.3);
    w.joinNext = true;
    next.joinPrev = true;
  }
});
const inTrace = (a, b) => traceWins.some((w) => a < w.to && b > w.from);

// Zoom callouts on results (never while the page underneath moves on to the next step).
const zoomLog = [];
for (const zm of ov.zooms) {
  const m = mark(zm.at);
  const from = r3(m.t + zm.after);
  const limit = zm.through_next ? m.ch.abs + m.ch.length : nextChapterMark(zm.at);
  const to = r3(Math.min(from + zm.for, limit - 0.05));
  // 0.5 s in, at least 1.2 s held, 0.5 s out.
  if (to - from < 2.2 || inTrace(from, to)) {
    zoomLog.push(`skip ${zm.at}: ${(to - from).toFixed(2)} s`);
    continue;
  }
  const box = zm.region ?? mark(zm.box).box;
  if (!box) throw new Error(`no box for ${zm.box}`);
  const t = zoomTo(box, zm.scale);
  if (t.scale < 1.15) {
    zoomLog.push(`skip ${zm.at}: box too large (x${t.scale})`);
    continue;
  }
  tw.push(`tl.fromTo('#app-zoom', { scale: 1, x: 0, y: 0 }, { scale: ${t.scale}, x: ${t.x}, y: ${t.y}, duration: 0.5, ease: 'power2.inOut' }, ${from});`);
  tw.push(`tl.fromTo('#app-zoom', { scale: ${t.scale}, x: ${t.x}, y: ${t.y} }, { scale: 1, x: 0, y: 0, duration: 0.5, ease: 'power2.inOut' }, ${r3(to - 0.5)});`);
  zoomLog.push(`${zm.at} ${from}-${to} x${t.scale}`);
}

// Test labels next to the field being typed into.
const labelLog = [];
ov.labels.forEach((lb, i) => {
  const m = mark(lb.at);
  const from = r3(m.t + (lb.after ?? 0));
  let to = lb.until ? mark(lb.until).t - 0.3 : from + lb.for;
  for (const w of traceWins) if (w.from > from) to = Math.min(to, w.from - 0.1);
  to = r3(Math.max(to, from + 1.5));
  if (inTrace(from, to)) throw new Error(`label ${lb.at} overlaps a trace panel`);
  const text = fill(lb.text, inputs);
  // One fixed place, over the app's header bar: marker boxes are taken before the field scrolls
  // into view, so they cannot place a label reliably.
  const W = Math.min(1200, Math.max(420, 44 + text.length * 18));
  const left = Math.round(F.x + (F.w - W) / 2);
  const top = F.y + 12;
  html.push(`<div id="lab-${i}" class="clip overlay" data-start="${from}" data-duration="${r3(to - from)}" data-track-index="6" style="z-index:${z++}"><div class="test-label" id="labin-${i}" style="left:${left}px;top:${top}px;max-width:${W}px"><div class="tl-kind">${esc(lb.kind)}</div><div class="tl-text">${esc(text)}</div></div></div>`);
  tw.push(`tl.fromTo('#labin-${i}', { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power2.out' }, ${from});`);
  labelLog.push(`${lb.at} ${from}-${to}`);
});

// AI trace panels: the app steps aside to 62 % while the real prompt and reply show.
const list = (a) => (Array.isArray(a) ? (a.length ? a.join(', ') : 'none') : String(a));
function traceRows(t) {
  const u = t.request.user;
  const r = t.response;
  if (t.task === 'profile') {
    return { inRows: [['description', u.description]], outRows: [['fixed', list(r.fixed)], ['can move', list(r.flexible)], ['reason', r.reason]] };
  }
  if (t.task === 'ask') {
    return { inRows: [['topics', list(u.question_topics)], ['reviewed passages', list(u.passages.map((p) => p.id))]], outRows: [['clauses', list(r.clauses)], ['passages', list(r.passages)], ['disposition', r.disposition]] };
  }
  if (t.task === 'explain') {
    return { inRows: [['focus', u.focus_requested], ['phrases offered', list(u.available_phrases)], ['language', u.language]], outRows: [['phrases', list(r.phrases)], ['message', r.message]] };
  }
  throw new Error(`no panel layout for ${t.task}`);
}
const rowHtml = (rows) => rows.map(([k, v]) => `<div class="tr-row"><span class="tr-k">${esc(k)}</span><span class="tr-v">${esc(v).replace(/\{(\w+)\}/g, '<mark>{$1}</mark>')}</span></div>`).join('');
const traceLog = [];
traceWins.forEach(({ tr, from, to, joinPrev, joinNext }, i) => {
  const t = JSON.parse(readFileSync(join(RAW, 'trace', `${tr.file}.json`), 'utf-8'));
  if (t.validated?.mode !== 'model') throw new Error(`${tr.file}: not a validated model reply`);
  const { inRows, outRows } = traceRows(t);
  html.push(`<div id="trace-${i}" class="clip overlay" data-start="${from}" data-duration="${r3(to - from)}" data-track-index="7" style="z-index:${z++}"><div class="trace" id="trin-${i}"><div class="tr-head"><span class="tr-badge">AI call</span>${esc(tr.title)}<div class="tr-model">${esc(modelName(facts.model))} · recorded trace</div></div><div class="tr-sec">Prompt in · redacted</div>${rowHtml(inRows)}<div class="tr-sec">Reply out · validated</div>${rowHtml(outRows)}<div class="tr-ok">✓ Passed the app's checks before it was shown</div></div></div>`);
  if (!joinPrev) tw.push(`tl.fromTo('#app-frame', { scale: 1, x: 0, y: 0 }, { scale: ${r3(TK)}, x: ${TR.x - F.x}, y: ${TR.y - F.y}, duration: 0.5, ease: 'power2.inOut' }, ${from});`);
  tw.push(`tl.fromTo('#trin-${i}', { opacity: 0, x: 40 }, { opacity: 1, x: 0, duration: 0.45, ease: 'power3.out' }, ${r3(from + 0.15)});`);
  if (!joinNext) tw.push(`tl.fromTo('#app-frame', { scale: ${r3(TK)}, x: ${TR.x - F.x}, y: ${TR.y - F.y} }, { scale: 1, x: 0, y: 0, duration: 0.5, ease: 'power2.inOut' }, ${r3(to - 0.5)});`);
  tw.push(`tl.fromTo('#trin-${i}', { opacity: 1 }, { opacity: 0, duration: 0.3, ease: 'power2.in' }, ${r3(to - 0.4)});`);
  traceLog.push(`${tr.file} ${from}-${to}`);
});

// Captions: each narration line split into groups of at most two lines, each held 1.2 s or more.
function groups(text) {
  const out = [];
  let cur = [];
  for (const w of text.split(/\s+/)) {
    const next = [...cur, w].join(' ');
    if (cur.length && next.length > 84) {
      out.push(cur.join(' '));
      cur = [w];
    } else {
      cur.push(w);
      if (/[,.;:?!]$/.test(w) && next.length >= 40) {
        out.push(cur.join(' '));
        cur = [];
      }
    }
  }
  if (cur.length) out.push(cur.join(' '));
  return out;
}
const caps = [];
const sayLine = (text, start, end) => {
  const g = groups(text);
  const total = g.reduce((s, x) => s + x.length, 0);
  // Merge a group that would show for under 1.2 s into its neighbour.
  for (;;) {
    const short = g.findIndex((x) => ((end - start) * x.length) / total < 1.2);
    if (short === -1 || g.length === 1) break;
    const j = short === g.length - 1 ? short - 1 : short;
    g.splice(j, 2, `${g[j]} ${g[j + 1]}`);
  }
  let t0 = start;
  const sum = g.reduce((s, y) => s + y.length, 0);
  for (const x of g) {
    const d = ((end - start) * x.length) / sum;
    caps.push({ text: x, start: t0, end: t0 + d });
    t0 += d;
  }
};
for (const ic of ov.intro_captions) sayLine(fill(ic.text, facts), ic.from, ic.to);
const audio = [];
for (const c of chapters) {
  c.lines.forEach((l, i) => {
    sayLine(l.caption, c.abs + l.start, c.abs + l.start + l.dur);
    audio.push(`<audio id="vo-${c.id}-${i}" class="clip" data-start="${r3(c.abs + l.start)}" data-duration="${r3(l.dur)}" data-track-index="11" data-volume="1" src="assets/vo/${l.wav.split('/').pop()}"></audio>`);
  });
}
const outroLine = voice.ch8[0];
const OUTRO_VO = r3(OUTRO_AT + 0.5);
sayLine(outroLine.caption, OUTRO_VO, OUTRO_VO + outroLine.dur);
audio.push(`<audio id="vo-outro" class="clip" data-start="${OUTRO_VO}" data-duration="${r3(outroLine.dur)}" data-track-index="11" data-volume="1" src="assets/vo/${outroLine.wav.split('/').pop()}"></audio>`);
// Hold each caption a little into the following silence, never over the next one; minimum 1.2 s.
caps.sort((a, b) => a.start - b.start);
caps.forEach((c, i) => {
  const next = caps[i + 1]?.start ?? TOTAL;
  c.end = Math.min(next - 0.05, Math.max(c.end + 0.3, c.start + 1.2));
});
const short = caps.filter((c) => c.end - c.start < 1.2 - 1e-6);
if (short.length) throw new Error(`captions under 1.2 s: ${short.map((c) => c.text).join(' | ')}`);
caps.forEach((c, i) => {
  // The outro line is on screen in large type; its caption stays in the SRT only.
  if (c.start >= OUTRO_AT) return;
  html.push(`<div id="cap-${i}" class="clip caption" data-start="${r3(c.start)}" data-duration="${r3(c.end - c.start)}" data-track-index="8" style="z-index:${z + 200}"><span>${esc(c.text)}</span></div>`);
});
const srtTime = (t) => {
  const ms = Math.round(t * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
writeFileSync(join(OUT, 'captions.srt'), caps.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n'));

// Outro.
const credits = [
  `AI: ${modelName(facts.model)} — numbers come from deterministic calculators, never the model`,
  'Data: CPCB/DPCC via EnviroCatalysts; CAMS via Open-Meteo',
  'Music: ende.app — Happy Beats / Business Moves (CC BY 4.0) · SFX: Kenney · Video built with /brag + Hyperframes',
  'Code and tests: link in the description',
];
html.push(`<div id="outro" class="clip" data-start="${OUTRO_AT}" data-duration="${r3(ov.outro_seconds)}" data-track-index="9" style="position:absolute;inset:0;z-index:${z + 100};background:var(--bg)"><div class="outro-in" id="outro-in"><div id="o-name" class="o-name">Hawa Saathi</div><div id="o-line" class="o-line">${esc(outroLine.caption.replace(/^Hawa Saathi.s*/, ''))}</div><div id="o-cred" class="o-cred">${credits.map((c) => `<div>${esc(c)}</div>`).join('')}</div></div></div>`);
tw.push(`tl.fromTo('#o-name', { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.6, ease: 'expo.out' }, ${r3(OUTRO_AT + 0.15)});`);
tw.push(`tl.fromTo('#o-line', { opacity: 0 }, { opacity: 1, duration: 0.5, ease: 'power2.out' }, ${r3(OUTRO_AT + 0.6)});`);
tw.push(`tl.fromTo('#o-cred', { opacity: 0 }, { opacity: 1, duration: 0.5, ease: 'power2.out' }, ${r3(OUTRO_AT + 0.5)});`);
audio.push(`<audio id="music-outro" class="clip" data-start="${r3(OUTRO_AT - 0.3)}" data-duration="${r3(ov.outro_seconds + 0.3)}" data-track-index="10" data-volume="0.16" data-fade-in="0.6" data-fade-out="1.4" data-media-start="20" src="assets/music/${MUSIC}"></audio>`);

// GSAP applies a fromTo's from-values when it is authored; only the earliest tween per target may
// do that, or a seek before it shows the last-authored state (lint: repeated fromTo baseline).
const seen = new Set();
const ordered = tw.map((line, i) => ({ line, i, at: Number(line.match(/, ([\d.]+)\);$/)?.[1] ?? 0), sel: line.match(/tl\.(?:fromTo|set)\('([^']+)'/)?.[1] }));
for (const o of [...ordered].sort((a, b) => a.at - b.at || a.i - b.i)) {
  if (!o.line.startsWith('tl.fromTo')) {
    seen.add(o.sel);
    continue;
  }
  if (seen.has(o.sel)) tw[o.i] = o.line.replace(/ \}, ([\d.]+)\);$/, ', immediateRender: false }, $1);');
  seen.add(o.sel);
}

// ---------------------------------------------------------------- page
const page = `<!doctype html>
<!-- Hawa Saathi demo master. GENERATED by video/build_master.mjs from video/raw/edit/timeline.json,
     video/overlays.json, video/facts.json, video/inputs.json and video/raw/trace: edit those, not this. -->
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      @font-face { font-family: 'Plus Jakarta Sans'; src: url('assets/fonts/plus-jakarta-sans.woff2') format('woff2'); font-weight: 200 800; }
      @font-face { font-family: 'Noto Sans Devanagari'; src: url('assets/fonts/noto-sans-devanagari-600.woff2') format('woff2'); font-weight: 600; }
      :root { --bg: #f7f5f0; --surface: #ffffff; --surface-2: #f0ede6; --line: #ddd8ce; --ink: #1c2321; --ink-2: #4b5552;
        --primary: #0f5e57; --primary-soft: #e3f0ee; --accent-ink: #8a4b0c; --danger: #b3261e;
        --font: 'Plus Jakarta Sans', 'Noto Sans Devanagari', sans-serif; --mono: 'JetBrains Mono', 'Noto Sans Devanagari', monospace; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1920px; height: 1080px; overflow: hidden; background: var(--bg); }
      #root { width: 100%; height: 100%; position: relative; font-family: var(--font); color: var(--ink); background: var(--bg); }
      #app-frame { border-radius: 18px; overflow: hidden; background: var(--surface); box-shadow: 0 0 0 2px var(--line), 0 18px 48px rgb(28 35 33 / 0.14); }
      .overlay { position: absolute; inset: 0; pointer-events: none; }
      .band-chip { position: absolute; left: 40px; display: flex; align-items: center; gap: 12px; padding: 8px 20px; border-radius: 999px;
        background: var(--surface); border: 2px solid var(--line); color: var(--ink-2); font-size: 28px; font-weight: 600; white-space: nowrap; }
      .band-chip.strong { background: var(--primary); border-color: var(--primary); color: #ffffff; }
      .band-chip .dot { width: 14px; height: 14px; border-radius: 50%; background: var(--danger); }
      .caption { position: absolute; left: 540px; right: 40px; bottom: 22px; height: 108px; display: flex; align-items: center; justify-content: center;
        text-align: center; font-size: 38px; line-height: 1.3; font-weight: 600; color: var(--ink); }
      .ch-card { position: absolute; left: ${F.x}px; top: ${F.y}px; width: ${F.w}px; height: ${F.h}px; border-radius: 18px; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 12px; background: rgb(247 245 240 / 0.9); }
      .card-num { font-size: 36px; font-weight: 700; color: var(--primary); letter-spacing: 0.04em; }
      .card-title { font-size: 84px; font-weight: 700; letter-spacing: -0.02em; color: var(--ink); }
      .pipe-card { position: absolute; left: ${F.x}px; top: ${F.y}px; width: ${F.w}px; height: ${F.h}px; border-radius: 18px; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 20px; background: var(--bg); }
      .pipe-row { display: flex; align-items: stretch; gap: 14px; margin-top: 36px; }
      .pipe-node { width: 252px; padding: 24px 18px; border-radius: 16px; background: var(--surface); border: 2px solid var(--line); text-align: center; }
      .pipe-h { font-size: 32px; font-weight: 700; color: var(--primary); }
      .pipe-s { margin-top: 10px; font-size: 28px; line-height: 1.25; color: var(--ink-2); }
      .pipe-arrow { align-self: center; font-size: 40px; color: var(--ink-2); }
      .pipe-foot { margin-top: 30px; font-size: 34px; font-weight: 600; color: var(--ink); }
      .test-label { position: absolute; padding: 12px 20px 14px; border-radius: 14px; background: var(--ink); color: #ffffff;
        box-shadow: 0 10px 30px rgb(28 35 33 / 0.25); }
      .tl-kind { font-size: 28px; font-weight: 600; color: #bfe3dd; }
      .tl-text { font-size: 34px; font-weight: 700; line-height: 1.25; }
      .trace { position: absolute; left: 1262px; top: 40px; width: 620px; height: 880px; padding: 26px 26px; border-radius: 18px; background: var(--surface);
        border: 2px solid var(--line); box-shadow: 0 18px 48px rgb(28 35 33 / 0.14); display: flex; flex-direction: column; gap: 10px; overflow: hidden; }
      .tr-head { font-size: 32px; font-weight: 700; line-height: 1.2; }
      .tr-badge { display: inline-block; margin-right: 12px; padding: 2px 12px; border-radius: 999px; background: var(--primary-soft); color: var(--primary); font-size: 28px; }
      .tr-model { margin-top: 6px; font-size: 28px; font-weight: 500; color: var(--ink-2); }
      .tr-sec { margin-top: 8px; font-size: 28px; font-weight: 700; color: var(--primary); }
      .tr-row { font-family: var(--mono); font-size: 28px; line-height: 1.3; }
      .tr-k { color: var(--ink-2); }
      .tr-k::after { content: ': '; }
      .tr-v { color: var(--ink); word-break: break-word; }
      .tr-v mark { background: #fbe7c6; color: var(--accent-ink); border-radius: 4px; }
      .tr-ok { margin-top: auto; font-size: 28px; font-weight: 600; color: var(--primary); }
      .outro-in { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px; text-align: center; }
      .o-name { font-size: 132px; font-weight: 700; letter-spacing: -0.03em; color: var(--primary); }
      .o-line { font-size: 48px; font-weight: 600; }
      .o-cred { margin-top: 40px; display: flex; flex-direction: column; gap: 10px; font-size: 28px; color: var(--ink-2); }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${TOTAL}" data-width="1920" data-height="1080">
      ${html.join('\n      ')}
      ${audio.join('\n      ')}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${tw.join('\n      ')}
      window.__timelines['main'] = tl;
    </script>
  </body>
</html>
`;
writeFileSync(join(MASTER, 'index.html'), page);
// YouTube copy, chapters from the same clock as the render.
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const yt = [
  'Hawa Saathi — GenAI smog assistant for Delhi families (live demo)',
  '',
  "Hawa Saathi plans a Delhi family's day around winter smog. It compares when an errand can happen using recorded station readings, keeps the air you breathe and the pollution you release on separate receipts, says when evidence is missing, and puts emergency help first.",
  '',
  'The intro is a motion-graphics recreation; every chapter after it is a live recording of the app running on localhost, with inputs typed on screen.',
  '',
  'Chapters',
  '0:00 Intro (motion graphics)',
  ...chapters.map((c) => `${mmss(c.abs)} ${c.chip.replace(' · ', ' ')}`),
  `${mmss(OUTRO_AT)} Outro`,
  '',
  `AI: ${modelName(facts.model)} — numbers come from deterministic calculators, never the model`,
  'Data: CPCB/DPCC via EnviroCatalysts; CAMS via Open-Meteo',
  'Music: ende.app — Happy Beats / Business Moves (CC BY 4.0) · SFX: Kenney · Video built with /brag + Hyperframes',
  ...(ov.repo_url ? ['', `Code, tests and docs: ${ov.repo_url}`] : []),
  '',
];
writeFileSync(join(OUT, 'youtube.txt'), yt.join('\n'));
console.log(`master: ${TOTAL} s (intro ${INTRO}, chapters ${r3(OUTRO_AT - INTRO)}, outro ${ov.outro_seconds}); ${caps.length} captions`);
console.log(`zooms: ${zoomLog.join('; ')}`);
console.log(`labels: ${labelLog.join('; ')}`);
console.log(`traces: ${traceLog.join('; ')}`);
