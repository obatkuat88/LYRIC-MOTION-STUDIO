#!/usr/bin/env node
/**
 * Lyric Motion Studio — CLI Offline Renderer (Playwright + FFmpeg)
 *
 * Renders deterministic frames outside the browser tab and streams them
 * directly to FFmpeg without writing thousands of image files to disk.
 *
 * Usage examples:
 *   node render-cli.mjs --project song.cli-project.json --audio song.mp3 --out output.mp4
 *   node render-cli.mjs --project song.cli-project.json --audio song.mp3 --out output.mp4 --width 1920 --height 1080 --fps 60 --crf 20
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    width: 1280,
    height: 720,
    fps: 0, // 0 = use the FPS from the project JSON
    crf: 20,
    preset: 'veryfast',
    html: path.join(__dirname, 'lyric-motion-studio.html'),
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--project' && v) { args.project = v; i++; }
    else if (k === '--audio' && v) { args.audio = v; i++; }
    else if (k === '--out' && v) { args.out = v; i++; }
    else if (k === '--width' && v) { args.width = Number(v); i++; }
    else if (k === '--height' && v) { args.height = Number(v); i++; }
    else if (k === '--fps' && v) { args.fps = Number(v); i++; }
    else if (k === '--crf' && v) { args.crf = Number(v); i++; }
    else if (k === '--preset' && v) { args.preset = v; i++; }
    else if (k === '--html' && v) { args.html = v; i++; }
    else if (k === '--help' || k === '-h') { args.help = true; }
  }
  return args;
}

function startStaticServer(htmlPath) {
  const dir = path.dirname(htmlPath);
  const file = path.basename(htmlPath);
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const target = reqPath === '/' ? path.join(dir, file) : path.join(dir, reqPath);
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      const mime = ext === '.html' ? 'text/html; charset=utf-8'
        : ext === '.js' ? 'application/javascript'
        : ext === '.css' ? 'text/css'
        : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(target).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/?render=1` });
    });
  });
}

function spawnFfmpeg({ width, height, fps, audioPath, outPath, crf, preset }) {
  const ffArgs = [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-r', String(fps),
    '-i', 'pipe:0',
  ];
  if (audioPath) {
    ffArgs.push('-i', audioPath);
  }
  ffArgs.push(
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
  );
  if (audioPath) {
    ffArgs.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
  }
  ffArgs.push(outPath);

  return spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help || !args.project || !args.out) {
    console.log(`
Lyric Motion Studio — CLI Renderer (Playwright + FFmpeg)

Usage:
  node render-cli.mjs --project <file.cli-project.json> --out <output.mp4> [options]

Options:
  --audio <file>     Original audio file (MP3/WAV/AAC) to mux into the video
  --width <px>       Video width (default: 1280)
  --height <px>      Video height (default: 720)
  --fps <number>     Frame rate (default: use the project JSON value)
  --crf <number>     x264 quality, 18-24 recommended (default: 20)
  --preset <name>    x264 preset: ultrafast, fast, medium, slow (default: veryfast)
`);
    process.exit(args.help ? 0 : 1);
  }

  const projectPath = path.resolve(args.project);
  const outPath = path.resolve(args.out);
  const audioPath = args.audio ? path.resolve(args.audio) : null;

  if (!fs.existsSync(projectPath)) {
    console.error(`Error: Project file not found: ${projectPath}`);
    process.exit(1);
  }
  if (audioPath && !fs.existsSync(audioPath)) {
    console.error(`Error: Audio file not found: ${audioPath}`);
    process.exit(1);
  }

  const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  const fps = args.fps || project.fps || 30;
  if (!Number.isFinite(args.width) || !Number.isInteger(args.width) || args.width < 1
      || !Number.isFinite(args.height) || !Number.isInteger(args.height) || args.height < 1) {
    throw new Error('Video width and height must be positive integers.');
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error('Frame rate must be a positive number.');
  }
  if (!Number.isInteger(args.crf) || args.crf < 0 || args.crf > 51) {
    throw new Error('CRF must be an integer between 0 and 51.');
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  console.log('Starting the local server and headless browser...');
  const { server, url } = await startStaticServer(args.html);
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
    });
    const page = await browser.newPage({ viewport: { width: args.width, height: args.height } });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__CLI_RENDER__));

    const info = await page.evaluate(
      ({ proj, w, h, f }) => window.__CLI_RENDER__.loadProject(proj, w, h, f),
      { proj: project, w: args.width, h: args.height, f: fps }
    );

    if (!info.totalFrames) {
      throw new Error('The project has no audio-analysis frames (deterministicData.frames is empty).');
    }

    console.log(`Rendering ${info.totalFrames} frames at ${info.fps} fps (${args.width}x${args.height})...`);
    const ff = spawnFfmpeg({
      width: args.width,
      height: args.height,
      fps: info.fps,
      audioPath,
      outPath,
      crf: args.crf,
      preset: args.preset,
    });
    let ffmpegFailure = null;
    const ffmpegDone = new Promise((resolve) => {
      ff.once('error', (err) => { ffmpegFailure = err; resolve(); });
      ff.once('close', (code) => {
        if (code !== 0) ffmpegFailure = new Error(`FFmpeg exited with code ${code}`);
        resolve();
      });
      ff.stdin.once('error', (err) => { ffmpegFailure ||= err; });
    });

    const startTime = Date.now();
    try {
      for (let f = 0; f < info.totalFrames; f++) {
        if (ffmpegFailure || ff.stdin.destroyed) {
          throw ffmpegFailure || new Error('FFmpeg stopped accepting frames before rendering finished.');
        }
        const dataUrl = await page.evaluate((idx) => window.__CLI_RENDER__.renderFrame(idx), f);
        const base64 = dataUrl.split(',')[1];
        if (!base64) throw new Error(`Failed to encode frame ${f} as JPEG.`);
        const buf = Buffer.from(base64, 'base64');

        if (!ff.stdin.write(buf)) {
          await Promise.race([
            once(ff.stdin, 'drain'),
            ffmpegDone.then(() => {
              throw ffmpegFailure || new Error('FFmpeg stopped before all frames were written.');
            }),
          ]);
        }

        if (f % 15 === 0 || f === info.totalFrames - 1) {
          const elapsed = (Date.now() - startTime) / 1000;
          const speed = (f + 1) / Math.max(0.001, elapsed);
          const eta = Math.ceil((info.totalFrames - f - 1) / speed);
          const pct = (((f + 1) / info.totalFrames) * 100).toFixed(1);
          process.stdout.write(`\rProgress: ${pct}% (${f + 1}/${info.totalFrames}) · ${speed.toFixed(1)} fps · ETA ~${eta}s   `);
        }
      }
      ff.stdin.end();
      await ffmpegDone;
      if (ffmpegFailure) throw ffmpegFailure;
    } catch (err) {
      ff.stdin.destroy();
      await ffmpegDone;
      throw err;
    }

    console.log(`\nDone! Video saved to: ${outPath}`);
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }
}

main().catch((err) => {
  console.error('\nRender failed:', err);
  process.exit(1);
});
