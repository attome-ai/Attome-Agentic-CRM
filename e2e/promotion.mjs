// The whole promotion path on two real servers, as a person walks it with the
// `attome` program: a change made on a development deployment is promoted to a
// production one, checked there, and taken back.
// `.github/workflows/promotion.yml` starts the servers. It prints one line a
// check, writes them all to RESULTS, and exits 1 when one failed.
//
//   ATTOME_BIN, DEV_URL, PROD_URL, DEV_KEY, PROD_KEY (ApiKey <public>:<secret>),
//   DEV_STATE, PROD_STATE (signed-in sessions, first-admin-key.mjs), WORK, RESULTS

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = name => {
  const value = process.env[name];
  if (!value) { console.error(`set ${name}`); process.exit(2); }
  return value;
};
const BIN = env('ATTOME_BIN');
const WORK = env('WORK');
const DEV = { name: 'dev', url: env('DEV_URL'), key: env('DEV_KEY'), state: env('DEV_STATE') };
const PROD = { name: 'prod', url: env('PROD_URL'), key: env('PROD_KEY'), state: env('PROD_STATE') };
const ENTITY = 'promo_deal';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: ok ? '' : String(detail).slice(0, 2000) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(detail).slice(0, 2000)}`}`);
}

async function http(on, method, path, body, headers = {}) {
  const res = await fetch(`${on.url}${path}`, {
    method,
    headers: { authorization: on.key, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, text };
}

async function must(on, method, path, body, headers) {
  const res = await http(on, method, path, body, headers);
  if (res.status >= 300) throw new Error(`${on.name} ${method} ${path} -> ${res.status} ${res.text.slice(0, 800)}`);
  return res.json;
}

/** Runs `attome <args>`; `onText` sees its output as it comes. */
function attome(args, onText = () => {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, args, { cwd: WORK, env: { ...process.env, ATTOME_CONFIG_DIR: join(WORK, 'cli') } });
    let out = '';
    const take = chunk => { out += chunk; onText(out); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', reject);
    child.on('close', code => {
      console.log(`$ attome ${args.join(' ')} -> ${code}\n${out.replace(/^/gm, '    ')}`);
      resolve({ code, out });
    });
  });
}

/** `attome login`, approved from the signed-in browser session. */
async function login(on, ...more) {
  const cookies = JSON.parse(readFileSync(on.state, 'utf8')).cookies.map(c => `${c.name}=${c.value}`).join('; ');
  let approved = false;
  const done = await attome(['login', '--target', on.name, '--url', on.url, ...more], out => {
    const code = /enter the code (\S+)/.exec(out)?.[1];
    if (!code || approved) return;
    approved = true;
    fetch(`${on.url}/api/v1/oauth/device/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', cookie: cookies },
      body: JSON.stringify({ user_code: code, approve: true }),
    }).then(async res => { if (!res.ok) console.log(`approve ${on.name}: ${res.status} ${await res.text()}`); });
  });
  check(`sign in to ${on.name} from the command line`, done.code === 0, done.out);
}

const entityOf = async on => (await must(on, 'GET', '/api/v1/admin/entities?page=1&page_size=200')).items
  .find(e => e.logicalname === ENTITY);
const schemaOf = on => http(on, 'GET', `/api/v1/schema/${ENTITY}`);
async function fields(on) {
  const { json } = await schemaOf(on);
  const list = json.attributes ?? json.fields ?? [];
  return Object.fromEntries(list.map(f => [f.logicalname ?? f.name, f.field_type ?? f.type]));
}
const record = async (on, id) => must(on, 'GET', `/api/v1/${ENTITY}/${id}`);
const PROMOTE = ['promote', '--dir', 'config', '--to', 'prod'];
const YES = ['--yes', '--confirm-target', 'prod'];

async function main() {
  await login(DEV);
  await login(PROD, '--production');

  // 1. A new entity, made on dev.
  const created = await must(DEV, 'POST', '/api/v1/admin/entities',
    { logicalname: ENTITY, name: 'Promo Deal', primary_name_attribute: null });
  const id = created.id ?? (await entityOf(DEV)).id;
  for (const [logicalname, name] of [['deal_name', 'Deal name'], ['budget', 'Budget'], ['remark', 'Remark']]) {
    await must(DEV, 'POST', `/api/v1/admin/entities/${id}/fields`, { logicalname, name, field_type: 'text' });
  }
  let run = await attome(['config', 'pull', '--target', 'dev', '--out', 'config']);
  check('pull the development configuration into a folder', run.code === 0, run.out);

  run = await attome(PROMOTE);
  check('the plan alone is shown and changes nothing',
    run.code === 0 && /nothing was changed/.test(run.out) && !(await entityOf(PROD)), run.out);

  run = await attome([...PROMOTE, '--yes']);
  check('a production target needs its name confirmed', run.code !== 0 && !(await entityOf(PROD)), run.out);

  run = await attome([...PROMOTE, ...YES, '--report', 'first.json']);
  check('promote the new entity', run.code === 0, run.out);
  let there = await fields(PROD);
  check('production has the entity and its fields', there.budget === 'text' && there.remark === 'text', JSON.stringify(there));
  const ledger = await must(PROD, 'GET', '/api/v1/admin/metadata/changesets/ledger?page=1&page_size=5');
  const backup = ledger.items[0]?.backup_ref;
  check('the apply names a backup', !!backup, JSON.stringify(ledger.items[0]));
  const made = backup ? await http(PROD, 'GET', `/api/v1/admin/metadata/backups/${backup}`) : { json: {} };
  check('the server made and checked that backup itself',
    made.json.source === 'server' && made.json.status === 'ready' && made.json.size_bytes > 0 && !!made.json.sha256,
    JSON.stringify(made.json));

  run = await attome([...PROMOTE, ...YES]);
  check('promoting the same folder again changes nothing', run.code === 0, run.out);

  // 2. Records on production, then a change that touches their values.
  const ids = [];
  for (const [deal_name, budget] of [['One', '1200'], ['Two', 'unknown'], ['Three', '300']]) {
    ids.push((await must(PROD, 'POST', `/api/v1/${ENTITY}`, { deal_name, budget, remark: `about ${deal_name}` })).id);
  }
  const devFields = (await must(DEV, 'GET', `/api/v1/admin/entities/${id}`));
  const fieldId = name => (devFields.attributes ?? devFields.fields ?? []).find(f => f.logicalname === name)?.id;
  await must(DEV, 'POST', `/api/v1/admin/entities/${id}/fields/${fieldId('budget')}/change-type`, { field_type: 'int' });
  await must(DEV, 'DELETE', `/api/v1/admin/entities/${id}/fields/${fieldId('remark')}`);
  await must(DEV, 'POST', `/api/v1/admin/entities/${id}/fields`, { logicalname: 'region', name: 'Region', field_type: 'text' });
  run = await attome(['config', 'pull', '--target', 'dev', '--out', 'config']);
  check('pull the second change', run.code === 0, run.out);

  run = await attome(PROMOTE);
  check('without --allow-retire the removed field is named and kept', /remark/.test(run.out), run.out);
  run = await attome([...PROMOTE, '--allow-retire', ...YES, '--report', 'second.json']);
  check('promote the type change, the removal and the new field', run.code === 0, run.out);
  there = await fields(PROD);
  check('production has the new type and field, and not the removed one',
    there.budget === 'int' && there.region === 'text' && !('remark' in there), JSON.stringify(there));
  const one = await record(PROD, ids[0]);
  const two = await record(PROD, ids[1]);
  check('values are converted, and one that cannot be is empty',
    one.budget === 1200 && (two.budget ?? null) === null, JSON.stringify([one, two]));

  // 3. Work goes on, then the change is taken back.
  const three = await record(PROD, ids[2]);
  await must(PROD, 'PATCH', `/api/v1/${ENTITY}/${ids[2]}`, { budget: 999, region: 'North' }, { 'if-match': `"${three.row_version}"` });
  run = await attome(['promote', 'undo', '--to', 'prod']);
  check('the undo is shown first, and names the field that holds data', /region/.test(run.out), run.out);
  run = await attome(['promote', 'undo', '--to', 'prod', ...YES]);
  check('an undo that would hide data is refused', run.code !== 0 && (await fields(PROD)).budget === 'int', run.out);
  run = await attome(['promote', 'undo', '--to', 'prod', '--hide-data', ...YES]);
  check('undo the change', run.code === 0, run.out);
  there = await fields(PROD);
  check('the fields are as they were', there.budget === 'text' && there.remark === 'text' && !('region' in there), JSON.stringify(there));
  const back = await Promise.all(ids.map(i => record(PROD, i)));
  check('the value the type change emptied is back', back[1].budget === 'unknown', JSON.stringify(back[1]));
  check('converted values read as before', back[0].budget === '1200', JSON.stringify(back[0]));
  check('a value edited since is kept', back[2].budget === '999', JSON.stringify(back[2]));
  check('the removed field has its values again', back.every((r, i) => r.remark === `about ${['One', 'Two', 'Three'][i]}`), JSON.stringify(back));

  // 4. What production refuses.
  const direct = await http(PROD, 'POST', '/api/v1/admin/entities', { logicalname: 'made_on_prod', name: 'Made here' });
  check('production refuses a change made on it directly', direct.status >= 400, `${direct.status} ${direct.text}`);
  const folder = JSON.parse(readFileSync(join(WORK, 'config', 'bundle.json'), 'utf8'));
  const configuration = { ...folder, partial: true };
  const planned = await must(PROD, 'POST', '/api/v1/admin/metadata/changesets/from-configuration', { configuration });
  const apply = { apply_ids: planned.plan.apply_ids, phase: 'expand' };
  const bare = await http(PROD, 'POST', '/api/v1/admin/metadata/changesets/apply', apply);
  check('an apply without a backup is refused', bare.status === 422 && /backup_ref_required/.test(bare.text), `${bare.status} ${bare.text}`);
  const invented = await http(PROD, 'POST', '/api/v1/admin/metadata/changesets/apply', { ...apply, backup_ref: 'backup-1' });
  check('an apply with an invented backup is refused', invented.status === 422 && /backup_ref_invalid/.test(invented.text), `${invented.status} ${invented.text}`);
  const old = await http(PROD, 'POST', '/api/v1/admin/metadata/changesets/apply', { ...apply, backup_ref: backup });
  check('a backup older than the last change is refused', old.status === 422 && /backup_ref_invalid/.test(old.text), `${old.status} ${old.text}`);
  const removed = await http(PROD, 'POST', '/api/v1/admin/metadata/import?mode=apply', configuration);
  check('the old bundle route is gone', [404, 405].includes(removed.status), `${removed.status}`);
}

let crashed;
try {
  await main();
} catch (error) {
  crashed = error;
  check('the scenario ran to its end', false, error.stack ?? error);
}
writeFileSync(env('RESULTS'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed || crashed ? 1 : 0);
