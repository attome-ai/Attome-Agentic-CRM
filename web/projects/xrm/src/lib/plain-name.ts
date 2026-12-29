/** Languages, places and products keep their capital letter. */
const OWN: ReadonlySet<string> = new Set([
  'Arabic', 'English', 'Hijri', 'Gregorian', 'Saudi', 'Islamic', 'Riyadh', 'Jeddah', 'Dammam', 'Makkah', 'Madinah', 'Dubai', 'Ramadan', 'Eid', 'Hajj',
  'Attome', 'Google', 'Microsoft', 'Nafath', 'Absher',
]);
const WORD = /[A-Za-z][A-Za-z0-9'\u2019]*/g;

/**
 * A name the product ships, written as a sentence: "Notice Deadline" reads
 * "Notice deadline", "Record Id" reads "Record ID". Ours have a capital on
 * their second word; any other name is somebody's own wording and stays. Pure.
 */
export function plainName(name: string): string {
  const second = name.replace(/\([^)]*\)/g, '').match(WORD)?.slice(1).find(word => word.length > 3 || /^[A-Z]/.test(word));
  if (second && /^[a-z]/.test(second)) return name;
  let first = true;
  return name.replace(WORD, word => {
    if (first) { first = false; return word; }
    if (word === 'Id') return 'ID';
    return /^(?:A|[A-Z][a-z'\u2019]+)$/.test(word) && !OWN.has(word) ? word.toLowerCase() : word;
  });
}
