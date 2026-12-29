/**
 * `pnpm run playground` — bundle the engine and serve the playground on localhost.
 *
 * The page is the smoke-test bench: load a sample (or paste a real Outlook/Gmail message into
 * the textarea), edit, and watch the semantic diff against the loaded document. Only what you
 * touched should show up as a difference.
 */
import { build } from 'esbuild';
import { createServer } from 'http';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import * as path from 'path';

const PLAYGROUND = path.resolve(__dirname);
const HARNESS = path.resolve(__dirname, '..', '.harness');
const PORT = Number(process.env['PORT'] ?? 4310);

async function main(): Promise<void> {
    mkdirSync(HARNESS, { recursive: true });
    await build({
        entryPoints: [path.resolve(__dirname, '..', 'harness-entry.ts')],
        bundle: true,
        format: 'iife',
        target: 'es2022',
        outfile: path.resolve(HARNESS, 'engine.bundle.js'),
        sourcemap: 'inline',
        logLevel: 'info',
    });
    const routes: Readonly<Record<string, { File: string; ContentType: string }>> = {
        '/': { File: path.resolve(PLAYGROUND, 'index.html'), ContentType: 'text/html; charset=utf-8' },
        '/index.html': { File: path.resolve(PLAYGROUND, 'index.html'), ContentType: 'text/html; charset=utf-8' },
        '/engine.bundle.js': { File: path.resolve(HARNESS, 'engine.bundle.js'), ContentType: 'text/javascript' },
    };
    const server = createServer((request, response) => {
        const url = (request.url ?? '/').split('?')[0];
        const entry = Object.prototype.hasOwnProperty.call(routes, url) ? routes[url] : null;
        if (!entry || !existsSync(entry.File)) {
            response.writeHead(404);
            response.end('not found');
            return;
        }
        response.writeHead(200, { 'content-type': entry.ContentType });
        response.end(readFileSync(entry.File));
    });
    server.listen(PORT, () => {
        console.log(`\n  mj-html-editor playground → http://localhost:${PORT}\n`);
    });
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
