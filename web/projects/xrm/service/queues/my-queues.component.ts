import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AgoPipe, ApiError, LangService, TranslatePipe } from '@attome/base';
import { MenuComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable, forkJoin } from 'rxjs';

import {
  BulkOutcome, MyQueuesService, QueueItemRow, QueueRef, STARTER_SETS, StarterSetKey, groupByQueue, missingStarters,
} from './my-queues.service';

/**
 * G4-T3: my queues (`service/queues`): the open work of the queues I may see,
 * a card per queue, or one queue alone (`?queue=<id>`). What can be done with
 * chosen items (take, put back, move, G4-T2) shows once something is chosen.
 * Somebody who may add queues can start from a ready-made set.
 */
@Component({
  selector: 'xrm-my-queues',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MenuComponent, MessageComponent, PageHeaderComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  templateUrl: './my-queues.component.html',
})
export class MyQueuesComponent {
  private readonly service = inject(MyQueuesService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly router = inject(Router);

  /** The queue to show alone. */
  readonly queue = input<string | undefined>(undefined);

  /** `null` until they were fetched once. */
  readonly queues = signal<QueueRef[] | null>(null);
  readonly items = signal<QueueItemRow[]>([]);
  readonly error = signal('');
  readonly refused = signal('');
  readonly busy = signal(false);
  readonly outcome = signal<BulkOutcome | null>(null);
  readonly mayAdd = signal(false);
  readonly only = linkedSignal(() => this.queue() ?? '');
  readonly selected = linkedSignal<string, ReadonlySet<string>>({ source: this.only, computation: () => new Set() });
  readonly target = signal('');

  readonly groups = computed(() => {
    const only = this.only();
    return groupByQueue((this.queues() ?? []).filter(q => !only || q.id === only), this.items());
  });
  readonly selectedCount = computed(() => this.selected().size);
  readonly starterKeys = Object.keys(STARTER_SETS) as StarterSetKey[];
  protected readonly person = PERSON;
  protected readonly formOf = entityFormRoute;

  constructor() {
    this.load();
    this.service.allowedActions().subscribe({ next: allowed => this.mayAdd.set(actionAllowed(allowed, 'create')), error: () => this.mayAdd.set(false) });
  }

  load(): void {
    this.error.set('');
    forkJoin({ queues: this.service.queues(), items: this.service.openItems() }).subscribe({
      next: ({ queues, items }) => {
        const open = new Set(items.map(i => i.id));
        this.queues.set(queues);
        this.items.set(items);
        this.selected.update(ids => new Set([...ids].filter(id => open.has(id))));
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** Shows one queue, or all of them, and keeps that in the address. */
  show(queue: string): void {
    this.only.set(queue);
    void this.router.navigate([], { queryParams: { queue: queue || null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  openIn(queue: string): number {
    return this.items().filter(i => i.queue_ref === queue).length;
  }

  isSelected(id: string): boolean {
    return this.selected().has(id);
  }

  toggle(id: string): void {
    this.selected.update(ids => new Set(ids.has(id) ? [...ids].filter(x => x !== id) : [...ids, id]));
  }

  toggleGroup(items: readonly QueueItemRow[]): void {
    const all = this.groupChecked(items);
    const ids = new Set(items.map(i => i.id));
    this.selected.update(chosen => new Set(all ? [...chosen].filter(id => !ids.has(id)) : [...chosen, ...ids]));
  }

  groupChecked(items: readonly QueueItemRow[]): boolean {
    return items.length > 0 && items.every(i => this.selected().has(i.id));
  }

  clear(): void {
    this.selected.set(new Set());
  }

  pickSelected(): void {
    this.run(id => this.service.pick(id));
  }

  releaseSelected(): void {
    this.run(id => this.service.release(id));
  }

  transferSelected(): void {
    const to = this.target();
    if (to) this.run(id => this.service.transfer(id, to));
  }

  addStarters(key: StarterSetKey): void {
    this.busy.set(true);
    this.refused.set('');
    this.service.createStarters(missingStarters(key, this.queues() ?? []), this.lang.current()).subscribe({
      next: () => { this.busy.set(false); this.load(); },
      error: (e: ApiError) => { this.busy.set(false); this.refused.set(this.lang.errorText(e)); },
    });
  }

  /** What an item is called to somebody who only hears it. */
  nameOf(item: QueueItemRow): string {
    return this.names.record(item.record_entity, item.record_id) ?? '';
  }

  private run(act: (id: string) => Observable<unknown>): void {
    const ids = [...this.selected()];
    if (!ids.length || this.busy()) return;
    this.busy.set(true);
    this.outcome.set(null);
    this.refused.set('');
    this.service.bulk(ids, act).subscribe(outcome => {
      this.busy.set(false);
      this.outcome.set(outcome);
      this.clear();
      this.target.set('');
      this.load();
    });
  }
}
