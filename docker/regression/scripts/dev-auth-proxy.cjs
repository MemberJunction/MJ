/**
 * Dev login proxy of the regression stack. Runs in the network namespace of the MJAPI
 * container and listens on port 4200.
 *
 * MJAPI accepts `/auth/dev-login` only from loopback. The Explorer container is not loopback
 * for MJAPI, so the browser's login request goes through this proxy:
 *
 *   - `POST /api/auth/dev-login` → MJAPI on 127.0.0.1:4000, with the email from the request
 *     header `X-MJ-Dev-User`. Each test sends that header (its `auth.bindings`). Only emails
 *     that end in DEV_AUTH_EMAIL_SUFFIX (default `@regression.test`) are accepted.
 *   - every other request, and WebSocket upgrades → the Explorer container.
 */

const http = require('http');
const net = require('net');

const EXPLORER = { host: process.env.EXPLORER_HOST || 'mjexplorer', port: 4200 };
const API = { host: '127.0.0.1', port: parseInt(process.env.GRAPHQL_PORT || '4000', 10) };
const EMAIL_SUFFIX = (process.env.DEV_AUTH_EMAIL_SUFFIX || '@regression.test').toLowerCase();
const LISTEN_PORT = 4200;

function forwardDevTokenRequest(req, res) {
    req.resume();
    if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'text/plain', allow: 'POST' });
        res.end('Method Not Allowed');
        return;
    }
    const header = req.headers['x-mj-dev-user'];
    const email = String(Array.isArray(header) ? header[0] : header || '').trim();
    if (!email.toLowerCase().endsWith(EMAIL_SUFFIX)) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        res.end(`dev login needs an X-MJ-Dev-User header with an email that ends in ${EMAIL_SUFFIX}`);
        return;
    }
    const body = JSON.stringify({ email });
    const headers = {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        host: `localhost:${API.port}`,
    };
    const out = http.request({ ...API, path: '/auth/dev-login', method: 'POST', headers }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
    });
    out.on('error', (e) => { res.writeHead(502); res.end(e.message); });
    out.end(body);
}

function proxyToExplorer(req, res) {
    const out = http.request({ ...EXPLORER, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
    });
    out.on('error', (e) => { res.writeHead(502); res.end(e.message); });
    req.pipe(out);
}

const ROUTES = new Map([
    ['/api/auth/dev-login', forwardDevTokenRequest],
]);

const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    const handler = ROUTES.get(pathname) || proxyToExplorer;
    handler(req, res);
});

server.on('upgrade', (req, socket, head) => {
    const up = net.connect(EXPLORER.port, EXPLORER.host, () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
            lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        }
        up.write(lines.join('\r\n') + '\r\n\r\n');
        if (head.length) {
            up.write(head);
        }
        socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
});

server.listen(LISTEN_PORT, () => console.log(`dev login proxy on ${LISTEN_PORT} (emails: *${EMAIL_SUFFIX})`));
