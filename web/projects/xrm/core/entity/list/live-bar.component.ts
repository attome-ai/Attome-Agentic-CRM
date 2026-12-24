import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Announcer, LangService, LiveChannel, LocalFormat, TranslatePipe } from '@attome/base';
import type { ListQuery } from './list-query';
import { liveRows } from './live-rows';

/**
 * Keeps a list true while others work. A record on the page that changes is
 * read again at once; new ones wait behind this bar, so the rows never move
 * under somebody's hand.
 */
@Component({
  selector: 'xrm-live-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (words(); as text) {
      <div class="notice" role="status" data-live-rows>
        <i class="las la-sync" aria-hidden="true"></i><p>{{ text }}</p>
        <button type="button" class="btn btn-sm" (click)="show()">{{ 'recordList.live.show' | translate }}</button>
      </div>
    }
  `,
  styles: ':host { display: contents; }',
})
export class LiveBarComponent {
  private readonly live = inject(LiveChannel);
  private readonly announcer = inject(Announcer);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly query = input.required<ListQuery>();
  /** The ids of the records on the page. */
  readonly shown = input.required<readonly string[]>();

  /** Records made since the list was read. */
  readonly fresh = signal(0);
  /** More changed than one message lists. */
  readonly many = signal(false);
  protected readonly words = computed(() => {
    if (this.many()) return this.lang.translate('recordList.live.changed');
    const count = this.fresh();
    return count ? this.lang.translate('recordList.live.fresh', { count, n: this.format.number(count) }) : '';
  });

  constructor() {
    effect(onCleanup => {
      const entity = this.query().entity();
      if (!entity) return;
      untracked(() => {
        this.clear();
        const stop = this.live.watch(entity);
        const frames = this.live.records.subscribe(frame => {
          const seen = liveRows(entity, frame, new Set(this.shown()));
          if (seen.overflow) this.many.set(true);
          this.fresh.update(count => count + seen.created);
          if (seen.overflow || seen.created) this.announcer.announce(this.words());
          if (seen.reload) this.query().again();
        });
        onCleanup(() => { stop(); frames.unsubscribe(); });
      });
    });
  }

  show(): void {
    this.clear();
    this.query().again();
  }

  private clear(): void {
    this.fresh.set(0);
    this.many.set(false);
  }
}
