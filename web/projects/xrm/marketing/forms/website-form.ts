/** A question on the website, in the words visitors see, and the field its answer goes into. */
export interface FormQuestion { name: string; attribute: string }
/** A question as it is drawn. */
export interface AskedQuestion { name: string; kind: 'text' | 'email' | 'date' | 'choice'; required: boolean; choices: readonly { value: string; label: string }[] }
/** Something a visitor may agree to, by the key it is stored under. */
export interface Purpose { key: string; label: string }
/** Everything the code for a website is made of. */
export interface WebsiteForm {
  /** Where the entries go. */
  origin: string;
  id: string;
  questions: readonly AskedQuestion[];
  purposes: readonly Purpose[];
  /** Whether the campaign that brought the visitor is kept. */
  utm: boolean;
  texts: { send: string; thanks: string; failed: string };
}

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

/** The questions in a form's `field_map` text (`{"question": "field"}`), in their order. */
export function questionsOf(raw: unknown): FormQuestion[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    return Object.entries(parsed).flatMap(([name, attribute]) => (typeof attribute === 'string' ? [{ name, attribute }] : []));
  } catch {
    return [];
  }
}

/** The `field_map` text of `questions`; nothing at all without any. */
export function fieldMapOf(questions: readonly FormQuestion[]): string | null {
  return questions.length ? JSON.stringify(Object.fromEntries(questions.map(({ name, attribute }) => [name, attribute]))) : null;
}

/** `name` in a way no question among `others` is called: answers are told apart by it. */
export function ownName(name: string, others: readonly FormQuestion[]): string {
  const wanted = name.trim().replace(/\s+/g, ' ');
  // The form sends these itself; and a number would move to the front of the list.
  const free = /^(consent_|utm_|page_url$|atm_vid$|\d+$)/.test(wanted) ? `${wanted}:` : wanted;
  for (let n = 1; ; n++) {
    const tried = n === 1 ? free : `${free} ${n}`;
    if (!others.some(one => one.name === tried)) return tried;
  }
}

export function purposesOf(raw: unknown): string[] {
  return typeof raw === 'string' ? raw.split(/[,;\n]/).map(one => one.trim()).filter(Boolean) : [];
}

const html = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A text inside a `<script>`: nothing in it can end the script. */
const js = (text: string): string => JSON.stringify(text).replace(/</g, '\\u003c');

function box({ name, kind, required, choices }: AskedQuestion): string {
  const must = required ? ' required' : '';
  if (kind !== 'choice') return `<input name="${html(name)}" type="${kind}"${must}>`;
  return `<select name="${html(name)}"${must}><option value=""></option>${choices.map(one => `<option value="${html(one.value)}">${html(one.label)}</option>`).join('')}</select>`;
}

/**
 * What a marketer pastes into a web page: a plain form, and a short script
 * that sends it to this deployment (with the page's address and, when the
 * form keeps them, its UTM tags), then thanks the visitor or leads them on.
 * A website on another origin must be in `cors.allowed_origins`.
 */
export function websiteCode({ origin, id, questions, purposes, utm, texts }: WebsiteForm): string {
  return [
    `<form id="attome-form-${id}">`,
    ...questions.map(one => `  <p><label>${html(one.name)}<br>${box(one)}</label></p>`),
    ...purposes.map(({ key, label }) => `  <p><label><input type="checkbox" name="consent_${html(key)}" value="on"> ${html(label)}</label></p>`),
    `  <p><button type="submit">${html(texts.send)}</button></p>`,
    '  <p data-attome-message role="status" hidden></p>',
    '</form>',
    '<script>',
    '(function () {',
    `  var form = document.getElementById(${js(`attome-form-${id}`)});`,
    "  var message = form.querySelector('[data-attome-message]');",
    "  form.addEventListener('submit', function (event) {",
    '    event.preventDefault();',
    '    var fields = {};',
    '    new FormData(form).forEach(function (value, key) { fields[key] = value; });',
    ...(utm ? ['    var q = new URLSearchParams(location.search);', `    ${JSON.stringify(UTM_KEYS)}.forEach(function (k) { if (q.get(k)) fields[k] = q.get(k); });`] : []),
    '    fields.page_url = location.href;',
    `    fetch(${js(`${origin}/api/v1/marketing/forms/${id}/submit`)}, {`,
    "      method: 'POST', headers: { 'Content-Type': 'application/json' },",
    '      body: JSON.stringify({ fields: fields })',
    '    }).then(function (r) { return r.ok ? r.json() : Promise.reject(r); })',
    '      .then(function (a) {',
    '        if (a.redirect_url) { location.href = a.redirect_url; return; }',
    `        message.textContent = a.thank_you || ${js(texts.thanks)};`,
    '        message.hidden = false; form.reset();',
    '      })',
    `      .catch(function () { message.textContent = ${js(texts.failed)}; message.hidden = false; });`,
    '  });',
    '})();',
    '</script>',
  ].join('\n');
}
