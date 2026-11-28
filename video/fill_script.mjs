// Fill video/script.md from video/facts.json. Writes video/raw/narration.json:
// [{ id, chip, title, spoken, caption, words }] — `spoken` for the voice, `caption` as on screen.
// Usage: node video/fill_script.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const facts = JSON.parse(readFileSync(join(ROOT, 'video/facts.json'), 'utf-8'));
const script = readFileSync(join(ROOT, 'video/script.md'), 'utf-8');

const UNITS = [
  ['µg·h/m³', 'microgram-hours per cubic metre'],
  ['µg/m³', 'micrograms per cubic metre'],
  ['m³/h', 'cubic metres an hour'],
  ['m³', 'cubic metres'],
];
const modelName = (v) =>
  String(v).replace(/^claude-([a-z]+)-(\d+)-(\d+)$/, (_, name, a, b) => `Claude ${name[0].toUpperCase()}${name.slice(1)} ${a}.${b}`);
/** "14:30" -> "2:30", "12:00" -> "12": the 12-hour form a voice reads naturally. */
const clock = (t) => {
  const [h, m] = t.split(':').map(Number);
  const hour = h > 12 ? h - 12 : h;
  return m === 0 ? `${hour}` : `${hour}:${String(m).padStart(2, '0')}`;
};
const meridiem = (t) => (Number(t.split(':')[0]) >= 12 ? 'pm' : 'am');
const filters = {
  spoken(value) {
    let out = modelName(value);
    out = out.replace(/(\d{2}:\d{2})–(\d{2}:\d{2})/g, (_, a, b) => `${clock(a)} to ${clock(b)} ${meridiem(b)}`);
    out = out.replace(/(\d+)\.0\b/g, '$1');
    for (const [unit, words] of UNITS) out = out.replaceAll(unit, words);
    return out;
  },
  plain: (value) => String(value).replace(/(\d{2}:\d{2})–(\d{2}:\d{2})/g, (_, a, b) => `${clock(a)} to ${clock(b)}`),
  start: (value) => {
    const first = String(value).split('–')[0];
    return `${clock(first)} ${meridiem(first)}`;
  },
  ci_clause: (value) => (value === 'green' ? ', green in CI' : ''),
};
const captionFilters = {
  spoken: modelName,
  plain: (value) => String(value),
  start: (value) => String(value).split('–')[0],
  ci_clause: filters.ci_clause,
};

function resolve(path) {
  const value = path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), facts);
  if (value === undefined) throw new Error(`no fact for {${path}}`);
  return value;
}
const fill = (text, table) =>
  text.replace(/\{([\w.]+)(?:\|(\w+))?\}/g, (_, path, filter) => {
    const value = resolve(path);
    if (!filter) return String(value);
    if (!table[filter]) throw new Error(`unknown filter ${filter}`);
    return table[filter](value);
  });

const chapters = [];
for (const block of script.split(/^## /m).slice(1)) {
  const [heading, ...rest] = block.split('\n');
  const [id, chip, title] = heading.split(' · ');
  const template = rest
    .filter((l) => l.startsWith('> '))
    .map((l) => l.slice(2).trim())
    .join(' ');
  const spoken = fill(template, filters).replaceAll('"', '');
  const caption = fill(template, captionFilters);
  const lines = rest
    .filter((l) => l.startsWith('> '))
    .map((l) => l.slice(2).trim())
    .map((l) => ({ spoken: fill(l, filters).replaceAll('"', ''), caption: fill(l, captionFilters) }));
  chapters.push({ id: id.trim(), chip: chip?.trim(), title: title?.trim(), spoken, caption, lines, words: spoken.split(/\s+/).length });
}
mkdirSync(join(ROOT, 'video/raw'), { recursive: true });
writeFileSync(join(ROOT, 'video/raw/narration.json'), JSON.stringify(chapters, null, 1));
for (const c of chapters) console.log(`${c.id} (${c.words} words): ${c.spoken}`);
console.log('total words', chapters.reduce((n, c) => n + c.words, 0));
