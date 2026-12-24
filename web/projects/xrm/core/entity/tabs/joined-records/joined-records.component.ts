import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService } from '@attome/base';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { EntityService } from '@attome/xrm/core/entity/data';
import { LinkedListComponent, LinkedRecord } from '@attome/xrm/core/entity/pickers';
import { PERSON } from '@attome/xrm/core/shipped-names';
import { Observable, catchError, finalize, forkJoin, map, of } from 'rxjs';

/** Most links read at once. */
const LIMIT = 200;

/**
 * Records linked to this one through a record type of its own (`user_account_mm_team`
 * holds which person is in which team): each link is a record that is created and
 * deleted. `own` is the link's field for the record on the page, `other` the one
 * for the linked record.
 */
@Component({
  selector: 'xrm-joined-records',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LinkedListComponent],
  template: `
    <xrm-linked-list [entity]="entity()" [links]="links()" [addLabel]="addLabel()" [emptyText]="emptyText()" [editable]="editable()" [people]="people()"
                     [busy]="busy()" [problem]="problem()" [(adding)]="adding" (add)="add($event)" (remove)="remove($event)" />
  `,
})
export class JoinedRecordsComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);

  readonly through = input.required<string>();
  readonly own = input.required<string>();
  readonly recordId = input.required<string>();
  readonly other = input.required<string>();
  readonly entity = input.required<string>();
  readonly addLabel = input.required<string>();
  readonly emptyText = input.required<string>();
  /** After some were added or taken out. */
  readonly changed = output();

  readonly links = signal<LinkedRecord[] | null>(null);
  readonly busy = signal(false);
  readonly problem = signal('');
  readonly adding = signal(false);
  protected readonly editable = signal(false);
  protected readonly people = computed(() => this.entity() === PERSON);

  constructor() {
    effect(() => {
      this.through(); this.own(); this.recordId();
      untracked(() => { this.links.set(null); this.load(); });
    });
    effect(onCleanup => {
      const asked = this.entities.getSchema(this.through()).pipe(map(schema => actionAllowed(schema.allowed_actions, 'create')), catchError(() => of(false)))
        .subscribe(may => this.editable.set(may));
      onCleanup(() => asked.unsubscribe());
    });
  }

  load(): void {
    this.entities.list(this.through(), { filters: [{ field: this.own(), op: 'eq', value: this.recordId() }], limit: LIMIT }).subscribe({
      next: found => this.links.set(found.data
        .map(link => ({ id: String(link.data[this.other()] ?? ''), link: link.id })).filter(link => link.id)),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }

  add(ids: string[]): void {
    this.change(ids.map(id => this.entities.create(this.through(), { [this.own()]: this.recordId(), [this.other()]: id })), () => this.adding.set(false));
  }

  remove(link: LinkedRecord): void {
    if (link.link) this.change([this.entities.delete(this.through(), link.link)]);
  }

  private change(requests: Observable<unknown>[], done?: () => void): void {
    this.busy.set(true);
    this.problem.set('');
    forkJoin(requests).pipe(finalize(() => { this.busy.set(false); this.load(); })).subscribe({
      next: () => { done?.(); this.changed.emit(); },
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }
}
