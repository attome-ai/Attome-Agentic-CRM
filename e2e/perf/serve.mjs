// AA14-T6: serves the production build for the Core Web Vitals check as the
// server's `web.rs` does: the build's quality-11 `<file>.br`
// (web/scripts/precompress.mjs) to a browser that accepts Brotli, gzip
// otherwise, with the app's routes falling back to index.html. Build it
// first: `npm --prefix ../web run build`.
//
// Over HTTP/2 with TLS, as a deployment serves the app: the built-in edge
// (crates/apps/attome/src/tls.rs) and any proxy in front of it offer ALPN
// `h2`. Over HTTP/1.1 Chrome opens at most six connections to the host, so
// the twenty or so chunks a screen asks for at once queued in rounds of the
// emulated 150 ms latency, a cost no deployment has. The certificate is a
// throwaway self-signed one, made with `openssl` at start.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist/attome-website/browser');
const PORT = 4198;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const COMPRESSED = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm']);

const certDir = mkdtempSync(join(tmpdir(), 'attome-perf-tls-'));
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=DNS:localhost',
  '-keyout', join(certDir, 'key.pem'), '-out', join(certDir, 'cert.pem'),
], { stdio: 'ignore' });

createSecureServer({
  key: readFileSync(join(certDir, 'key.pem')),
  cert: readFileSync(join(certDir, 'cert.pem')),
  allowHTTP1: true,
}, (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'https://localhost').pathname));
  let file = join(ROOT, path);
  if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(ROOT, 'index.html');
  }
  const type = extname(file);
  const headers = { 'content-type': TYPES[type] ?? 'application/octet-stream' };
  const accepts = String(request.headers['accept-encoding'] ?? '');
  if (COMPRESSED.has(type) && /(^|,)\s*br\s*(,|;|$)/i.test(accepts) && existsSync(`${file}.br`)) {
    response.writeHead(200, { ...headers, 'content-encoding': 'br', vary: 'accept-encoding' });
    createReadStream(`${file}.br`).pipe(response);
  } else if (COMPRESSED.has(type)) {
    response.writeHead(200, { ...headers, 'content-encoding': 'gzip' });
    createReadStream(file).pipe(createGzip()).pipe(response);
  } else {
    response.writeHead(200, headers);
    createReadStream(file).pipe(response);
  }
}).listen(PORT);
