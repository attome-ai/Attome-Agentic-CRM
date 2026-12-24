import { Injectable, signal } from '@angular/core';

/** Where this browser keeps them. */
export const SAVED_SEARCHES_KEY = 'attome.auditSearch.saved';
/** The most that are kept; the oldest goes first. */
const MOST = 20;

/** A search by its name: what stands in the page's address. */
export interface SavedSearch { name: string; wanted: Record<string, string> }

const isSaved = (one: unknown): one is SavedSearch =>
  typeof one === 'object' && one !== null && typeof (one as SavedSearch).name === 'string' && typeof (one as SavedSearch).wanted === 'object' && (one as SavedSearch).wanted !== null;

/** The searches somebody keeps under a name, in this browser. */
@Injectable({ providedIn: 'root' })
export class SavedSearches {
  private readonly kept = signal<readonly SavedSearch[]>(this.read());
  readonly all = this.kept.asReadonly();

  /** The newest first; one of the same name is replaced. */
  add(name: string, wanted: Record<string, string>): void { this.write([{ name, wanted }, ...this.kept().filter(one => one.name !== name)].slice(0, MOST)); }
  remove(name: string): void { this.write(this.kept().filter(one => one.name !== name)); }

  private read(): SavedSearch[] {
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(SAVED_SEARCHES_KEY) ?? '[]');
      return Array.isArray(kept) ? kept.filter(isSaved) : [];
    } catch {
      return [];
    }
  }

  private write(all: readonly SavedSearch[]): void {
    this.kept.set(all);
    try {
      localStorage.setItem(SAVED_SEARCHES_KEY, JSON.stringify(all));
    } catch {
      // Blocked or full: they stay until the page is closed.
    }
  }
}
