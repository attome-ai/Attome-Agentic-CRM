import { computed, signal } from '@angular/core';
import type { ApiError, LangService } from '@attome/base';
import type { Observable } from 'rxjs';

/** Something a designer offers or names, read once it is wanted; a failed read is tried again when it is wanted again. */
export class Wanted<T> {
  private readonly found = signal<readonly T[] | null>(null);
  private readonly words = signal<string | null>(null);
  private asked = false;
  /** Null while nothing has arrived. */
  readonly all = this.found.asReadonly();
  /** Why it could not be read. */
  readonly error = this.words.asReadonly();
  /** Nothing has arrived, and nothing went wrong either. */
  readonly waiting = computed(() => !this.found() && !this.words());

  constructor(private readonly read: () => Observable<readonly T[]>, private readonly lang: LangService) {}

  need(): void {
    if (this.asked) return;
    this.asked = true;
    this.words.set(null);
    this.read().subscribe({
      next: found => this.found.set(found),
      error: (e: ApiError) => { this.asked = false; this.words.set(this.lang.errorText(e)); },
    });
  }
}
