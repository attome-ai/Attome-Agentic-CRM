import type { LangService, LocalFormat } from '@attome/base';

/**
 * What a check of a drill, a rehearsal or an upgrade looked at
 * (`ops.check.<name>`); one without words of its own shows its name with
 * blanks.
 */
export function checkName(name: string, lang: LangService): string {
  const key = `ops.check.${name}`;
  const words = lang.translate(key);
  return words === key ? name.replaceAll('_', ' ') : words;
}

/** A length of time the server counts in seconds: "40 seconds", "1 day", "4 hrs 20 mins". */
export function timeWords(seconds: number | null | undefined, format: LocalFormat): string {
  if (seconds === null || seconds === undefined) return '';
  return seconds < 120 && seconds !== 60
    ? format.number(Math.round(seconds), { style: 'unit', unit: 'second', unitDisplay: 'long' })
    : format.duration(seconds * 1000);
}
