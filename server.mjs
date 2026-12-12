#!/usr/bin/env node
/**
 * Lyric Motion Studio — Local Studio Server
 * Serves the studio at http://127.0.0.1:3456 and accepts CLI render requests
 * from the browser (Playwright + FFmpeg).
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3456);
const RENDERS_DIR = path.join(__dirname, 'renders');
const TMP_DIR = path.join(__dirname, '.cli-render-tmp');

fs.mkdirSync(RENDERS_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = urlObj.pathname;

  // 1. Trigger CLI Render via SSE stream
  if (req.method === 'POST' && pathname === '/api/render') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });

    const sendEvent = (obj) => {
      if (!res.destroyed && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(obj)}\n\n`);
      }
    };

    try {
      const body = await readJsonBody(req);
      const id = Date.now();
      const projPath = path.join(TMP_DIR, `project-${id}.json`);
      fs.writeFileSync(projPath, JSON.stringify(body.project), 'utf8');

      let audioPath = null;
      if (body.audioBase64) {
        const ext = (body.audioExt || 'mp3').replace(/[^a-zA-Z0-9]/g, '');
        audioPath = path.join(TMP_DIR, `audio-${id}.${ext}`);
        fs.writeFileSync(audioPath, Buffer.from(body.audioBase64, 'base64'));
      }

      const safeOut = (body.outName || `lyric-motion-${id}`).replace(/[^a-zA-Z0-9_-]+/g, '_');
      const outFileName = `${safeOut}.mp4`;
      const outPath = path.join(RENDERS_DIR, outFileName);

      const cliArgs = [
        path.join(__dirname, 'render-cli.mjs'),
        '--project', projPath,
        '--out', outPath,
        '--width', String(body.width || 1280),
        '--height', String(body.height || 720),
        '--fps', String(body.fps || body.project?.fps || 30),
        '--crf', String(body.crf || 20),
        '--preset', String(body.preset || 'fast'),
      ];
      if (audioPath) {
        cliArgs.push('--audio', audioPath);
      }

      sendEvent({ type: 'log', message: 'Starting Playwright + FFmpeg...' });
      const child = spawn('node', cliArgs, { cwd: __dirname });
      let childFinished = false;
      const finishChild = (code, error) => {
        if (childFinished) return;
        childFinished = true;
        for (const file of [projPath, audioPath]) {
          if (!file) continue;
          try {
            fs.rmSync(file, { force: true });
          } catch (cleanupError) {
            console.error(`Failed to remove temporary file ${path.basename(file)}:`, cleanupError);
          }
        }

        if (error) {
          sendEvent({ type: 'error', message: `Failed to start renderer: ${error.message}` });
        } else if (code === 0 && fs.existsSync(outPath)) {
          sendEvent({
            type: 'done',
            fileName: outFileName,
            downloadUrl: `/api/download?file=${encodeURIComponent(outFileName)}`,
            savedPath: outPath,
          });
        } else {
          sendEvent({ type: 'error', message: `Render failed (exit code ${code})` });
        }
        if (!res.writableEnded) res.end();
      };

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        const m = text.match(/Progress:\s*([\d.]+)%\s*\((\d+)\/(\d+)\)\s*·\s*([\d.]+)\s*fps\s*·\s*ETA\s*~(\d+)s/);
        if (m) {
          sendEvent({
            type: 'progress',
            pct: Number(m[1]),
            frame: Number(m[2]),
            total: Number(m[3]),
            fps: Number(m[4]),
            eta: Number(m[5]),
          });
        } else if (text.trim()) {
          sendEvent({ type: 'log', message: text.trim() });
        }
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) sendEvent({ type: 'log', message: text });
      });

      child.once('error', (error) => finishChild(null, error));
      child.once('close', (code) => finishChild(code));
      res.once('close', () => {
        if (!res.writableEnded) child.kill('SIGTERM');
      });
    } catch (err) {
      sendEvent({ type: 'error', message: err?.message || String(err) });
      res.end();
    }
    return;
  }

  // 2. Download rendered MP4
  if (req.method === 'GET' && pathname === '/api/download') {
    const file = path.basename(urlObj.searchParams.get('file') || '');
    const target = path.join(RENDERS_DIR, file);
    if (!file || !fs.existsSync(target)) {
      res.writeHead(404);
      res.end('File not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Disposition': `attachment; filename="${file}"`,
    });
    fs.createReadStream(target).pipe(res);
    return;
  }

  // 3. Serve static files (default: lyric-motion-studio.html)
  const rel = pathname === '/' ? 'lyric-motion-studio.html' : pathname.replace(/^\/+/, '');
  const target = path.join(__dirname, rel);
  if (!target.startsWith(__dirname) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const mime = ext === '.html' ? 'text/html; charset=utf-8'
    : ext === '.js' || ext === '.mjs' ? 'application/javascript'
    : ext === '.css' ? 'text/css'
    : ext === '.json' ? 'application/json'
    : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime });
  fs.createReadStream(target).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\nLyric Motion Studio server is running.`);
  console.log(`Open in your browser: http://127.0.0.1:${PORT}\n`);
});
