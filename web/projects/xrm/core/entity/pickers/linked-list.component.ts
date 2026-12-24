import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, model, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';

import { ChooseRecordsComponent } from './choose-records.component';

/** One record that is linked to the one on the page. */
export interface LinkedRecord {
  /** The record itself. */
  id: string;
  /** Its name, where the page knows it already. */
  name?: string | null;
  /** The link's own record, where there is one. */
  link?: string;
}

/** How many are shown before "Show all", and from how many on they can be searched. */
const FIRST = 20;

/**
 * The records of one type linked to the one on the page, by name, with a button
 * to add some and one on each row to take it out: a team's people, a person's
 * teams. The page links and unlinks; this shows what there is and asks.
 */
@Component({
  selector: 'xrm-linked-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChooseRecordsComponent, RecordNameComponent, TranslatePipe],
  template: `
    @if (problem() && !adding()) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ problem() }}</p>
    }
    @if (editable() || (links()?.length ?? 0) > first) {
      <div class="filter-bar">
        @if ((links()?.length ?? 0) > first) {
          <input #text class="search" type="search" [attr.aria-label]="'ui.search' | translate" [placeholder]="'ui.search' | translate" (input)="wanted.set(text.value)" (keydown.enter)="$event.preventDefault()">
        }
        @if (editable()) {
          <button type="button" class="btn btn-sm" data-testid="linked-add" [disabled]="!links()" (click)="adding.set(true)">
            <i class="las la-plus" aria-hidden="true"></i>{{ addLabel() }}
          </button>
        }
      </div>
    }
    @if (!links()) {
      @if (!problem()) { <p class="muted" role="status">{{ 'ui.loading' | translate }}</p> }
    } @else if (!links()!.length) {
      <p class="muted">{{ emptyText() }}</p>
    } @else {
      <ul class="row-list" data-testid="linked-list">
        @for (one of shown(); track one.id) {
          <li [attr.data-linked]="one.id">
            <span class="row-text"><xrm-record-name [entity]="entity()" [id]="one.id" [name]="one.name" link [avatar]="people()" /></span>
            @if (editable()) {
              <button type="button" class="icon-btn" [disabled]="busy()" [attr.aria-label]="'pickers.remove' | translate: { name: nameOf(one) }" (click)="remove.emit(one)">
                <i class="las la-times" aria-hidden="true"></i>
              </button>
            }
          </li>
        } @empty { <li class="muted">{{ 'ui.nothingFound' | translate }}</li> }
      </ul>
      @if (shown().length < matching().length) {
        <button type="button" class="btn-quiet" (click)="all.set(true)">{{ 'pickers.showAll' | translate: { n: format.number(matching().length) } }}</button>
      }
    }
    <xrm-choose-records [open]="adding()" [entity]="entity()" [heading]="addLabel()" [without]="ids()" [busy]="busy()" [problem]="problem()"
                        (chosen)="add.emit($event)" (closed)="adding.set(false)" />
  `,
  styles: `
    :host { display: block; }
    .row-list { margin-inline: -1rem; }
    .row-text > :first-child { font-weight: 400; }
  `,
})
export class LinkedListComponent {
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  /** What is linked; `null` while it is being read. */
  readonly links = input.required<readonly LinkedRecord[] | null>();
  readonly addLabel = input.required<string>();
  readonly emptyText = input.required<string>();
  readonly editable = input(true, { transform: booleanAttribute });
  readonly people = input(false, { transform: booleanAttribute });
  readonly busy = input(false);
  /** Why reading or changing the links failed. */
  readonly problem = input('');
  /** Whether the window to add some is open; the page closes it once they are added. */
  readonly adding = model(false);
  readonly add = output<string[]>();
  readonly remove = output<LinkedRecord>();

  protected readonly first = FIRST;
  protected readonly wanted = signal('');
  protected readonly all = signal(false);
  protected readonly ids = computed(() => (this.links() ?? []).map(one => one.id));
  protected readonly matching = computed(() => {
    const text = this.wanted().trim().toLocaleLowerCase();
    const links = this.links() ?? [];
    return text ? links.filter(one => this.nameOf(one).toLocaleLowerCase().includes(text)) : links;
  });
  protected readonly shown = computed(() => this.all() ? this.matching() : this.matching().slice(0, FIRST));

  protected nameOf(one: LinkedRecord): string {
    return one.name || this.names.record(this.entity(), one.id) || this.lang.translate('names.record');
  }
}
