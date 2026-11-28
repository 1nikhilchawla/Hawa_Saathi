// Fill video/intro/index.template.html from video/facts.json into brag-output/composition/index.html.
// A {{path}} with no fact stops the build, so the intro can only show captured numbers.
// Usage: node video/build_intro.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const facts = JSON.parse(readFileSync(join(ROOT, 'video/facts.json'), 'utf-8'));
const template = readFileSync(join(ROOT, 'video/intro/index.template.html'), 'utf-8');
const html = template.replace(/\{\{([\w.]+)\}\}/g, (_, path) => {
  const value = path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), facts);
  if (value === undefined) throw new Error(`no fact for {{${path}}}`);
  return String(value);
});
writeFileSync(join(ROOT, 'brag-output/composition/index.html'), html);
console.log('wrote brag-output/composition/index.html');
