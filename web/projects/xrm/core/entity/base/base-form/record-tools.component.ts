import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MenuComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { FavouritesService, type Kept } from '@attome/xrm/core/entity/data';
import { ActionItemsComponent, AssignRecordsComponent, type Outcome } from '@attome/xrm/core/entity/kit';
import { FollowButtonComponent } from '../../follow-button/follow-button.component';
import { RecordCodeComponent } from '../../record-code/record-code.component';
import { SaveAsTemplateComponent } from '../../record-template/save-as-template.component';
import { RemindMeComponent } from '../../reminders/remind-me.component';

type Dialog = 'remind' | 'code' | 'template' | 'assign';

/**
 * The "More" menu at the end of a record's header: everything that can be
 * done with the record beside changing it, delete last. What a form of its
 * own adds comes first, as `<ng-content>`. What came of a choice is said by
 * the page (`said`).
 */
@Component({
  selector: 'xrm-record-tools',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ActionItemsComponent, AssignRecordsComponent, FollowButtonComponent, MenuComponent, RecordCodeComponent, RemindMeComponent,
    SaveAsTemplateComponent, TranslatePipe,
  ],
  template: `
    <base-menu icon="las la-ellipsis-h" iconOnly testId="record-more" [label]="'xrmForm.moreActions' | translate" (opened)="opened.set(true); actions.load()">
      <ng-content />
      @if (opened()) { <xrm-follow-button [entity]="entity()" [recordId]="recordId()" (said)="said.emit($event)" /> }
      <button type="button" role="menuitem" data-testid="record-favourite" (click)="keep()">
        <i class="las la-star" aria-hidden="true"></i>{{ (kept() ? 'shell.dropFavourite' : 'shell.keepFavourite') | translate }}
      </button>
      <button type="button" role="menuitem" data-testid="record-remind" (click)="show('remind')">
        <i class="las la-clock" aria-hidden="true"></i>{{ 'reminders.remindMe' | translate }}
      </button>
      <button type="button" role="menuitem" data-testid="record-code" data-advanced (click)="show('code')">
        <i class="las la-qrcode" aria-hidden="true"></i>{{ 'recordCode.show' | translate }}
      </button>
      @if (copyable()) {
        <button type="button" role="menuitem" data-testid="entity-duplicate" data-advanced [disabled]="busy()" (click)="duplicate.emit()">
          <i class="las la-copy" aria-hidden="true"></i>{{ 'xrmForm.duplicate' | translate }}
        </button>
      }
      @if (administrator()) {
        <button type="button" role="menuitem" data-testid="record-template" data-advanced (click)="show('template')">
          <i class="las la-clone" aria-hidden="true"></i>{{ 'recordTemplates.saveAs' | translate }}
        </button>
        @if (assignable()) {
          <button type="button" role="menuitem" data-testid="record-assign" data-advanced (click)="show('assign')">
            <i class="las la-user-check" aria-hidden="true"></i>{{ 'recordAccess.assign' | translate }}
          </button>
        }
      }
      @if (actions.available().length) { <p class="menu-title">{{ 'actionBar.button' | translate }}</p> }
      <xrm-action-items #actions [entity]="entity()" [recordId]="recordId()" (said)="said.emit($event)" (ran)="changed.emit()" />
      @if (deletable()) {
        <hr role="separator" />
        <button type="button" role="menuitem" class="danger" data-testid="entity-delete" [disabled]="busy()" (click)="remove.emit()">
          <i class="las la-trash" aria-hidden="true"></i>{{ 'xrmForm.delete' | translate }}
        </button>
      }
    </base-menu>

    @defer (when used().has('remind')) {
      <xrm-remind-me [entity]="entity()" [recordId]="recordId()" [open]="dialog() === 'remind'" (closed)="done($event)" />
    }
    @defer (when used().has('code')) {
      <xrm-record-code [entity]="entity()" [recordId]="recordId()" [fields]="fields()" [values]="values()" [open]="dialog() === 'code'" (closed)="done(null)" />
    }
    @defer (when used().has('template')) {
      <xrm-save-as-template [entity]="entity()" [recordId]="recordId()" [open]="dialog() === 'template'" (closed)="done($event)" />
    }
    @defer (when used().has('assign')) {
      <xrm-assign-records [entity]="entity()" [recordIds]="ids()" [open]="dialog() === 'assign'" (closed)="assigned($event)" />
    }
  `,
})
export class RecordToolsComponent {
  private readonly access = inject(AccessService);
  private readonly favourites = inject(FavouritesService);
  private readonly lang = inject(LangService);
  private readonly left = inject(DestroyRef);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly fields = input<readonly FieldSchema[]>([]);
  readonly values = input<Readonly<Record<string, unknown>>>({});
  readonly copyable = input(false);
  readonly assignable = input(false);
  readonly deletable = input(false);
  /** A copy or a delete is on its way. */
  readonly busy = input(false);

  readonly duplicate = output<void>();
  readonly remove = output<void>();
  /** Something may have changed the record: another owner, an action that ran. */
  readonly changed = output<void>();
  /** What came of a choice; null takes the last one away. */
  readonly said = output<Outcome | null>();

  protected readonly opened = signal(false);
  protected readonly administrator = signal(false);
  protected readonly ids = computed(() => [this.recordId()]);
  private readonly self = computed((): Kept => ({ kind: 'record', entity: this.entity(), ref: this.recordId() }));
  protected readonly kept = computed(() => !!this.favourites.holding(this.self()));
  protected readonly dialog = signal<Dialog | null>(null);
  /** The dialogs opened so far: they stay on the page, so that closing one gives the keyboard back to the menu. */
  protected readonly used = signal<ReadonlySet<Dialog>>(new Set());

  constructor() {
    this.access.ready().subscribe(() => this.administrator.set(this.access.hasPrivilege('system.admin')));
  }

  protected async keep(): Promise<void> {
    this.said.emit(null);
    const kept = await this.favourites.toggle(this.self(), null);
    if (kept !== null && !this.left.destroyed) this.said.emit({ tone: 'good', text: this.lang.translate(kept ? 'shell.favouriteAdded' : 'shell.favouriteGone') });
  }

  protected show(dialog: Dialog): void {
    this.said.emit(null);
    this.used.update(all => new Set(all).add(dialog));
    this.dialog.set(dialog);
  }

  protected done(outcome: Outcome | null): void {
    this.dialog.set(null);
    if (outcome) this.said.emit(outcome);
  }

  protected assigned(changed: boolean): void {
    this.dialog.set(null);
    if (changed) this.changed.emit();
  }
}
