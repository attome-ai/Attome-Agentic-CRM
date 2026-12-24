/**
 * Adding a field to the SQL a view reads with. Nearly every view reads one
 * record type with one plain SELECT, so its column list can be extended
 * without anybody writing SQL. Anything cleverer than that is left alone.
 */

/** Words that may follow a table's name and are not its alias. */
const NOT_AN_ALIAS = new Set([
  'where', 'left', 'right', 'inner', 'full', 'cross', 'natural', 'join', 'order', 'limit', 'on', 'having', 'offset', 'fetch', 'for', 'using', 'lateral', 'tablesample',
]);
/** What makes a SELECT more than a list of records. */
const NOT_PLAIN = new Set(['with', 'union', 'intersect', 'except', 'group', 'distinct', 'window', 'into']);

interface Word { text: string; at: number }

/** The words outside brackets, quotes and comments. A quoted name counts, without its quotes; commas count too. */
function outerWords(sql: string): Word[] {
  const words: Word[] = [];
  const token = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"((?:[^"]|"")*)"|\$\$[\s\S]*?\$\$|([A-Za-z_][\w$]*)|([(),.])/g;
  let depth = 0;
  for (const match of sql.matchAll(token)) {
    const [whole, quoted, word, mark] = match;
    if (mark === '(') depth++;
    else if (mark === ')') depth--;
    else if (depth === 0 && (word || quoted !== undefined || mark)) words.push({ text: quoted ?? whole, at: match.index });
  }
  return words;
}

/** `sql` with `field` of `table` as its last column, or null when that cannot be said without a person. Pure. */
export function withField(sql: string, table: string, field: string): string | null {
  const words = outerWords(sql);
  if (words[0]?.text.toLowerCase() !== 'select' || words.some(word => NOT_PLAIN.has(word.text.toLowerCase()))) return null;
  const from = words.findIndex(word => word.text.toLowerCase() === 'from');
  if (from < 0) return null;
  let next = from + 1;
  if (words[next + 1]?.text === '.') next += 2; // schema.table
  if (words[next]?.text !== table) return null;
  if (words[next + 1]?.text.toLowerCase() === 'as') next++;
  const alias = words[next + 1]?.text;
  const named = !!alias && /^\w+$/.test(alias) && !NOT_AN_ALIAS.has(alias.toLowerCase());
  const alone = !words.slice(next).some(word => word.text.toLowerCase() === 'join' || word.text === ',');
  const owner = named ? `${alias}.` : alone ? '' : `${table}.`;
  const list = sql.slice(0, words[from].at).trimEnd();
  return `${list}, ${owner}"${field}" ${sql.slice(words[from].at)}`;
}
