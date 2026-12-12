# Lyric Motion Studio

A browser-based lyric video editor with audio-reactive visuals, lyric timing tools, and video export. The project includes a local Node.js server and a Playwright + FFmpeg CLI renderer.

## Features

- Import audio and add or load timed lyrics (`.lrc`, `.srt`, `.vtt`, or `.txt`).
- Customize lyric typography, animation, timing, and animated backgrounds.
- Export video in the browser or render an MP4 locally through the CLI server.
- Export a project JSON file for repeatable command-line rendering.

## Requirements

- Node.js 20 or later
- FFmpeg available on your `PATH`
- An internet connection for the app's CDN-hosted libraries and fonts

The CLI renderer also needs Playwright's Chromium browser. On Linux, install any additional browser system dependencies required by your distribution.

## Install

```bash
npm install
npx playwright install chromium
```

Install FFmpeg with your operating system's package manager. On Ubuntu:

```bash
sudo apt-get install ffmpeg
```

## Run the studio

```bash
npm start
```

Open [http://127.0.0.1:3456](http://127.0.0.1:3456). The local server binds to loopback and is intended for use on your own machine.

## Render a project from the CLI

1. Start the studio and import an audio track.
2. Set up the lyrics and visuals, then select **Export CLI Project**.
3. Use the downloaded project JSON to render:

```bash
npm run render -- --project ./song.cli-project.json --audio ./song.mp3 --out ./renders/song.mp4
```

The `--audio` argument is optional. Include it to mux the original audio into the MP4; without it, the renderer exports video only. The output directory is created if needed.

Available options:

| Option | Default | Description |
| --- | --- | --- |
| `--audio <file>` | — | Audio file to include in the MP4 |
| `--width <pixels>` | `1280` | Output width |
| `--height <pixels>` | `720` | Output height |
| `--fps <number>` | Project FPS | Output frame rate |
| `--crf <0-51>` | `20` | H.264 quality setting; lower values produce higher quality |
| `--preset <name>` | `veryfast` | FFmpeg x264 encoding preset |

For example, render at 1920 × 1080:

```bash
npm run render -- --project ./song.cli-project.json --audio ./song.mp3 --out ./renders/song.mp4 --width 1920 --height 1080
```

## Notes

- Browser-based export uses WebCodecs when supported and falls back to MediaRecorder where possible.
- The CLI renderer uses Playwright and FFmpeg installed on the local machine; it does not upload project or audio files to a remote rendering service.
- The project source is licensed under the [MIT License](./LICENSE). Third-party libraries and assets retain their own licenses.
