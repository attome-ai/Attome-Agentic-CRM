import { inject } from '@angular/core';
import { DefaultTranspiler, TranslocoTranspiler, TranspileParams } from '@jsverse/transloco';
import { UserPreferencesService } from '../user-preferences.service';

/**
 * The ICU MessageFormat part the catalogs use, on top of Transloco's own
 * `{{param}}`: `{param}`, `{n, plural, =0 {…} one {…} other {# …}}`,
 * `{n, selectordinal, …}` and `{kind, select, a {…} other {…}}`, nested.
 *
 * It replaces `@messageformat/core`, which compiles each message with
 * `new Function`. The server's Content-Security-Policy has no `unsafe-eval`,
 * so that plugin threw on every message once it had loaded and blanked each
 * view drawn after it. This one only walks the text, so it needs no `eval`,
 * and it is small enough to be there from the first render.
 *
 * Text that is not a message is left as it is: a brace that opens no known
 * form, and a parameter the caller did not pass, both show their source.
 * `''` is an apostrophe and `'{…}'` is literal text, as ICU says.
 */
export class IcuTranspiler extends DefaultTranspiler implements TranslocoTranspiler {
  private lang = 'en';
  /** A count in a text is written in the digits its reader chose, like every other number. */
  private readonly digits = inject(UserPreferencesService).digits;

  override transpile(params: TranspileParams): unknown {
    const value = super.transpile(params) as unknown;
    if (typeof value !== 'string' || !value.includes('{')) return value;
    const digits = this.digits();
    return formatIcu(value, (params.params ?? {}) as Record<string, unknown>, digits ? `${this.lang}-u-nu-${digits}` : this.lang);
  }

  onLangChanged(lang: string): void {
    this.lang = lang;
  }
}

const ARGUMENT = /^\s*([\w.]+)\s*$/;
const FORMAT = /^\s*([\w.]+)\s*,\s*(plural|selectordinal|select)\s*,([\s\S]*)$/;
const RTL_LANGUAGE = /^(ar|fa|he|ur)\b/;

/** `text` with its ICU arguments filled in from `params`, in `lang`. */
export function formatIcu(text: string, params: Record<string, unknown>, lang: string): string {
  return format(text, params, lang, null);
}

function format(text: string, params: Record<string, unknown>, lang: string, count: number | null): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "'") {
      const next = text[i + 1];
      if (next === "'") {
        out += "'";
        i += 2;
        continue;
      }
      if (next === '{' || next === '}') {
        const end = text.indexOf("'", i + 1);
        out += end < 0 ? text.slice(i + 1) : text.slice(i + 1, end);
        i = end < 0 ? text.length : end + 1;
        continue;
      }
    }
    if (char === '#' && count !== null) {
      out += number(count, lang);
      i++;
      continue;
    }
    if (char === '{') {
      const end = closing(text, i);
      if (end > 0) {
        out += argument(text.slice(i, end + 1), params, lang, count);
        i = end + 1;
        continue;
      }
    }
    out += char;
    i++;
  }
  return out;
}

/** The index of the brace that closes the one at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "'" && (text[i + 1] === '{' || text[i + 1] === '}')) {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}' && --depth === 0) {
      return i;
    }
  }
  return -1;
}

/** One `{…}` of a message, filled in; its own source when it is not one. */
function argument(source: string, params: Record<string, unknown>, lang: string, count: number | null): string {
  const body = source.slice(1, -1);
  const simple = ARGUMENT.exec(body);
  if (simple) {
    const value = params[simple[1]];
    return value === undefined || value === null ? source : isolate(String(value), lang);
  }
  const formatted = FORMAT.exec(body);
  if (!formatted) return source;
  const [, name, kind, rest] = formatted;
  const value = params[name];
  if (value === undefined || value === null) return source;
  const cases = casesOf(rest);
  if (kind === 'select') {
    const chosen = cases.get(String(value)) ?? cases.get('other');
    return chosen === undefined ? source : format(chosen, params, lang, count);
  }
  const amount = Number(value);
  const chosen = cases.get(`=${amount}`) ?? cases.get(category(amount, lang, kind)) ?? cases.get('other');
  return chosen === undefined ? source : format(chosen, params, lang, amount);
}

/** The `key {text}` pairs of a plural or select. */
function casesOf(rest: string): Map<string, string> {
  const cases = new Map<string, string>();
  let i = 0;
  while (i < rest.length) {
    const open = rest.indexOf('{', i);
    if (open < 0) break;
    const end = closing(rest, open);
    if (end < 0) break;
    cases.set(rest.slice(i, open).trim(), rest.slice(open + 1, end));
    i = end + 1;
  }
  return cases;
}

const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();

function category(amount: number, lang: string, kind: string): string {
  const type = kind === 'selectordinal' ? 'ordinal' : 'cardinal';
  const key = `${lang}:${type}`;
  let rules = pluralRules.get(key);
  if (!rules) pluralRules.set(key, rules = new Intl.PluralRules(lang, { type }));
  return rules.select(amount);
}

function number(amount: number, lang: string): string {
  let formatter = numberFormats.get(lang);
  if (!formatter) numberFormats.set(lang, formatter = new Intl.NumberFormat(lang));
  return formatter.format(amount);
}

/**
 * A value inside right-to-left text, kept in its own direction (a Latin name
 * in an Arabic sentence) by the invisible first-strong isolate marks.
 */
function isolate(value: string, lang: string): string {
  return RTL_LANGUAGE.test(lang) ? `\u2068${value}\u2069` : value;
}
