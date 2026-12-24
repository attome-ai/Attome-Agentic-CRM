import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, type MetadataLabel, wordChoices } from '@attome/xrm/core/admin/data';

/** The names of a record type, its fields and its choices in other languages (D-426). */
@Component({
  selector: 'xrm-names-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header">
      <p class="muted">{{ 'recordType.names.hint' | translate }}</p>
      <button type="button" class="btn" data-testid="name-add" (click)="start()"><i class="las la-plus" aria-hidden="true"></i>{{ 'recordType.names.add' | translate }}</button>
    </div>
    <base-data-table [columns]="columns()" [rows]="labels()" [error]="error()" [label]="'recordType.tabs.names' | translate" testId="names" sort="what"
                     [emptyHeading]="'recordType.names.none' | translate" [emptyText]="'recordType.names.noneText' | translate" (retry)="load(entityId())">
      <ng-template [baseRowActions]="labels()" let-label>
        <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
          <button type="button" role="menuitem" class="danger" (click)="remove(label)"><i class="las la-trash" aria-hidden="true"></i>{{ 'recordType.delete' | translate }}</button>
        </base-menu>
      </ng-template>
    </base-data-table>

    <base-modal side [open]="adding()" [heading]="'recordType.names.add' | translate" testId="name-form" (closed)="adding.set(false)">
      <form id="name-form" class="field-stack" (submit)="$event.preventDefault(); add()">
        @if (formError(); as message) {
          <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
        }
        <label class="field">
          <span>{{ 'recordType.names.what' | translate }}</span>
          <select data-testid="name-of" (change)="target.set($any($event.target).value)">
            <option value="" [selected]="!target()">{{ 'recordType.names.itself' | translate }}</option>
            @for (field of fields(); track field.name) { <option [value]="field.name" [selected]="field.name === target()">{{ field.label }}</option> }
          </select>
        </label>
        <label class="field">
          <span>{{ 'recordType.names.language' | translate }}</span>
          <select data-testid="name-language" (change)="locale.set($any($event.target).value)">
            @for (choice of languages(); track choice.value) { <option [value]="choice.value" [selected]="choice.value === locale()">{{ choice.label }}</option> }
          </select>
        </label>
        <label class="field">
          <span>{{ 'recordType.names.shown' | translate }}</span>
          <input type="text" required autocomplete="off" dir="auto" data-testid="name-shown" [value]="shown()" (input)="shown.set($any($event.target).value)" />
        </label>
        <label class="field">
          <span>{{ 'recordType.names.help' | translate }}</span>
          <input type="text" autocomplete="off" dir="auto" [value]="help()" (input)="help.set($any($event.target).value)" />
          <span class="hint">{{ 'recordType.names.helpHint' | translate }}</span>
        </label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="name-form" class="btn-primary" data-testid="name-save" [disabled]="busy() || !shown().trim()">{{ 'recordType.names.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NamesPanelComponent {
  private readonly svc = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);

  readonly entityId = input.required<string>();
  /** The record type's API name, which every label's reference starts with. */
  readonly entity = input.required<string>();
  readonly fields = input<readonly { name: string; label: string }[]>([]);

  readonly labels = signal<MetadataLabel[] | null>(null);
  readonly error = signal<string | null>(null);

  readonly adding = signal(false);
  /** The field to name; `''` for the record type itself. */
  readonly target = signal('');
  readonly locale = signal('ar');
  readonly shown = signal('');
  readonly help = signal('');
  readonly busy = signal(false);
  readonly formError = signal<string | null>(null);

  readonly languages = computed(() => wordChoices('locale', this.lang.current()));
  readonly columns = computed<DataColumn<MetadataLabel>[]>(() => [
    { key: 'what', label: this.lang.translate('recordType.names.what'), value: label => this.whatOf(label) },
    { key: 'locale', label: this.lang.translate('recordType.names.language'), value: label => this.languages().find(one => one.value === label.locale)?.label ?? label.locale },
    { key: 'display_name', label: this.lang.translate('recordType.names.shown'), note: label => label.description },
  ]);

  constructor() {
    effect(() => {
      const id = this.entityId();
      untracked(() => this.load(id));
    });
  }

  load(id: string): void {
    this.error.set(null);
    this.svc.listLabels(id).subscribe({
      next: labels => this.labels.set(labels),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** What a label names: the record type, one of its fields, or a choice of one. */
  whatOf(label: MetadataLabel): string {
    if (label.object_kind === 'entity') return this.lang.translate('recordType.names.itself');
    const [field, ...choice] = label.object_ref.slice(this.entity().length + 1).split('.');
    const name = this.fields().find(one => one.name === field)?.label ?? field;
    return label.object_kind === 'attribute' ? name : `${name}: ${choice.join('.')}`;
  }

  start(): void {
    this.target.set('');
    this.locale.set('ar');
    this.shown.set('');
    this.help.set('');
    this.formError.set(null);
    this.adding.set(true);
  }

  add(): void {
    const shown = this.shown().trim();
    if (!shown || this.busy()) return;
    const field = this.target();
    this.busy.set(true);
    this.formError.set(null);
    this.svc.createLabel(this.entityId(), {
      ...(field ? { object_kind: 'attribute', attribute_logicalname: field } : { object_kind: 'entity' }),
      locale: this.locale(), display_name: shown, description: this.help().trim() || null,
    }).subscribe({
      next: label => { this.busy.set(false); this.adding.set(false); this.labels.update(all => [...(all ?? []), label]); },
      error: (e: ApiError) => { this.busy.set(false); this.formError.set(this.lang.errorText(e)); },
    });
  }

  async remove(label: MetadataLabel): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('recordType.names.deleteAsk', { name: label.display_name }),
      message: this.lang.translate('recordType.names.deleteText'),
      confirmText: this.lang.translate('recordType.delete'),
      variant: 'danger',
    });
    if (!sure) return;
    this.svc.deleteLabel(this.entityId(), label.id).subscribe({
      next: () => this.labels.update(all => all?.filter(one => one.id !== label.id) ?? null),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
