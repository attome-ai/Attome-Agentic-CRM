// AK1-T1: the first administrator's path to an API key, as a new customer
// walks it, for the time-to-CRM run (`.github/workflows/time-to-crm.yml`):
//
// 1. sign in with the one-time password `attome init --admin` printed;
// 2. administrators must have a second factor, so the sign-in answers
//    `enrollment_required`: enrol an authenticator (`mfa/pending-enroll`)
//    and confirm it with its current code (`mfa/pending-confirm`), which
//    gives the session;
// 3. making a key needs a fresh step-up: answer it with the authenticator's
//    next code (a code is accepted once);
// 4. make the key;
// 5. with `ATTOME_MODEL_ID`, point the platform's placeholder "Example Model"
//    at that model and approve it, as an administrator does before the
//    first AI action (a model that is not approved is refused, D-435).
// 6. with `ATTOME_STORAGE_STATE`, write the signed-in session to that file as
//    a Playwright storage state, for the browser run (`live.config.ts`). The
//    file holds a live session: keep it out of the checkout and artifacts.
//
//   ATTOME_URL=... ATTOME_ADMIN_EMAIL=... ATTOME_ADMIN_PASSWORD=... node first-admin-key.mjs
//
// It prints `ApiKey <public key>:<secret>` and nothing else to standard
// output; every step's outcome goes to standard error, without secrets.

import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const base = process.env.ATTOME_URL ?? 'http://127.0.0.1:7865';
const email = process.env.ATTOME_ADMIN_EMAIL ?? '';
const password = process.env.ATTOME_ADMIN_PASSWORD ?? '';
if (!email || !password) {
  console.error('set ATTOME_ADMIN_EMAIL and ATTOME_ADMIN_PASSWORD');
  process.exit(2);
}

const cookies = new Map();
/** The same cookies with their attributes, as a browser keeps them. */
const browserCookies = new Map();

/** One JSON call with the session's cookies; fails loudly on a non-2xx. */
async function call(method, path, body, extra = {}) {
  const headers = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: base, ...extra };
  if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const [pair, ...attributes] = line.split(';').map(part => part.trim());
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    cookies.set(name, value);
    const attribute = key => attributes.find(a => a.toLowerCase().split('=')[0] === key);
    const sameSite = (attribute('samesite')?.split('=')[1] ?? 'lax').toLowerCase();
    browserCookies.set(name, {
      name,
      value,
      domain: new URL(base).hostname,
      path: attribute('path')?.split('=')[1] || '/',
      expires: -1,
      httpOnly: !!attribute('httponly'),
      secure: !!attribute('secure'),
      sameSite: { strict: 'Strict', none: 'None' }[sameSite] ?? 'Lax',
    });
  }
  const text = await res.text();
  console.error(`${method} ${path} -> ${res.status}`);
  if (!res.ok) {
    console.error(text.slice(0, 500));
    process.exit(1);
  }
  return text ? JSON.parse(text) : {};
}

function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of text.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(c);
    if (v >= 0) bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** The RFC 6238 code (SHA-1, 6 digits, 30 s) for time step `step`. */
function totp(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32(secret)).update(counter).digest();
  const at = mac[mac.length - 1] & 0x0f;
  const value = (mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, '0');
}

const step = () => Math.floor(Date.now() / 30_000);

const login = await call('POST', '/api/v1/auth/login', { email, password });
let used = -1;
if (login.mfa === 'enrollment_required') {
  const enrol = await call('POST', '/api/v1/auth/mfa/pending-enroll', { pending_token: login.pending_token });
  const secret = enrol.secret_base32;
  used = step();
  await call('POST', '/api/v1/auth/mfa/pending-confirm', { pending_token: login.pending_token, code: totp(secret, used) });
  // The step-up needs a code not yet used: wait for the next time step.
  while (step() <= used) await new Promise(r => setTimeout(r, 1000));
  const challenge = await call('POST', '/api/v1/auth/step-up/api_key_create');
  await call('POST', '/api/v1/auth/step-up/api_key_create/verify', {
    challenge_id: challenge.challenge_id,
    factor: 'totp',
    credential: totp(secret, step()),
  });
} else if (login.mfa) {
  console.error(`the sign-in asks for ${login.mfa}, which this script does not answer`);
  process.exit(1);
} else {
  const challenge = await call('POST', '/api/v1/auth/step-up/api_key_create');
  await call('POST', '/api/v1/auth/step-up/api_key_create/verify', {
    challenge_id: challenge.challenge_id,
    factor: 'password',
    credential: password,
  });
}
const key = await call('POST', '/api/v1/auth/api-keys', { name: 'time-to-crm' });
const modelId = process.env.ATTOME_MODEL_ID ?? '';
if (modelId) {
  const list = await call('GET', `/api/v1/ai_model?filter[name][eq]=${encodeURIComponent('Example Model')}`);
  const model = (list.items ?? [])[0];
  if (!model) {
    console.error('no Example Model to point at the configured model');
    process.exit(1);
  }
  await call('PATCH', `/api/v1/ai_model/${model.id}`, { provider_model_id: modelId, approval_status: 'approved' },
    { 'if-match': `"${model.row_version}"` });
}
const storageState = process.env.ATTOME_STORAGE_STATE ?? '';
if (storageState) {
  const live = [...browserCookies.values()].filter(c => c.value);
  writeFileSync(storageState, JSON.stringify({ cookies: live, origins: [] }), { mode: 0o600 });
}
process.stdout.write(`ApiKey ${key.public_key}:${key.secret}\n`);
