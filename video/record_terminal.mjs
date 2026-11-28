// Ch 7: record two real test commands running in a clean, large-type terminal page.
// A tiny local server (127.0.0.1:8765) runs ONLY the two allow-listed commands below and streams
// their real output; the page is typed into and captured exactly like the app chapters.
// Usage: node video/record_terminal.mjs   (writes video/raw/ch7.mp4 and ch7.events.json)
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const require = createRequire(join(ROOT, 'web/package.json'));
const { chromium } = require('@playwright/test');
const RAW = join(ROOT, 'video/raw');
const COMMANDS = {
  'uv run pytest tests/test_hazards.py': ['uv', ['run', 'pytest', 'tests/test_hazards.py']],
  'grep -E "passed in|Tests  |check_repo:" video/raw/make-check.log': ['grep', ['-E', 'passed in|Tests  |check_repo:', 'video/raw/make-check.log']],
};
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>tests</title><style>
html,body{margin:0;height:100%;background:#1c2321;color:#edf0ee;font:26px/1.45 Consolas,"Cascadia Mono",monospace}
#term{padding:48px 64px 0;white-space:pre-wrap;word-break:break-all}
.prompt{color:#6cc2b7}.cmd{color:#ffffff}.ok{color:#7fd6a0}
input{background:transparent;border:0;outline:0;color:#ffffff;font:inherit;width:80%;caret-color:#6cc2b7}
</style></head><body><div id="term"></div><div style="padding:0 64px"><span class="prompt">$ </span><input id="in" autocomplete="off" spellcheck="false"></div>
<script>
const term=document.getElementById('term'),input=document.getElementById('in');
input.focus();
input.addEventListener('keydown',async(e)=>{if(e.key!=='Enter')return;const cmd=input.value;input.value='';
const line=document.createElement('div');line.innerHTML='<span class="prompt">$ </span><span class="cmd"></span>';line.lastChild.textContent=cmd;term.appendChild(line);
const r=await fetch('/run',{method:'POST',body:cmd});const reader=r.body.getReader();const dec=new TextDecoder();
for(;;){const {done,value}=await reader.read();if(done)break;const span=document.createElement('span');const text=dec.decode(value);
if(/passed|0 problem/.test(text))span.className='ok';span.textContent=text;term.appendChild(span);window.scrollTo(0,document.body.scrollHeight);}
const mark=document.createElement('span');mark.className='done';term.appendChild(mark);});
</script></body></html>`;

const server = createServer((req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }
  let body = '';
  req.on('data', (c) => {
    body += c;
  });
  req.on('end', () => {
    const spec = COMMANDS[body];
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    if (!spec) {
      res.end(`not allowed: ${body}\n`);
      return;
    }
    const child = spawn(spec[0], spec[1], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8', NO_COLOR: '1' } });
    child.stdout.on('data', (d) => res.write(d));
    child.stderr.on('data', (d) => res.write(d));
    child.on('close', () => res.end());
  });
});
await new Promise((ok) => server.listen(8765, '127.0.0.1', ok));

const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--disable-extensions', '--window-size=1320,860'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
const page = await context.newPage();
await page.goto('http://127.0.0.1:8765/');
const cdp = await context.newCDPSession(page);
const dir = join(RAW, 'frames', 'ch7');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const frames = [];
const events = [];
const t0 = Date.now() / 1000;
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = join(dir, `f${String(frames.length).padStart(6, '0')}.jpg`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, ts: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
const hold = (ms) => page.waitForTimeout(ms);
await hold(900);
let n = 0;
for (const command of Object.keys(COMMANDS)) {
  events.push({ label: `type_${n}`, t: Date.now() / 1000 - t0 });
  await page.locator('#in').pressSequentially(command, { delay: 45 });
  await hold(1200);
  await page.keyboard.press('Enter');
  await page.waitForFunction((k) => document.querySelectorAll('.done').length > k, n, { timeout: 120000 });
  events.push({ label: `result_${n}`, t: Date.now() / 1000 - t0 });
  await hold(2500);
  n += 1;
}
await hold(1500);
await cdp.send('Page.stopScreencast');
const end = Date.now() / 1000;
const lines = [];
frames.forEach((f, i) => {
  const next = i + 1 < frames.length ? frames[i + 1].ts : end;
  lines.push(`file '${f.file.replaceAll('\\', '/')}'`, `duration ${Math.max(0.001, next - f.ts).toFixed(4)}`);
});
lines.push(`file '${frames.at(-1).file.replaceAll('\\', '/')}'`);
writeFileSync(join(RAW, 'frames', 'ch7.txt'), lines.join('\n'));
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(RAW, 'frames', 'ch7.txt'), '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-crf', '16', '-preset', 'slow', '-movflags', '+faststart', join(RAW, 'ch7.mp4')]);
const offset = frames[0].ts - t0;
writeFileSync(join(RAW, 'ch7.events.json'), JSON.stringify(events.map((e) => ({ ...e, t: +(e.t - offset).toFixed(3) })), null, 1));
console.log(`ch7: ${frames.length} frames`);
await browser.close();
server.close();
