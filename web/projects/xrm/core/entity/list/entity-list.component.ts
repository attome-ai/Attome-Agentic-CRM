import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import type { QueryFilter } from '@attome/xrm/core/query/data';
import { ListQuery } from './list-query';
import { ListToolsComponent } from './list-tools.component';
import { RecordTableComponent } from './record-table.component';

/** Milliseconds a person may pause between two letters. */
const TYPING = 300;

/**
 * Records of one type inside another page: the contacts of a company, the
 * lines of an order. It has a search once there is more than one page of
 * them, "Add", and one menu; everything else is on the type's own page, which
 * that menu opens with the same records.
 */
@Component({
  selector: 'attome-metadata-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ListToolsComponent, MessageComponent, RecordTableComponent, TranslatePipe],
  providers: [ListQuery],
  template: `
    @if (query.problem(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="query.load()" /></div>
    } @else {
      <div class="filter-bar">
        @if (searches()) {
          <input type="search" class="search" data-testid="list-search" [value]="query.asked().search" [placeholder]="'recordList.search' | translate"
                 [attr.aria-label]="'recordList.search' | translate" (input)="type($any($event.target).value)" (keydown.enter)="$event.preventDefault()" />
        }
        <span class="end">
          @if (adds()) {
            <button type="button" class="btn" data-testid="list-add" (click)="newClick.emit()">
              <i class="las la-plus" aria-hidden="true"></i>{{ 'recordList.add' | translate }}
            </button>
          }
          <xrm-list-tools embedded [query]="query" [(editing)]="editing" />
        </span>
      </div>
      <xrm-record-table [query]="query" [pageSize]="pageSize()" [canAdd]="adds()" [(editing)]="editing" (add)="newClick.emit()" />
    }
  `,
  styles: `
    :host { display: grid; gap: .75rem; min-inline-size: 0; }
    .filter-bar { margin: 0; }
    .end { display: flex; align-items: center; gap: .5rem; margin-inline-start: auto; }
  `,
})
export class EntityListComponent {
  protected readonly query = inject(ListQuery);

  readonly entityName = input.required<string>();
  /** What always narrows the list: the record whose lines it shows. */
  readonly fixedFilters = input<readonly QueryFilter[]>([]);
  /** The view to start with; the type's usual one when absent. */
  readonly initialViewId = input<string | null>(null);
  readonly pageSize = input(50);
  readonly allowCreate = input(false);
  readonly newClick = output<void>();

  protected readonly editing = signal(false);
  protected readonly adds = computed(() => this.allowCreate() && actionAllowed(this.query.schema()?.allowed_actions, 'create'));
  /** A handful of rows needs no search. */
  protected readonly searches = computed(() => !!this.query.asked().search || (this.query.total() ?? 0) > this.pageSize());
  private typing: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // Before the list opens: inside a record it starts with another view.
    effect(() => this.query.fixed.set(this.fixedFilters()));
    effect(onCleanup => {
      const entity = this.entityName();
      const view = this.initialViewId();
      untracked(() => {
        this.editing.set(false);
        this.query.open(entity, view);
      });
      onCleanup(() => clearTimeout(this.typing));
    });
  }

  refresh(): void { this.query.again(); }

  protected type(text: string): void {
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.query.search(text), TYPING);
  }
}
