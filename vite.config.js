import { defineConfig } from 'vite';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { onRequestGet as ytVideos } from './functions/yt/videos.js';

const PY = '.venv/bin/python';

// Starts the YouTube Music helper alongside `npm run dev` once `npm run yt:install` has been run.
const ytHelper = {
  name: 'ytmusic-helper',
  configureServer(server) {
    // MV search runs the same Pages Function the deployed site uses (no Python needed)
    server.middlewares.use('/yt/videos', async (req, res) => {
      const r = await ytVideos({ request: new Request('http://x/yt/videos' + req.url) });
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text());
    });
    if (!existsSync(PY)) return;
    const child = spawn(PY, ['tools/ytmusic_server.py'], { stdio: 'inherit' });
    server.httpServer?.on('close', () => child.kill());
    process.on('exit', () => child.kill());
  },
};

export default defineConfig({
  plugins: [ytHelper],
  server: { proxy: { '/yt': 'http://127.0.0.1:5791' } },
});
