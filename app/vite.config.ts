import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// In development the API runs separately; the proxy keeps the page and the API on one origin
// so the session cookie and the Origin check behave as in production.
const api = process.env.LEAFBOT_API ?? 'http://127.0.0.1:4319';

/**
 * The web app on the website (`vite build --mode bots`): served under www.leafbot.app/bots, where it
 * reaches servers only through the tunnel. Its page comes from `bots/index.html` and is written as
 * the build's `index.html`, so the files sit at the paths the website serves them on.
 */
const botsPage: Plugin = {
  name: 'leafbot-bots-page',
  // After the HTML plugin, which adds the page to the bundle late.
  enforce: 'post',
  generateBundle(_, bundle) {
    const page = bundle['bots/index.html'];
    if (page) page.fileName = 'index.html';
  },
};

/**
 * The files the voice call's speech detector loads at run time, served from the app's own origin
 * under `vad/` (never a CDN, which the page's policy would refuse anyway): the model, the audio
 * worklet that feeds it and the WebAssembly it runs on. They are named as the libraries ask for
 * them, so they are not content-hashed, and they are fetched only when a call starts. Only the
 * files the call needs are taken, not every build of the runtime the package ships.
 */
function vadAssets(mode: string): Plugin {
  const require = createRequire(import.meta.url);
  const vad = dirname(require.resolve('@ricky0123/vad-web'));
  const ort = dirname(require.resolve('onnxruntime-web'));
  const files: Record<string, { path: string; type: string }> = {
    'vad.worklet.bundle.min.js': { path: join(vad, 'vad.worklet.bundle.min.js'), type: 'text/javascript' },
    'silero_vad_v5.onnx': { path: join(vad, 'silero_vad_v5.onnx'), type: 'application/octet-stream' },
    'ort-wasm-simd-threaded.mjs': { path: join(ort, 'ort-wasm-simd-threaded.mjs'), type: 'text/javascript' },
    'ort-wasm-simd-threaded.wasm': {
      path: join(ort, 'ort-wasm-simd-threaded.wasm'),
      type: 'application/wasm',
    },
  };
  let base = '/';
  return {
    name: 'leafbot-vad-assets',
    configResolved(config) {
      base = config.base;
    },
    configureServer(server) {
      const prefix = `${base}vad/`;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]!;
        const file = url.startsWith(prefix) ? files[url.slice(prefix.length)] : undefined;
        if (!file) return next();
        res.setHeader('content-type', file.type);
        res.end(readFileSync(file.path));
      });
    },
    generateBundle() {
      // The website's copy of the app runs under a stricter policy that cannot run them.
      if (mode === 'bots') return;
      for (const [name, file] of Object.entries(files)) {
        this.emitFile({ type: 'asset', fileName: `vad/${name}`, source: readFileSync(file.path) });
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), vadAssets(mode), ...(mode === 'bots' ? [botsPage] : [])],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: api },
      // The libraries a bot's page loads from the server (see server/src/page-kit.ts).
      '/page-kit': { target: api },
      '/socket.io': { target: api, ws: true },
    },
  },
  ...(mode === 'bots'
    ? {
        base: '/bots/',
        build: {
          outDir: 'dist-bots/bots',
          emptyOutDir: true,
          // The website serves only what the page runs; the server's own build keeps the maps.
          sourcemap: false,
          rollupOptions: { input: fileURLToPath(new URL('./bots/index.html', import.meta.url)) },
        },
      }
    : { build: { outDir: 'dist', sourcemap: true } }),
}));
