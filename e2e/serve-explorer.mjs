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
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../packages/MJExplorer/dist/MJExplorer/browser', import.meta.url));
const INDEX = join(DIST, 'index.html');
const PORT = Number(process.argv[2] ?? 4201);
const TYPES = {
  '.css': 'text/css',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
  '.mjs': 'text/javascript',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** The content type for a path's extension, or undefined when this server does not know it. */
function contentType(path) {
  const extension = extname(path).toLowerCase();
  return Object.hasOwn(TYPES, extension) ? TYPES[extension] : undefined;
}

/** The file to send for a URL path, `INDEX` for an app route, or null for a missing asset. */
function resolveFile(pathname) {
  const file = join(DIST, normalize(pathname));
  if (file.startsWith(DIST + sep) && existsSync(file) && statSync(file).isFile()) return file;
  return contentType(pathname) ? null : INDEX;
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`"${process.argv[2]}" is not a port number. Usage: node e2e/serve-explorer.mjs [port]`);
  process.exit(1);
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
  res.writeHead(200, { 'Content-Type': contentType(file) ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  // Closes the file when the browser aborts. A read error ends this response, not the server.
  pipeline(createReadStream(file), res, () => {});
}).listen(PORT, () => console.log(`Serving ${DIST} on http://localhost:${PORT}`));
