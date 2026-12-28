import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, ScreenService, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import type { AvailableView, ViewKind } from '@attome/xrm/core/query/data';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { ConditionWords } from './condition-words';
import { FilterPanelComponent } from './filter-panel.component';
import { ListQuery } from './list-query';
import { OwnViews } from './own-views';

/** Milliseconds a person may pause between two letters. */
const TYPING = 300;
/** The ways that draw records one by one, and so can leave columns out. */
const HAS_COLUMNS: ReadonlySet<ViewKind> = new Set<ViewKind>(['list', 'kanban']);

/**
 * The one row above any list: which view, how it is drawn, a search, the
 * conditions and the columns. Below it stands what the list is narrowed by,
 * each with a cross. It is the same for a table, a board and a calendar.
 */
@Component({
  selector: 'xrm-list-toolbar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FilterPanelComponent, MenuComponent, RouterLink, ShippedNamePipe, TranslatePipe],
  providers: [OwnViews],
  template: `
    @let entity = query().entity();
    @let plural = query().schema()?.plural_name;
    <div class="filter-bar">
      @if (query().view(); as view) {
        <base-menu class="views" align="start" testId="view-picker" [label]="view.name | shippedName: entity : plural" [icon]="view.icon || 'las la-list'">
          @for (group of groups(); track group.key) {
            @if (groups().length > 1) { <p class="menu-title">{{ 'recordList.view.' + group.key | translate }}</p> }
            @for (each of group.views; track each.id) {
              <button type="button" role="menuitemradio" [attr.aria-checked]="each.id === view.id" [attr.data-view]="each.id" (click)="query().choose(each.id)">
                <i [class]="each.icon || 'las la-list'" aria-hidden="true"></i><span dir="auto">{{ each.name | shippedName: entity : plural }}</span>
              </button>
            }
          }
          @if (canKeep() || canShare(view) || query().returned()?.editable) { <div role="separator"></div> }
          @if (canKeep()) {
            <button type="button" role="menuitem" data-testid="view-save" [disabled]="own.busy()" (click)="own.save(query())">
              <i class="las la-plus" aria-hidden="true"></i>{{ 'recordList.view.save' | translate }}
            </button>
          }
          @if (canShare(view)) {
            <button type="button" role="menuitem" data-testid="view-share" [disabled]="own.busy()" (click)="own.share(query())">
              <i class="las la-share-alt" aria-hidden="true"></i>{{ 'recordList.view.share' | translate }}
            </button>
          }
          @if (query().returned()?.editable) {
            <a role="menuitem" data-testid="view-edit" [routerLink]="['/xrm/admin/views', view.id]">
              <i class="las la-pen" aria-hidden="true"></i>{{ 'recordList.view.edit' | translate }}
            </a>
          }
          @if (canShare(view)) {
            <button type="button" role="menuitem" class="danger" data-testid="view-remove" [disabled]="own.busy()" (click)="own.remove(query())">
              <i class="las la-trash" aria-hidden="true"></i>{{ 'recordList.view.remove' | translate }}
            </button>
          }
        </base-menu>
      }
      @if (!phone() && !editing() && ways().length > 1) {
        <div class="seg" role="group" [attr.aria-label]="'recordList.showAs' | translate">
          @for (way of ways(); track way) {
            <button type="button" [attr.data-way]="way" [attr.aria-pressed]="way === now()" (click)="show(way)">{{ 'recordList.as.' + way | translate }}</button>
          }
        </div>
      }
      @if (narrows()) {
        @if (!phone() || looking() || text()) {
          <input type="search" class="search" data-testid="list-search" [value]="text()" [placeholder]="'recordList.search' | translate"
                 [attr.aria-label]="'recordList.search' | translate" (input)="type($event)" (keydown.enter)="$event.preventDefault(); search()" />
        } @else {
          <button type="button" class="icon-btn" [attr.aria-label]="'recordList.search' | translate" (click)="looking.set(true)">
            <i class="las la-search" aria-hidden="true"></i>
          </button>
        }
        <button type="button" class="btn" data-testid="filter-toggle" aria-haspopup="dialog" (click)="filtering.set(true)">
          <i class="las la-filter" aria-hidden="true"></i><span>{{ 'recordList.filter.button' | translate }}</span>
          @if (chips().length; as count) { <span class="count">{{ count }}</span> }
        </button>
        @if (!phone() && picksColumns()) {
          <base-menu testId="column-picker" [label]="'recordList.columns.pick' | translate" icon="las la-columns" iconOnly buttonClass="btn icon-btn">
            @for (column of query().offered(); track column.name) {
              <button type="button" role="menuitemcheckbox" data-keep-open [attr.aria-checked]="isShown(column.name)" (click)="query().toggle(column.name)">
                <span dir="auto">{{ column.label }}</span>
              </button>
            }
          </base-menu>
        }
      }
      <ng-content />
    </div>
    @if (narrows() && (chips().length || query().asked().tag)) {
      <ul class="chip-list" data-testid="list-conditions">
        @for (chip of chips(); track $index) {
          <li class="chip" [attr.data-field]="chip.condition.field">
            <span dir="auto">{{ chip.name }}: <strong>{{ chip.text }}</strong></span>
            <button type="button" class="chip-remove" [attr.aria-label]="'recordList.filter.remove' | translate: { field: chip.name }" (click)="query().drop(chip.condition)">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
        @if (query().asked().tag) {
          <li class="chip" data-tag-filter>
            <span>{{ 'recordList.filter.tagged' | translate }}</span>
            <button type="button" class="chip-remove" [attr.aria-label]="'recordList.filter.untag' | translate" (click)="query().dropTag()">
              <i class="las la-times" aria-hidden="true"></i>
            </button>
          </li>
        }
        <li><button type="button" class="btn-link" data-testid="filter-clear-all" (click)="query().clear()">{{ 'recordList.filter.clearAll' | translate }}</button></li>
      </ul>
    }
    @defer (when filtering()) {
      <xrm-filter-panel [query]="query()" [open]="filtering()" (closed)="filtering.set(false)" />
    }
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    .filter-bar { margin: 0; }
    .views { max-inline-size: 22rem; }
    .search { flex: 0 1 17rem; margin-inline-start: auto; }
    .chip-list { align-items: center; }
    .chip strong { font-weight: 700; }
    .chip > :first-child { overflow: hidden; max-inline-size: 24rem; text-overflow: ellipsis; }
    @media (max-width: 720px) {
      .views { flex: 1; max-inline-size: none; min-inline-size: 0; }
      .search { flex: 1 1 100%; order: 1; max-inline-size: none; }
    }
  `,
})
export class ListToolbarComponent {
  private readonly lang = inject(LangService);
  private readonly words = inject(ConditionWords);
  protected readonly own = inject(OwnViews);
  protected readonly phone = inject(ScreenService).phone;

  readonly query = input.required<ListQuery>();
  /** Rows that are being changed stay a table. */
  readonly editing = input(false);

  protected readonly filtering = signal(false);
  /** On a phone the search box waits behind its button. */
  protected readonly looking = signal(false);
  protected readonly text = linkedSignal(() => this.query().asked().search);
  private typing: ReturnType<typeof setTimeout> | undefined;

  /** Those everybody has, those a colleague shares, and the person's own. A phone offers every way of drawing them here. */
  protected readonly groups = computed(() => {
    const views = this.phone() ? this.query().views() ?? [] : this.query().ofThisKind();
    const of = (key: string, belongs: (view: AvailableView) => boolean) => ({ key, views: views.filter(belongs) });
    return [
      of('everyone', view => view.scope === 'system'),
      of('shared', view => view.scope === 'shared'),
      of('mine', view => view.scope === 'personal'),
    ].filter(group => group.views.length);
  });

  /** A table can also stand beside the record that is open. */
  protected readonly ways = computed<readonly (ViewKind | 'split')[]>(() =>
    this.query().kinds().flatMap(kind => (kind === 'list' ? ['list', 'split'] as const : [kind])));
  protected readonly now = computed(() => (this.query().kind() === 'list' && this.query().asked().split ? 'split' : this.query().kind()));
  /** A chart counts by its own question. */
  protected readonly narrows = computed(() => !!this.query().view() && this.query().kind() !== 'chart');
  protected readonly picksColumns = computed(() =>
    HAS_COLUMNS.has(this.query().kind()) && this.now() !== 'split' && this.query().offered().length > 1);

  protected readonly chips = computed(() => {
    const fields = new Map((this.query().schema()?.fields ?? []).map(field => [field.name, field]));
    this.lang.current();
    return this.query().conditions().map(condition => ({ condition, ...this.words.of(condition, fields.get(condition.field)) }));
  });
  /** A tag belongs to the records, not to a view. */
  protected readonly canKeep = computed(() => this.query().kind() === 'list' && !!this.query().returned() && !this.query().asked().tag);

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.typing));
  }

  protected canShare(view: AvailableView): boolean { return view.is_mine && view.scope === 'personal'; }

  protected isShown(name: string): boolean { return this.query().shown().some(column => column.name === name); }

  protected show(way: ViewKind | 'split'): void {
    this.query().showAs(way === 'split' ? 'list' : way, way === 'split');
  }

  protected type(event: Event): void {
    this.text.set((event.target as HTMLInputElement).value);
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.search(), TYPING);
  }

  protected search(): void {
    clearTimeout(this.typing);
    this.query().search(this.text());
  }
}
