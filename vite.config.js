import { defineConfig } from 'vite';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as videos from './functions/yt/videos.js';
import * as chorus from './functions/yt/chorus.js';
import * as resolve from './functions/yt/resolve.js';
import * as artist from './functions/yt/artist.js';

const FNS = { videos, chorus, resolve, artist }; // functions/yt/*.js, served the way Cloudflare Pages does

const PY = '.venv/bin/python';

// Starts the YouTube Music helper alongside `npm run dev` once `npm run yt:install` has been run.
const ytHelper = {
  name: 'ytmusic-helper',
  configureServer(server) {
    // /yt/videos, /yt/chorus, … run the same Pages Functions the deployed site uses (no Python needed);
    // anything else under /yt goes on to the Python login helper through the proxy
    server.middlewares.use('/yt', async (req, res, next) => {
      const fn = FNS[req.url.slice(1).split(/[?/]/)[0]];
      if (!fn) return next();
      const r = await fn.onRequestGet({ request: new Request('http://x/yt' + req.url) });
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
