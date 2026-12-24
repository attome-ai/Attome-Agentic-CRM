import { Signal, effect, inject, signal, untracked } from '@angular/core';
import { ApiError, LangService } from '@attome/base';
import type { Observable } from 'rxjs';

/** What came of the last question. An answer stays while the next one is on its way. */
export interface Answer<T> {
  readonly value: Signal<T | null>;
  readonly loading: Signal<boolean>;
  /** It takes long enough to say so; a quick answer shows without a flicker. */
  readonly slow: Signal<boolean>;
  /** What went wrong with the last question, in words. */
  readonly error: Signal<string | null>;
  /** The same as the server sent it, for a page that leaves out what a person may not see. */
  readonly problem: Signal<ApiError | null>;
}

/** Milliseconds before a wait is worth showing. */
const SLOW = 300;

/**
 * Asks again whenever the question changes, and lets the earlier one go: an
 * answer that comes late never replaces a later one. Without a question
 * (`null`) there is no answer either.
 */
export function answerTo<Q, T>(question: () => Q | null, ask: (question: Q) => Observable<T>): Answer<T> {
  const lang = inject(LangService);
  const value = signal<T | null>(null);
  const loading = signal(false);
  const slow = signal(false);
  const error = signal<string | null>(null);
  const problem = signal<ApiError | null>(null);
  const fail = (what: ApiError | null) => {
    problem.set(what);
    error.set(what && lang.errorText(what));
  };
  effect(onCleanup => {
    const asked = question();
    untracked(() => {
      if (asked === null) {
        value.set(null);
        fail(null);
        return;
      }
      loading.set(true);
      const timer = setTimeout(() => slow.set(true), SLOW);
      const settle = () => {
        clearTimeout(timer);
        loading.set(false);
        slow.set(false);
      };
      const subscription = ask(asked).subscribe({
        next: answer => { settle(); fail(null); value.set(answer); },
        error: (what: ApiError) => { settle(); fail(what); },
      });
      onCleanup(() => {
        subscription.unsubscribe();
        settle();
      });
    });
  });
  return { value, loading, slow, error, problem };
}
