import { defineConfig } from 'vite';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const PY = '.venv/bin/python';

// Starts the YouTube Music helper alongside `npm run dev` once `npm run yt:install` has been run.
const ytHelper = {
  name: 'ytmusic-helper',
  configureServer(server) {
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
