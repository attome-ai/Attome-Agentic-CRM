// AK1-T1: the fake model the time-to-CRM run uses (`time-to-crm.spec.ts`).
//
// An OpenAI-compatible server on 127.0.0.1 with fixed answers, so the run is
// the same every time and measures Attome, not a model. It answers the three
// prompts the run reaches, told apart by their system message:
//
// - `model.draft` ("You draft a data model"): a clinic's patients and visits;
// - `model.app.plan` ("You plan a business app"): one process and one role
//   over the entities it was given;
// - the labelling prompts ("You label database ..."): an English and an
//   Arabic label for every name it was given.
//
// Anything else gets `{}`. `GET /v1/models` lists the one model. Each request
// is logged (path, which prompt, the answer's size) to standard output.
//
//   node fake-model.mjs [port]     (default 8099)

import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? '8099');
const MODEL = 'fake-ad4';

/** A name in words: `visit_date` is "Visit date". */
function words(name) {
  const text = String(name).replace(/_/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The first JSON array named `key` in `text`, or none. */
function namedArray(text, key) {
  const at = text.indexOf(`"${key}"`);
  if (at < 0) return [];
  const open = text.indexOf('[', at);
  if (open < 0) return [];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '[') depth++;
    if (text[i] === ']' && --depth === 0) {
      try {
        return JSON.parse(text.slice(open, i + 1));
      } catch {
        return [];
      }
    }
  }
  return [];
}

const DRAFT = [
  {
    name: 'clinic_patient',
    label_en: 'Patient',
    label_ar: 'المريض',
    attributes: [
      { name: 'full_name', field_type: 'text', label_en: 'Full name', label_ar: 'الاسم الكامل' },
      { name: 'phone', field_type: 'text', label_en: 'Phone', label_ar: 'الهاتف' },
      { name: 'birth_date', field_type: 'date', label_en: 'Birth date', label_ar: 'تاريخ الميلاد' },
    ],
    relationships: [],
    sample_rows: [],
  },
  {
    name: 'clinic_booking',
    label_en: 'Booking',
    label_ar: 'الحجز',
    attributes: [
      { name: 'booked_for', field_type: 'date_time', label_en: 'Booked for', label_ar: 'موعد الحجز' },
      { name: 'reason', field_type: 'text', label_en: 'Reason', label_ar: 'السبب' },
      { name: 'fee', field_type: 'currency', label_en: 'Fee', label_ar: 'الرسوم' },
    ],
    relationships: [],
    sample_rows: [],
  },
];

/** The answer to one chat request, and which prompt it was. */
function answer(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const text = m => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''));
  const system = text(messages.find(m => m?.role === 'system'));
  const user = messages.filter(m => m?.role === 'user').map(text).join('\n');
  if (system.includes('You draft a data model')) {
    return ['model.draft', JSON.stringify(DRAFT)];
  }
  if (system.includes('You plan a business app')) {
    const entities = namedArray(user, 'entities').filter(e => typeof e === 'string');
    const first = entities[0] ?? 'clinic_booking';
    return ['model.app.plan', JSON.stringify({
      processes: [{ name: 'Record a visit', description: 'The front desk opens a booking, records the visit and its fee.', entity: first }],
      roles: [{ name: 'Front desk', reads: entities, writes: entities }],
    })];
  }
  if (system.includes('You label database')) {
    const names = [...namedArray(user, 'names'), ...namedArray(user, 'fields')].filter(n => typeof n === 'string');
    const labels = Object.fromEntries(names.map(n => [n, { label_en: words(n), label_ar: `حقل ${words(n)}` }]));
    return ['labels', JSON.stringify(labels)];
  }
  return ['other', '{}'];
}

function send(res, status, value) {
  const data = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      send(res, 200, { object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'attome-e2e' }] });
      return;
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      send(res, 404, { error: { message: `no ${req.method} ${req.url} here` } });
      return;
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      send(res, 400, { error: { message: 'the body is not JSON' } });
      return;
    }
    const [prompt, content] = answer(body);
    console.log(`${new Date().toISOString()} ${req.url} ${prompt} ${content.length} chars${body.stream ? ' (stream)' : ''}`);
    const created = Math.floor(Date.now() / 1000);
    const usage = { prompt_tokens: 100, completion_tokens: Math.ceil(content.length / 4), total_tokens: 100 + Math.ceil(content.length / 4) };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const chunk = { id: 'fake-1', object: 'chat.completion.chunk', created, model: MODEL, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] };
      const end = { id: 'fake-1', object: 'chat.completion.chunk', created, model: MODEL, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage };
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`);
      return;
    }
    send(res, 200, {
      id: 'fake-1',
      object: 'chat.completion',
      created,
      model: MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage,
    });
  });
}).listen(port, '127.0.0.1', () => console.log(`fake model on http://127.0.0.1:${port}/v1`));
