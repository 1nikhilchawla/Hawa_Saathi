// Render the master at delivery quality and make the deliverables:
//   video/out/hawa-saathi-demo.mp4  1920×1080, 30 fps, H.264 + AAC, +faststart, −14 LUFS / ≤ −1 dBTP
//   video/out/poster.jpg            frame 0 (the /brag poster baked into the intro)
//   video/out/final-report.json     measured format, duration, faststart and loudness
// Usage: node video/finalize.mjs [--skip-render]
import { closeSync, existsSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const OUT = join(ROOT, 'video/out');
const RENDER = join(OUT, 'master-render.mp4');
const FINAL = join(OUT, 'hawa-saathi-demo.mp4');
const win = process.platform === 'win32';
mkdirSync(OUT, { recursive: true });

if (!process.argv.includes('--skip-render') || !existsSync(RENDER)) {
  // Run from video/master so the CLI never reads the project's .env; every argument is a fixed token.
  execFileSync(win ? 'npx.cmd' : 'npx', ['--no-install', 'hyperframes', 'render', '.', '--quality', 'delivery', '--video-frame-format', 'png', '--no-best-effort', '--output', RENDER], { cwd: join(ROOT, 'video/master'), stdio: 'inherit', shell: win });
}

// Two-pass EBU R128 loudness normalisation to −14 LUFS integrated; the true-peak target sits
// under the −1 dBTP ceiling to leave headroom for the AAC encode.
const TARGET = { I: -14, TP: -1.5, LRA: 11 };
const pass1 = spawnSync('ffmpeg', ['-hide_banner', '-i', RENDER, '-af', `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf-8' });
const m = JSON.parse(pass1.stderr.slice(pass1.stderr.lastIndexOf('{'), pass1.stderr.lastIndexOf('}') + 1));
const filter = `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`;
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', RENDER, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', filter, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', FINAL]);
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', FINAL, '-frames:v', '1', '-q:v', '2', join(OUT, 'poster.jpg')]);

// Measure what was delivered.
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,codec_type,width,height,r_frame_rate,pix_fmt,sample_rate', '-of', 'json', FINAL]).toString());
const ebu = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', FINAL, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf-8' }).stderr;
const summary = ebu.slice(ebu.lastIndexOf('Summary:'));
const num = (re) => Number(summary.match(re)?.[1]);
// +faststart: the moov atom comes before mdat at the head of the file.
const head = Buffer.alloc(1 << 20);
const fd = openSync(FINAL, 'r');
readSync(fd, head, 0, head.length, 0);
closeSync(fd);
const moov = head.indexOf('moov');
const mdat = head.indexOf('mdat');
const report = {
  file: 'video/out/hawa-saathi-demo.mp4',
  duration_s: +Number(probe.format.duration).toFixed(2),
  streams: probe.streams,
  faststart: moov !== -1 && (mdat === -1 || moov < mdat),
  loudness: { integrated_lufs: num(/I:\s+(-?[\d.]+) LUFS/), true_peak_dbtp: num(/Peak:\s+(-?[\d.]+) dBFS/), lra_lu: num(/LRA:\s+(-?[\d.]+) LU/) },
};
writeFileSync(join(OUT, 'final-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
