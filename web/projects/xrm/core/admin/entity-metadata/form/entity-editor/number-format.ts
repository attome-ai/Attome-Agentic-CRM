// What a number pattern gives, shown while an administrator reads it.
//
// A read-only mirror of `render_format` in attome-metadata's autovalue.rs, for
// showing only: the server allocates and writes the real value. Three rules
// make the language readable: a token of only D or # is the sequence (its
// length is the width), `{{` and `}}` are plain braces, and an unfinished `{`
// is written as it stands instead of swallowing the rest.

const DATE_UNITS: readonly [string, (d: Date) => string][] = [
  ['YYYY', d => String(d.getUTCFullYear())],
  ['YY', d => String(d.getUTCFullYear() % 100).padStart(2, '0')],
  ['MM', d => String(d.getUTCMonth() + 1).padStart(2, '0')],
  ['DD', d => String(d.getUTCDate()).padStart(2, '0')],
  ['HH', d => String(d.getUTCHours()).padStart(2, '0')],
  ['mm', d => String(d.getUTCMinutes()).padStart(2, '0')],
  ['ss', d => String(d.getUTCSeconds()).padStart(2, '0')],
];

function renderDatePattern(pattern: string, now: Date): string {
  let out = '';
  let i = 0;
  outer: while (i < pattern.length) {
    for (const [unit, render] of DATE_UNITS) {
      // Case matters: MM is the month, mm the minute.
      if (pattern.startsWith(unit, i)) { out += render(now); i += unit.length; continue outer; }
    }
    out += pattern[i];
    i += 1;
  }
  return out;
}

function renderToken(token: string, seq: number, now: Date): string {
  if (/^[D#]+$/.test(token)) return String(seq).padStart(token.length, '0');
  if (token === 'SEQ') return String(seq);
  if (token.startsWith('SEQ:')) {
    const width = Number(token.slice(4));
    return Number.isInteger(width) && width > 0 ? String(seq).padStart(width, '0') : String(seq);
  }
  return renderDatePattern(token, now);
}

export function renderFormat(format: string, seq: number, now: Date): string {
  let out = '';
  let i = 0;
  while (i < format.length) {
    if (format.startsWith('{{', i)) { out += '{'; i += 2; continue; }
    if (format.startsWith('}}', i)) { out += '}'; i += 2; continue; }
    if (format[i] === '{') {
      const end = format.indexOf('}', i + 1);
      if (end === -1) { out += format.slice(i); break; }
      out += renderToken(format.slice(i + 1, end), seq, now);
      i = end + 1;
      continue;
    }
    out += format[i];
    i += 1;
  }
  return out;
}
