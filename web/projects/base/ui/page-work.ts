import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { type ApiError, LangService } from '@attome/base';
import { type Observable, firstValueFrom } from 'rxjs';

/** What a page does for its reader: one thing at a time, and how the last one ended. */
export class PageWork {
  readonly busy = signal(false);
  /** What was done, in words. */
  readonly done = signal<string | null>(null);
  /** Why it did not work, in words. */
  readonly failed = signal<string | null>(null);

  constructor(private readonly lang: LangService, private readonly then: () => void) {}

  /**
   * Does it, says how it ended and reads the page again; `null` when it did not
   * work. `refused` is what a plain "that cannot be done now" means here: the
   * name is taken, somebody still uses it.
   */
  async run<T>(what: Observable<T>, said?: string | ((answer: T) => string), refused?: string): Promise<{ answer: T } | null> {
    if (this.busy()) return null;
    this.busy.set(true);
    this.clear();
    try {
      const answer = await firstValueFrom(what, { defaultValue: undefined as T });
      if (said) this.done.set(typeof said === 'string' ? said : said(answer));
      return { answer };
    } catch (error) {
      const { kind, code } = error as ApiError;
      this.failed.set(refused && kind === 'conflict' && (!code || code === 'conflict') ? refused : this.lang.errorText(error as ApiError));
      return null;
    } finally {
      this.busy.set(false);
      this.then();
    }
  }

  clear(): void {
    this.done.set(null);
    this.failed.set(null);
  }
}

/** The work of the page that asks for it; `then` runs after each piece. */
export function pageWork(then: () => void = () => undefined): PageWork {
  return new PageWork(inject(LangService), then);
}

/** How the page's last piece of work ended. */
@Component({
  selector: 'base-outcome',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (work().done(); as text) { <p class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (work().failed(); as text) { <p class="notice" data-tone="danger" role="alert" data-failed><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
  `,
  styles: ':host { display: contents }',
})
export class OutcomeComponent {
  readonly work = input.required<PageWork>();
}
