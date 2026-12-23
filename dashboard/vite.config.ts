import { cpSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { excalidrawWidgetLinkIcon } from './excalidraw-widget-link-icon';
import { rewrittenOrigin } from './devProxyOrigin';
import { phoneAssets } from './vite.phoneAssets';

// The CLI package version this bundle ships with. The app compares it against
// /api/health's `version` to detect a stale (upgraded-under) server process.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));

// Excalidraw's fonts, self-hosted so the whiteboard draws text offline in the desktop app
// instead of fetching them from esm.sh. `components/whiteboard/LazyWhiteboardCanvas.tsx` points
// `window.EXCALIDRAW_ASSET_PATH` at `excalidraw-assets/`; dev serves the package's own copy.
function excalidrawFonts(): Plugin {
  const src = fileURLToPath(new URL('./node_modules/@excalidraw/excalidraw/dist/prod/fonts', import.meta.url));
  let outDir = 'dist';
  return {
    name: 'dc-excalidraw-fonts',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    writeBundle() { cpSync(src, join(outDir, 'excalidraw-assets', 'fonts'), { recursive: true }); },
  };
}

// What pdf.js fetches while it draws (PdfPages.tsx, PDFJS_ASSETS): the decoders of scanned pictures,
// the CJK character maps and the standard fonts. Without them such a PDF opens blank or garbled.
function pdfjsAssets(): Plugin {
  const src = fileURLToPath(new URL('./node_modules/pdfjs-dist', import.meta.url));
  let outDir = 'dist';
  return {
    name: 'dc-pdfjs-assets',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    writeBundle() { for (const d of ['cmaps', 'standard_fonts', 'wasm']) cpSync(join(src, d), join(outDir, 'pdfjs-assets', d), { recursive: true }); },
  };
}

// DC_API_TARGET: a verify run points the dev server at its own scratch server (scripts/verify/lib/app.mjs).
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const VERIFY_FS_ALLOW = () => [REPO_ROOT, realpathSync(join(REPO_ROOT, 'node_modules')), realpathSync(join(REPO_ROOT, 'dashboard', 'node_modules'))];

const API_TARGET = process.env.DC_API_TARGET || 'http://localhost:4173';

export default defineConfig({
  plugins: [react(), excalidrawFonts(), pdfjsAssets(), excalidrawWidgetLinkIcon(), phoneAssets()],
  define: {
    __DC_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // A live link's board viewer is its own entry (tunel-paylasim C7): the share listener serves
    // only the files the manifest lists for `share.html`, never the dashboard's own bundle.
    manifest: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        share: fileURLToPath(new URL('./share.html', import.meta.url)),
      },
    },
  },
  server: {
    // A verify run from a worktree: its node_modules are symlinks out of the project, so allow
    // exactly those. `strict` stays on, so Vite's deny list (.env, .pem) still holds.
    ...(process.env.DC_API_TARGET ? { fs: { allow: VERIFY_FS_ALLOW() } } : {}),
    proxy: {
      // The server is port-strict about Origin on loopback (a page on another port is another
      // origin), and this proxy sends `Host: localhost:4173` with the page's `Origin:
      // localhost:5173`. Rewrite the dev page's OWN Origin to the target's, nothing else (a foreign
      // Origin passes through and is refused), HTTP only (no `ws: true`). Safe only while Vite's
      // default host check runs first (no `allowedHosts: true`, no non-loopback `host`): it is what
      // keeps a rebinding page's own matching Origin from being rewritten.
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const next = rewrittenOrigin(req.headers.origin, req.headers.host, API_TARGET);
            if (next) proxyReq.setHeader('origin', next);
          });
        },
      },
    },
  },
});
