// Bundle-size gate: gzip size of the initial route's JavaScript (entry + static imports) must be
// at most the registry's 200 KiB budget. Lazy chunks and fonts are reported separately.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));
const BUDGET_KIB = 200;
const gz = (file) => gzipSync(readFileSync(join(dist, file))).length;

const initial = new Set();
const visit = (key) => {
  const entry = manifest[key];
  if (!entry || initial.has(entry.file)) return;
  initial.add(entry.file);
  for (const next of entry.imports ?? []) visit(next);
};
visit('index.html');

const lazy = new Set();
for (const entry of Object.values(manifest)) {
  for (const key of entry.dynamicImports ?? []) {
    const file = manifest[key]?.file;
    if (file && !initial.has(file)) lazy.add(file);
  }
}
const fonts = Object.values(manifest)
  .flatMap((e) => e.assets ?? [])
  .filter((f) => /\.woff2?$/.test(f));

const initialBytes = [...initial].filter((f) => f.endsWith('.js')).reduce((sum, f) => sum + gz(f), 0);
const lazyBytes = [...lazy].reduce((sum, f) => sum + gz(f), 0);
const fontBytes = [...new Set(fonts)].reduce((sum, f) => sum + readFileSync(join(dist, f)).length, 0);
const kib = (b) => (b / 1024).toFixed(1);
console.log(`initial route JS (gzip): ${kib(initialBytes)} KiB (budget ${BUDGET_KIB} KiB)`);
console.log(`lazy chunks JS (gzip): ${kib(lazyBytes)} KiB across ${lazy.size} chunk(s)`);
console.log(`fonts (raw woff/woff2): ${kib(fontBytes)} KiB across ${new Set(fonts).size} file(s)`);
if (initialBytes > BUDGET_KIB * 1024) {
  console.error('bundle budget exceeded');
  process.exit(1);
}
