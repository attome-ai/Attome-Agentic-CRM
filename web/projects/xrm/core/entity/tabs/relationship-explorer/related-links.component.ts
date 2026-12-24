import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import type { RelationshipSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { LinkedListComponent, LinkedRecord } from '@attome/xrm/core/entity/pickers';
import { PERSON } from '@attome/xrm/core/shipped-names';
import { Observable, finalize, forkJoin } from 'rxjs';

/** Most linked records read at once. */
const LIMIT = 200;

/**
 * One many-to-many relationship of the record on the page (D-455): what is
 * linked, and adding to it and taking out of it. The links are no records of
 * their own; `/api/v1/{entity}/{id}/related/{relationship}` holds them.
 */
@Component({
  selector: 'xrm-related-links',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LinkedListComponent, TranslatePipe],
  template: `
    <xrm-linked-list [entity]="relationship().other_entity" [links]="links()" [addLabel]="'relationshipExplorer.link' | translate"
                     [emptyText]="'relationshipExplorer.noLinks' | translate" [editable]="editable()" [people]="people()" [busy]="busy()"
                     [problem]="problem()" [(adding)]="adding" (add)="add($event)" (remove)="remove($event)" />
  `,
})
export class RelatedLinksComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();
  readonly relationship = input.required<RelationshipSchema>();
  readonly editable = input(true);

  readonly links = signal<LinkedRecord[] | null>(null);
  readonly busy = signal(false);
  readonly problem = signal('');
  readonly adding = signal(false);
  protected readonly people = computed(() => this.relationship().other_entity === PERSON);

  constructor() {
    effect(() => {
      this.entityName(); this.recordId(); this.relationship();
      untracked(() => { this.links.set(null); this.load(); });
    });
  }

  load(): void {
    this.entities.listRelated(this.entityName(), this.recordId(), this.relationship().name, 1, LIMIT).subscribe({
      next: found => this.links.set(found.items.map(record => ({ id: record.id }))),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }

  add(ids: string[]): void {
    this.change(ids.map(id => this.entities.linkRelated(this.entityName(), this.recordId(), this.relationship().name, id)));
  }

  remove(link: LinkedRecord): void {
    this.change([this.entities.unlinkRelated(this.entityName(), this.recordId(), this.relationship().name, link.id)]);
  }

  private change(requests: Observable<void>[]): void {
    this.busy.set(true);
    this.problem.set('');
    forkJoin(requests).pipe(finalize(() => { this.busy.set(false); this.load(); })).subscribe({
      complete: () => this.adding.set(false),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    });
  }
}
