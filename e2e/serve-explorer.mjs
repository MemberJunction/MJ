/**
 * Serves a finished MJExplorer build for the browser tests, falling back to index.html for app routes.
 *
 * CI uses this instead of `ng serve`, which holds several GB of memory for as long as it runs.
 *
 * Usage: node e2e/serve-explorer.mjs [port]   (default 4201)
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../packages/MJExplorer/dist/MJExplorer/browser', import.meta.url));
const INDEX = join(DIST, 'index.html');
const PORT = Number(process.argv[2] ?? 4201);
const TYPES = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** The file to send for a URL path, `INDEX` for an app route, or null for a missing asset. */
function resolveFile(pathname) {
  const file = join(DIST, normalize(pathname));
  if (file.startsWith(DIST + sep) && existsSync(file) && statSync(file).isFile()) return file;
  return extname(pathname) in TYPES ? null : INDEX;
}

if (!existsSync(INDEX)) {
  console.error(`No Explorer build at ${DIST}. Run \`ng build\` in packages/MJExplorer first.`);
  process.exit(1);
}

createServer((req, res) => {
  let file = null;
  try {
    file = resolveFile(decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname));
  } catch {
    // A malformed URL is answered as not found.
  }
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Serving ${DIST} on http://localhost:${PORT}`));
