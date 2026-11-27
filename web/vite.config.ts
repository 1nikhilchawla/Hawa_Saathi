/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { defineConfig, type Plugin, type Rollup } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Emit `sw.js` from the real build output: precache only the public shell (entry chunk, its
 * static imports, CSS, bundled fonts, licence) and cache `/v1/replay` network-first. No other
 * API response, and never a POST body, is cached.
 */
function serviceWorker(): Plugin {
  return {
    name: 'hawa-service-worker',
    apply: 'build',
    generateBundle(_options, bundle: Rollup.OutputBundle) {
      const chunks = Object.values(bundle).filter((f): f is Rollup.OutputChunk => f.type === 'chunk');
      const entry = chunks.find((c) => c.isEntry);
      if (entry === undefined) throw new Error('no entry chunk');
      const shell = new Set<string>(['/', '/index.html', '/OFL.txt', '/v1/replay']);
      const visit = (chunk: Rollup.OutputChunk) => {
        shell.add(`/${chunk.fileName}`);
        for (const css of chunk.viteMetadata?.importedCss ?? []) shell.add(`/${css}`);
        for (const name of chunk.imports) {
          const next = bundle[name];
          if (next?.type === 'chunk') visit(next);
        }
      };
      visit(entry);
      // The Hindi dictionary loads on demand; precache it after load so Hindi works offline too.
      for (const chunk of chunks) if (chunk.facadeModuleId && /[\\/]src[\\/]hi\.ts$/.test(chunk.facadeModuleId)) visit(chunk);
      for (const file of Object.values(bundle)) {
        if (file.type === 'asset' && /\.(woff2?|css)$/.test(file.fileName)) shell.add(`/${file.fileName}`);
      }
      const list = [...shell].sort();
      const version = createHash('sha256').update(list.join('\n')).digest('hex').slice(0, 12);
      const source = `const CACHE = 'hawa-shell-${version}';
const SHELL = ${JSON.stringify(list)};
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/v1/replay') {
    event.respondWith(fetch(request).then((response) => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(request, copy)); }
      return response;
    }).catch(() => caches.match(request).then((hit) => hit || Response.error())));
    return;
  }
  if (url.pathname.startsWith('/v1/') || url.pathname === '/healthz') return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/index.html').then((hit) => hit || Response.error())));
    return;
  }
  if (SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
  }
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  build: { manifest: true, sourcemap: false },
  server: {
    host: '127.0.0.1',
    port: 5173,
    fs: { allow: ['..'] },
    proxy: { '/v1': 'http://127.0.0.1:8000', '/healthz': 'http://127.0.0.1:8000' },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
