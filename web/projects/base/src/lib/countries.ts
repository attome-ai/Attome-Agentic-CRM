/** Codes that name no country of their own: unions, tests, and islands reserved for the post. */
const NOT_COUNTRIES: ReadonlySet<string> = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ', 'AC', 'CP', 'DG', 'EA', 'IC', 'TA', 'CQ']);

/** Every country's two-letter code (ISO 3166-1), as the browser knows them. */
export function countryCodes(): string[] {
  const names = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  return letters.flatMap(a => letters.map(b => a + b)).filter(code => {
    if (NOT_COUNTRIES.has(code) || !names.of(code)) return false;
    // A retired code (DD, SU, YU) canonicalises to today's country.
    return new Intl.Locale(`und-${code}`).region === code && Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`;
  });
}

/** Every country by its name in `lang`, in the order of the names. */
export function countryChoices(lang: string): { value: string; label: string }[] {
  const names = new Intl.DisplayNames(lang, { type: 'region' });
  return countryCodes().map(value => ({ value, label: names.of(value) ?? value })).sort((a, b) => a.label.localeCompare(b.label, lang));
}
