import { ChangeDetectionStrategy, Component, Injector, computed, inject, input, output, runInInjectionContext, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityRouteRegistry, SelectionAction } from '@attome/xrm/core/entity/data';
import { ActionBarComponent, AssignButtonComponent, actionAllowed } from '@attome/xrm/core/entity/kit';
import { BulkEditDialogComponent } from './bulk-edit-dialog.component';
import { isInactive } from './list-columns';
import { ListQuery, WHOLE_LIST } from './list-query';
import { MassConfirmDialogComponent, MassRun } from './mass-confirm-dialog.component';
import { RecordRemoval } from './record-removal';
import { BulkTagComponent } from './record-tags/bulk-tag.component';

/** The most records one bulk edit takes (`bulk_edit::MAX_BULK_EDIT_RECORDS`). */
const MOST_EDITED = 500;
/** More than these are deleted as one operation that runs on the server, with its size said first. */
const ONE_BY_ONE = 50;

/** What can be done with the records somebody ticked. It stands under the rows, so ticking one moves nothing. */
@Component({
  selector: 'xrm-selection-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ActionBarComponent, AssignButtonComponent, BulkEditDialogComponent, BulkTagComponent, MassConfirmDialogComponent, MenuComponent, TranslatePipe,
  ],
  template: `
    @let entity = query().entity();
    @let busy = removal.busy();
    <div class="select-bar" role="group" data-testid="selection-bar" [attr.aria-label]="counted()">
      <span class="chosen">
        <strong role="status">{{ counted() }}</strong>
        @if (more(); as total) {
          <button type="button" class="btn-link" data-testid="select-everything" [disabled]="busy" (click)="everything.emit()">
            {{ 'recordList.chosen.everything' | translate: { n: total } }}
          </button>
        }
      </span>
      @if (can('bulk')) {
        <button type="button" class="btn" data-testid="bulk-edit" [disabled]="busy || ids().length > mostEdited" [title]="ids().length > mostEdited ? tooMany(mostEdited) : ''"
                (click)="editing.set(true)">
          <i class="las la-pen" aria-hidden="true"></i>{{ 'recordList.chosen.edit' | translate }}
        </button>
      }
      <xrm-assign-button [entity]="entity" [recordIds]="ids()" [disabled]="busy" (changed)="changed.emit()" />
      <xrm-bulk-tag [entity]="entity" [recordIds]="ids()" [disabled]="busy" (changed)="query().again()" />
      <xrm-action-bar [entity]="entity" [recordIds]="ids()" [disabled]="busy" (ran)="query().again()" />
      @for (action of actions(); track action.key) {
        @let off = busy || !enabled(action);
        @if (action.choices; as choices) {
          <base-menu [label]="action.labelKey | translate" [disabled]="off" [testId]="action.key">
            @for (choice of choices; track choice.key) {
              <button type="button" role="menuitem" [attr.data-choice]="choice.key" (click)="run(action, choice)">{{ choice.labelKey | translate }}</button>
            }
          </base-menu>
        } @else {
          <button type="button" [class]="action.danger ? 'btn btn-danger' : 'btn'" [disabled]="off" [title]="ids().length > (action.most ?? ids().length) ? tooMany(action.most) : ''"
                  [attr.data-testid]="action.key" (click)="run(action)">
            {{ action.labelKey | translate }}
          </button>
        }
      }
      @if (removes()) {
        @if (inactive()) {
          <button type="button" class="btn" data-testid="restore-chosen" [disabled]="busy" (click)="restore()">{{ 'recordList.chosen.restore' | translate }}</button>
          <button type="button" class="btn btn-danger" data-testid="erase-chosen" [disabled]="busy" (click)="erase()">{{ 'recordList.chosen.erase' | translate }}</button>
        } @else {
          <button type="button" class="btn btn-danger" data-testid="delete-chosen" [disabled]="busy" (click)="remove()">
            <i class="las la-trash" aria-hidden="true"></i>{{ 'recordList.chosen.delete' | translate }}
          </button>
        }
      }
      <button type="button" class="icon-btn" data-testid="clear-chosen" [attr.aria-label]="'recordList.chosen.none' | translate" (click)="cleared.emit()">
        <i class="las la-times" aria-hidden="true"></i>
      </button>
    </div>
    @defer (when editing()) {
      <xrm-bulk-edit-dialog [open]="editing()" [entityName]="entity" [recordIds]="ids()" (applied)="edited = true" (closed)="closeEdit()" />
    }
    @defer (when massDelete()) {
      <xrm-mass-confirm-dialog kind="delete" [open]="massDelete()" [entity]="entity" [recordIds]="ids()" (started)="begun($event)" (closed)="massDelete.set(false)" />
    }
  `,
  styles: `
    :host { display: contents; }
    .select-bar { inset-block: auto 0; }
    .chosen { display: flex; flex-wrap: wrap; align-items: baseline; gap: .25rem .75rem; margin-inline-end: auto; }
  `,
})
export class SelectionBarComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly dialogs = inject(DialogService);
  private readonly registry = inject(EntityRouteRegistry);
  private readonly injector = inject(Injector);
  protected readonly removal = inject(RecordRemoval);

  readonly query = input.required<ListQuery>();
  readonly records = input.required<readonly EntityRecord[]>();
  /** Whether every row of the page is ticked, so that the rest of the list may be meant too. */
  readonly wholePage = input(false);

  /** Take every record of the list, not only this page's. */
  readonly everything = output<void>();
  /** The records changed: read the list again, with nothing ticked. */
  readonly changed = output<void>();
  readonly cleared = output<void>();

  protected readonly mostEdited = MOST_EDITED;
  protected readonly editing = signal(false);
  protected readonly massDelete = signal(false);
  protected edited = false;

  protected readonly ids = computed(() => this.records().map(record => record.id));
  protected readonly counted = computed(() => this.say('recordList.chosen.count', this.records().length));
  /** How many the list has, when there are more than ticked and few enough to take. */
  protected readonly more = computed(() => {
    const total = this.query().total() ?? 0;
    return this.wholePage() && total > this.records().length && total <= WHOLE_LIST ? this.format.number(total) : null;
  });

  private readonly special = computed(() => this.registry.get(this.query().entity()));
  /** What only these records can do. One that fits none of them is left out; one that fits some is there, but off. */
  protected readonly actions = computed<SelectionAction[]>(() => {
    const rows = this.rows();
    return (this.special()?.selectionActions ?? []).filter(action => action.isVisible?.(rows) ?? true);
  });
  private readonly rows = computed(() => this.records().map(record => record.data));
  protected readonly removes = computed(() => !this.special()?.hideDeleteAction && this.can('delete'));
  protected readonly inactive = computed(() => this.records().every(isInactive));

  protected can(action: string): boolean { return actionAllowed(this.query().schema()?.allowed_actions, action); }

  protected tooMany(most = 0): string { return this.say('recordList.chosen.tooMany', most); }

  protected enabled(action: SelectionAction): boolean {
    return this.ids().length <= (action.most ?? Infinity) && (action.isEnabled?.(this.rows()) ?? true);
  }

  protected async run(action: SelectionAction, chosen: { key: string; labelKey: string } | null = null): Promise<void> {
    const choice = chosen ? this.lang.translate(chosen.labelKey) : '';
    if (action.confirmKey) {
      const sure = await this.dialogs.confirm({
        title: this.lang.translate(action.labelKey),
        message: this.say(action.confirmKey, this.records().length, choice),
        confirmText: this.lang.translate(action.labelKey),
        variant: action.danger ? 'danger' : 'primary',
      });
      if (!sure) return;
    }
    const done = await this.removal.each(this.ids(), id => runInInjectionContext(this.injector, () => action.run(id, chosen?.key ?? null)));
    if (!done) return;
    if (action.doneKey) this.removal.tell(this.say(action.doneKey, done, choice));
    this.changed.emit();
  }

  protected async remove(): Promise<void> {
    if (this.ids().length > ONE_BY_ONE) this.massDelete.set(true);
    else if (await this.removal.remove(this.query().entity(), this.ids())) this.changed.emit();
  }

  protected async restore(): Promise<void> {
    if (await this.removal.restore(this.query().entity(), this.ids())) this.changed.emit();
  }

  protected async erase(): Promise<void> {
    if (await this.removal.removeForGood(this.query().entity(), this.ids())) this.changed.emit();
  }

  /** A large one runs on; where it stands is on the page of such operations. */
  protected begun(run: MassRun): void {
    this.changed.emit();
    if (run.operation.status !== 'done') void this.router.navigate(['/xrm/admin/jobs/operations']);
  }

  /** The list is read again when the person has read what became of the edit. */
  protected closeEdit(): void {
    this.editing.set(false);
    if (this.edited) this.changed.emit();
    this.edited = false;
  }

  private say(key: string, count: number, choice = ''): string { return this.lang.translate(key, { count, n: this.format.number(count), choice }); }
}
