// WCAG 2.x contrast ratios for the key token pairs in src/styles/tokens.css (light and dark).
// Usage: node scripts/contrast.mjs   — exits 1 if any pair is below its threshold.
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const [light, dark] = [css.split('@media (prefers-color-scheme: dark)')[0], css.split('@media (prefers-color-scheme: dark)')[1]];
const read = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
const lum = (hex) => {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const PAIRS = [
  ['body text', 'ink', 'bg', 4.5],
  ['body text on card', 'ink', 'surface', 4.5],
  ['secondary text', 'ink-2', 'bg', 4.5],
  ['secondary text on card', 'ink-2', 'surface', 4.5],
  ['primary button', 'primary-ink', 'primary', 4.5],
  ['danger button', 'danger-ink', 'danger', 4.5],
  ['danger text on card', 'danger-text', 'surface', 4.5],
  ['blocked chip', 'danger-text', 'danger-soft', 4.5],
  ['primary text on primary-soft', 'primary', 'primary-soft', 4.5],
  ['warning text', 'warn-ink', 'warn-bg', 4.5],
  ['archived chip', 'archive', 'archive-soft', 4.5],
  ['known-zero chip', 'good', 'good-soft', 4.5],
  ['chart bar outline vs card', 'bar-stroke', 'surface', 3],
  ['focus ring vs page', 'focus', 'bg', 3],
  ['input border vs card', 'line-strong', 'surface', 3],
];
let failed = false;
const themes = [
  ['light', read(light)],
  ['dark', { ...read(light), ...read(dark) }],
];
for (const [theme, tokens] of themes) {
  for (const [name, fg, bg, min] of PAIRS) {
    const value = ratio(tokens[fg], tokens[bg]);
    const ok = value >= min;
    failed ||= !ok;
    console.log(
      `${theme.padEnd(5)} | ${name.padEnd(30)} | ${tokens[fg]} on ${tokens[bg]} | ${value.toFixed(2)}:1 | needs ${min}:1 | ${ok ? 'pass' : 'FAIL'}`,
    );
  }
}
console.log(`call button (fixed colours) | #8f1d17 on #ffffff | ${ratio('#8f1d17', '#ffffff').toFixed(2)}:1 | needs 4.5:1`);
process.exit(failed ? 1 : 0);
