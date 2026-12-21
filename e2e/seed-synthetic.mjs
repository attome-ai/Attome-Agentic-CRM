// AB3-T12: made-up records for the recovery drill, at a production size
// (the owner approved synthetic data, 2026-12-20). Creates the entity
// `drill_record` (title, seq, amount, notes) through the admin API and loads
// ATTOME_SEED_ROWS records (default 1,000,000, the Solo profile's
// records_per_entity) through the bulk API in 500-record jobs, a few at a
// time, then waits for every job. Never point it at a real deployment.
//
//   ATTOME_E2E_URL=http://127.0.0.1:7865 ATTOME_E2E_AUTH="ApiKey <id>:<secret>" \
//     node e2e/seed-synthetic.mjs

const base = process.env.ATTOME_E2E_URL ?? '';
const auth = process.env.ATTOME_E2E_AUTH ?? '';
const rows = Number(process.env.ATTOME_SEED_ROWS ?? 1_000_000);
const CHUNK = 500; // MAX_BULK_RECORDS
const IN_FLIGHT = 6;

if (!base || !auth) {
  console.error('ATTOME_E2E_URL and ATTOME_E2E_AUTH are required');
  process.exit(2);
}

async function call(method, path, body, okConflict = false) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok) return res.status === 204 ? null : res.json();
    if (okConflict && res.status === 409) return null;
    // Rate limited: wait as long as the server says (capped at 15 minutes).
    if (res.status === 429 && attempt < 30) {
      const body = await res.json().catch(() => ({}));
      const secs = Math.min(Number(body.retry_after_sec ?? 5), 900);
      console.log(`rate limited on ${method} ${path}; waiting ${secs} s`);
      await new Promise(r => setTimeout(r, secs * 1000));
      continue;
    }
    // A busy node or a registry not caught up yet: back off.
    if ([503, 404].includes(res.status) && attempt < 30) {
      await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
      continue;
    }
    const text = await res.text();
    // A failure the server marks retryable (a statement cut off on a busy
    // database) wrote nothing: a bulk request is one transaction. Try again
    // a few times (recovery drill 50826950464 stopped at 300,000 records).
    let retryable = false;
    try { retryable = JSON.parse(text).retryable === true; } catch { /* not JSON */ }
    if (res.status >= 500 && retryable && attempt < 5) {
      console.log(`${method} ${path} -> ${res.status}, retryable; trying again`);
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  }
}

const entity = await call('POST', '/api/v1/admin/entities', { logicalname: 'drill_record', name: 'Drill record' }, true);
let entityId = entity?.id;
if (!entityId) {
  const list = await call('GET', '/api/v1/admin/entities?page_size=200');
  entityId = (list.items ?? list).find(e => e.logicalname === 'drill_record').id;
}
for (const field of [
  { logicalname: 'title', name: 'Title', field_type: 'text', is_filterable: true, is_sortable: true },
  { logicalname: 'seq', name: 'Seq', field_type: 'number', is_filterable: true, is_sortable: true },
  { logicalname: 'amount', name: 'Amount', field_type: 'number' },
  { logicalname: 'notes', name: 'Notes', field_type: 'text' },
]) {
  await call('POST', `/api/v1/admin/entities/${entityId}/fields`, field, true);
}
await new Promise(r => setTimeout(r, 1000));

const started = Date.now();
let next = 1;
const jobs = [];
async function waitJob(id) {
  for (;;) {
    const s = await call('GET', `/api/v1/drill_record/bulk/${id}`);
    if (s.status === 'completed' || s.status === 'failed') {
      if (s.status === 'failed' || s.failed > 0) throw new Error(`bulk job ${id}: ${JSON.stringify(s)}`);
      return;
    }
    // Six jobs in flight: every two seconds each is ample, and keeps the
    // load on the API, not on status polls.
    await new Promise(r => setTimeout(r, 2000));
  }
}
const running = new Set();
while (next <= rows) {
  const n = Math.min(CHUNK, rows - next + 1);
  const records = [];
  for (let i = 0; i < n; i++, next++) {
    records.push({ data: { title: `record ${next}`, seq: next, amount: (next % 9973) + 0.5, notes: `made-up row ${next} for the recovery drill` } });
  }
  const job = await call('POST', '/api/v1/drill_record/bulk', { operation: 'create', records });
  const p = waitJob(job.id).finally(() => running.delete(p));
  running.add(p);
  jobs.push(p);
  if (running.size >= IN_FLIGHT) await Promise.race(running);
  if ((next - 1) % 50_000 === 0) {
    console.log(`${next - 1} of ${rows} records sent, ${Math.round((Date.now() - started) / 1000)} s`);
  }
}
await Promise.all(jobs);
console.log(`seeded ${rows} records in ${Math.round((Date.now() - started) / 1000)} s`);
