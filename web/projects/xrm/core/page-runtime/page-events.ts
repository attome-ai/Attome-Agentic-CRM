import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ApiError, LangService } from '@attome/base';

import { PageContext } from './page-context';
import { PageDataService } from './page-data.service';
import { PageEvent, PageNode, fillTarget } from './page-model';

/** What came of an event, in words. */
export interface Outcome { tone: 'good' | 'info' | 'danger'; text: string }

export const OUTCOME_ICONS: Readonly<Record<Outcome['tone'], string>> = {
  good: 'las la-check-circle', info: 'las la-info-circle', danger: 'las la-exclamation-circle',
};

/**
 * What a part does when somebody presses it, chooses a row or opens the page:
 * go to a page of this app, start a flow, run an action. Each part has its
 * own, so it says what came of it where it was pressed.
 */
@Injectable()
export class PageEvents {
  private readonly ctx = inject(PageContext);
  private readonly data = inject(PageDataService);
  private readonly router = inject(Router);
  private readonly lang = inject(LangService);
  private readonly destroyRef = inject(DestroyRef);

  readonly busy = signal(false);
  readonly outcome = signal<Outcome | null>(null);

  /** Everything `node` does on `on`, with the record `id` of the type `entity`: the page's own unless a row was chosen. */
  fire(node: PageNode, on: PageEvent['on'], id = this.ctx.recordId(), entity = this.ctx.entity()): void {
    if (this.ctx.designing()) return;
    const events = (node.events ?? []).filter(event => event.on === on);
    if (!this.ctx.still()) events.forEach(event => this.run(event, id, entity));
    else if (events.length && on !== 'load') this.outcome.set({ tone: 'info', text: this.lang.translate('pageRuntime.still') });
  }

  private run({ do: what, target }: PageEvent, id: string | null, entity: string | null): void {
    if (what === 'navigate') {
      const address = fillTarget(this.data.route(target), id);
      if (address) void this.router.navigateByUrl(address);
      return;
    }
    this.busy.set(true);
    this.outcome.set(null);
    const call = what === 'start_flow' ? this.data.startFlow(target, entity, id) : this.data.runAction(target, entity, id);
    call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.outcome.set({ tone: 'good', text: this.lang.translate(what === 'start_flow' ? 'pageRuntime.started' : 'pageRuntime.done') });
        this.ctx.again();
      },
      error: (error: ApiError) => {
        this.busy.set(false);
        this.outcome.set({ tone: 'danger', text: this.lang.errorText(error) });
      },
    });
  }
}
