// Voice every narration line (video/raw/narration.json from video/fill_script.mjs) with Kokoro via
// `hyperframes tts`, one WAV per line, and measure it: video/raw/vo/lines.json feeds the edit.
// A line whose spoken text is unchanged keeps its WAV. Runs the CLI from video/raw/vo so it never
// reads the project's .env, and passes the text in a file so no shell quoting touches it.
// Usage: node video/voice_lines.mjs
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const VO = join(ROOT, 'video/raw/vo');
const VOICE = 'af_heart';
const SPEED = '0.9';
mkdirSync(VO, { recursive: true });
const narration = JSON.parse(readFileSync(join(ROOT, 'video/raw/narration.json'), 'utf-8'));
const old = existsSync(join(VO, 'lines.json')) ? JSON.parse(readFileSync(join(VO, 'lines.json'), 'utf-8')) : {};
const win = process.platform === 'win32';
// Kokoro lives in its own venv (see the preflight); HYPERFRAMES_PYTHON points the CLI at it.
const kokoro = join(homedir(), '.hyperframes-kokoro', win ? 'Scripts/python.exe' : 'bin/python');
const env = { ...process.env, HYPERFRAMES_PYTHON: process.env.HYPERFRAMES_PYTHON ?? kokoro };

const out = {};
let made = 0;
for (const chapter of narration) {
  const id = chapter.id.toLowerCase();
  out[id] = chapter.lines.map((line, i) => {
    const name = `${id}-${String(i).padStart(2, '0')}.wav`;
    const wav = join(VO, name);
    const prev = old[id]?.[i];
    if (!(prev && prev.spoken === line.spoken && existsSync(wav))) {
      writeFileSync(join(VO, 'line.txt'), line.spoken);
      // Every argument is a fixed token (no spaces), so running through the Windows shell is safe.
      execFileSync(win ? 'npx.cmd' : 'npx', ['--no-install', 'hyperframes', 'tts', '--text-file=line.txt', '--voice', VOICE, '--speed', SPEED, '--output', name], { cwd: VO, env, stdio: 'ignore', shell: win });
      made += 1;
    }
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).toString().trim());
    return { wav: `video/raw/vo/${name}`, dur: +dur.toFixed(3), spoken: line.spoken, caption: line.caption };
  });
}
rmSync(join(VO, 'line.txt'), { force: true });
writeFileSync(join(VO, 'lines.json'), JSON.stringify(out, null, 1));
const all = Object.values(out).flat();
console.log(`${made} line(s) voiced; ${all.length} lines, ${all.reduce((s, l) => s + l.dur, 0).toFixed(1)} s of narration`);
