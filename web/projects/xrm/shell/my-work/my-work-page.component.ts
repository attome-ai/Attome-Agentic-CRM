import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LocalNumberPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { Subscription } from 'rxjs';
import { WORK_SOURCES, WorkItem, WorkSource } from './work-item';
import { REASON_MAX, WorkListComponent } from './work-list.component';
import { MANY_MAX, WorkService } from './work.service';

/** The most the page asks for when it shows every source together. */
const EVERYTHING = 200;

/**
 * "My work": everything that waits for the signed-in person in one list, the
 * most pressing first, or one source at a time (`?show=approvals`). Approvals
 * can be ticked and decided together.
 */
@Component({
  selector: 'xrm-my-work-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LocalNumberPipe, MessageComponent, ModalComponent, PageHeaderComponent, RouterLink, TranslatePipe, WorkListComponent],
  templateUrl: './my-work-page.component.html',
  styles: `
    .work-card { padding: 0; }
    .work-card > base-message { display: block; padding: 1rem; }
    .work-more { margin: 0; padding: .75rem 1rem; border-block-start: 1px solid var(--color-line); }
  `,
})
export class MyWorkPageComponent {
  private readonly work = inject(WorkService);
  private readonly menu = inject(MenuService);
  private readonly router = inject(Router);
  private readonly lang = inject(LangService);

  /** The source shown alone, from the address; anything else shows them all. */
  readonly show = input<string>();

  readonly source = computed<WorkSource | null>(() => WORK_SOURCES.find(source => source === this.show()) ?? null);
  readonly items = signal<WorkItem[]>([]);
  readonly counts = signal<Readonly<Record<string, number>>>({});
  readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  readonly more = signal<string | null>(null);
  readonly loadingMore = signal(false);

  readonly total = computed(() => Object.values(this.counts()).reduce((sum, count) => sum + count, 0));
  /** The sources that hold something, and the one that is open. */
  readonly sources = computed(() => WORK_SOURCES
    .map(source => ({ source, count: this.counts()[source] ?? 0 }))
    .filter(({ source, count }) => count > 0 || source === this.source()));
  /** Whether this person may note a new activity. */
  readonly mayAdd = computed(() => this.menu.creatable().some(group => group.kinds.some(kind => kind.entity === 'activity')));
  /** More wait than the page asked for. */
  readonly cut = computed(() => !this.source() && this.total() > this.items().length);

  /** Requests ticked to be decided together. */
  readonly picked = signal<ReadonlySet<string>>(new Set());
  readonly emptySet: ReadonlySet<string> = new Set();
  readonly deciding = signal(false);
  readonly askReason = signal(false);
  readonly reason = signal('');
  readonly reasonMax = REASON_MAX;
  /** Why a request of the last joint decision still waits, by id. */
  readonly problems = signal<Readonly<Record<string, string>>>({});
  readonly notice = signal('');
  readonly failed = signal('');

  private request: Subscription | null = null;

  constructor() {
    effect(() => {
      this.source();
      untracked(() => this.load());
    });
  }

  load(): void {
    const source = this.source();
    this.request?.unsubscribe();
    this.state.set('loading');
    this.more.set(null);
    this.picked.set(new Set());
    this.problems.set({});
    this.request = this.work.overview(source ? 1 : EVERYTHING).subscribe({
      next: overview => {
        this.counts.set(overview.counts);
        if (source) this.loadSource(source);
        else this.put(overview.items);
      },
      error: () => this.state.set('error'),
    });
  }

  loadMore(): void {
    const source = this.source();
    const cursor = this.more();
    if (!source || !cursor || this.loadingMore()) return;
    this.loadingMore.set(true);
    this.request = this.work.list(source, cursor).subscribe({
      next: page => {
        this.items.update(items => [...items, ...page.items]);
        this.more.set(page.next_cursor ?? null);
        this.loadingMore.set(false);
      },
      error: () => this.loadingMore.set(false),
    });
  }

  choose(source: WorkSource | null): void {
    void this.router.navigate(['/xrm/my-work'], { queryParams: { show: source }, replaceUrl: true });
  }

  /** Decides every ticked request the same way; the ones that need more than that stay, with the reason. */
  decidePicked(decision: 'approve' | 'reject'): void {
    const picked = this.items().filter(item => this.picked().has(item.record_id)).slice(0, MANY_MAX);
    if (!picked.length || this.deciding()) return;
    this.askReason.set(false);
    this.deciding.set(true);
    this.notice.set('');
    this.failed.set('');
    this.work.decideMany(picked, decision, this.reason()).subscribe({
      next: ({ results }) => {
        this.deciding.set(false);
        const left = results.filter(result => result.status === 'skipped' || result.status === 'failed');
        this.problems.set(Object.fromEntries(left.map(result =>
          [result.id, this.lang.translate(result.status === 'skipped' ? 'work.decideAlone' : 'work.failed')])));
        const waiting = new Set(left.map(result => result.id));
        for (const item of picked) if (!waiting.has(item.record_id)) this.dropped(item);
        this.picked.set(new Set());
        this.notice.set(this.lang.translate('work.decidedMany', { done: results.length - left.length, count: results.length }));
      },
      error: (error: ApiError) => {
        this.deciding.set(false);
        this.failed.set(this.lang.errorText(error));
      },
    });
  }

  askToDecline(): void {
    this.reason.set('');
    this.askReason.set(true);
  }

  /** An item that was dealt with leaves the list and its source's number. */
  dropped(item: WorkItem): void {
    this.items.update(items => items.filter(i => i.record_id !== item.record_id));
    this.counts.update(counts => ({ ...counts, [item.provider]: Math.max(0, (counts[item.provider] ?? 1) - 1) }));
  }

  private loadSource(source: WorkSource): void {
    this.request = this.work.list(source).subscribe({
      next: page => {
        this.more.set(page.next_cursor ?? null);
        this.put(page.items);
      },
      error: () => this.state.set('error'),
    });
  }

  private put(items: WorkItem[]): void {
    this.items.set(items);
    this.state.set('ready');
  }
}
