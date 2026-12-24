/** The last searches of whoever uses this browser; kept here and nowhere else. */
const KEY = 'attome-search-recent';
const MOST = 8;

export function recentSearches(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter(one => typeof one === 'string').slice(0, MOST) : [];
  } catch {
    return [];
  }
}

/** `words` first, once. */
export function rememberSearch(words: string): string[] {
  return keep([words, ...recentSearches().filter(one => one !== words)].slice(0, MOST));
}

export function forgetSearches(): string[] { return keep([]); }

function keep(searches: string[]): string[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(searches));
  } catch {
    // A browser that stores nothing only forgets the list.
  }
  return searches;
}
