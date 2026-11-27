import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// Dev-only convenience: the UI calls the public `/api/info`, so no token or
// cookie is involved. Point this at an instance that fell back to another port
// with `FFBEACON_DEV_URL=http://127.0.0.1:<port> bun run dev:web`.
const configured = process.env.FFBEACON_DEV_URL?.trim() || 'http://127.0.0.1:7701';
const devServerUrl = (
  /^https?:\/\//i.test(configured) ? configured : `http://${configured}`
).replace(/\/+$/, '');
const devServerPort = Number(new URL(devServerUrl).port || 80);

/**
 * In dev Vite serves the HTML, so the server never hands out its session cookie
 * and every authenticated `/api` call (the SSE stream included) would 401.
 * `GET /__dev/session` hands the running instance's token to the browser as the
 * same cookie the production UI gets, so both REST and the event stream work.
 * `FFBEACON_DEV_TOKEN` covers instances whose data dir is not the default.
 */
let cachedServer: { file: string; mtimeMs: number; port: number; token: string } | null = null;

function readDevToken(port: number): string | null {
  const explicit = process.env.FFBEACON_DEV_TOKEN?.trim();
  if (explicit) {
    return explicit;
  }
  const roots = [
    process.env.FFBEACON_DATA_DIR?.trim(),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'FFBeacon') : undefined,
  ].filter((root): root is string => Boolean(root));

  for (const root of roots) {
    const file = join(root, 'server.json');
    try {
      const { mtimeMs } = statSync(file);
      if (cachedServer?.file !== file || cachedServer.mtimeMs !== mtimeMs) {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
          port?: number;
          token?: string;
        };
        if (typeof parsed.port !== 'number' || typeof parsed.token !== 'string') {
          continue;
        }
        cachedServer = { file, mtimeMs, port: parsed.port, token: parsed.token };
      }
      if (cachedServer.port === port) {
        return cachedServer.token;
      }
    } catch {
      // Missing or mid-write server.json: retry on the next request.
    }
  }
  return null;
}

/** Dev-only: mirrors `GET /`'s `Set-Cookie` for the origin Vite is served on. */
function devSessionPlugin(): Plugin {
  return {
    name: 'ffbeacon-dev-session',
    configureServer(server) {
      server.middlewares.use('/__dev/session', (_req, res) => {
        const token = readDevToken(devServerPort);
        res.setHeader('Cache-Control', 'no-store');
        if (!token) {
          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json');
          res.end('{"ok":false}');
          return;
        }
        res.statusCode = 204;
        res.setHeader(
          'Set-Cookie',
          `ffbeacon_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`,
        );
        res.end();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devSessionPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: devServerUrl,
        changeOrigin: true,
        // The server rejects foreign Origins; the dev proxy stands in as the
        // same origin so `/api/info` keeps working while iterating on the UI.
        headers: { Origin: devServerUrl },
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
