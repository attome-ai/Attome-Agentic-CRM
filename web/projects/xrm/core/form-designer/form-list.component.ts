import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService } from '@attome/xrm/core/admin/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { layerName } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { ModelService, type ObjectSummary } from '@attome/xrm/model';

/** A12-T3: the forms made in the designer, at `/xrm/admin/forms`: whose records each is for, and whether it is published. */
@Component({
  selector: 'xrm-form-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe, TypePickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'formDesigner.list.title' | translate" [lead]="'formDesigner.list.lead' | translate">
        @if (forms()?.length) { <button type="button" class="btn btn-primary" data-testid="new-form" (click)="ask()"><i class="las la-plus" aria-hidden="true"></i>{{ 'formDesigner.list.new' | translate }}</button> }
      </base-page-header>

      <base-data-table [columns]="columns()" [rows]="forms()" [error]="error()" sort="entity" [label]="'formDesigner.list.title' | translate" testId="forms"
                       [emptyHeading]="'formDesigner.list.none' | translate" [emptyText]="'formDesigner.list.noneText' | translate" (retry)="load()">
        <button emptyAction type="button" class="btn btn-primary" data-testid="new-form" (click)="ask()">{{ 'formDesigner.list.new' | translate }}</button>
        <ng-template [baseRowActions]="forms()" let-row>
          <base-menu [label]="'ui.actions' | translate" icon="las la-ellipsis-h" iconOnly buttonClass="icon-btn">
            <a role="menuitem" [routerLink]="['/xrm/admin/forms', row.id, 'design']"><i class="las la-pen" aria-hidden="true"></i>{{ 'queryPages.open' | translate }}</a>
            <a role="menuitem" routerLink="/xrm/model/explorer" [queryParams]="{ kind: 'form', id: row.id }"><i class="las la-history" aria-hidden="true"></i>{{ 'formDesigner.list.history' | translate }}</a>
          </base-menu>
        </ng-template>
      </base-data-table>
    </section>

    <base-modal [open]="asking()" [heading]="'formDesigner.list.new' | translate" (closed)="asking.set(false)">
      <form id="new-form" class="field-stack" (submit)="$event.preventDefault(); start()">
        <div class="field"><label for="new-form-type">{{ 'formDesigner.list.whichType' | translate }}</label>
          <xrm-type-picker required by="id" inputId="new-form-type" testId="new-form-type" [value]="type()" (valueChange)="type.set($event)" /></div>
        @if (hasOwn()) {
          <label class="field"><span>{{ 'formDesigner.name' | translate }}</span>
            <input type="text" required dir="auto" maxlength="100" autocomplete="off" data-testid="new-form-name" [value]="name()" (input)="name.set($any($event.target).value)" />
            @if (taken()) { <span class="field-error">{{ 'canvas.nameTaken' | translate }}</span> }
            @else { <span class="hint">{{ 'formDesigner.list.hasOwn' | translate }}</span> }
          </label>
        }
      </form>
      <button modalActions type="button" class="btn" (click)="asking.set(false)">{{ 'work.keep' | translate }}</button>
      <button modalActions type="submit" class="btn btn-primary" form="new-form" data-testid="new-form-start" [disabled]="!ready()">{{ 'formDesigner.list.start' | translate }}</button>
    </base-modal>
  `,
})
export class FormListComponent {
  private readonly model = inject(ModelService);
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly router = inject(Router);

  readonly forms = signal<ObjectSummary[] | null>(null);
  readonly error = signal<string | null>(null);

  readonly columns = computed<DataColumn<ObjectSummary>[]>(() => [
    { key: 'name', label: this.lang.translate('formDesigner.list.form'), value: row => this.nameOf(row), link: row => ['/xrm/admin/forms', row.id, 'design'] },
    { key: 'entity', label: this.lang.translate('formDesigner.list.whichType'), choose: this.lang.translate('queryPages.allTypes'), value: row => (row.entity ? this.names.label(row.entity) : '') },
    { key: 'published', label: this.lang.translate('formDesigner.list.state'), kind: 'status', value: row => (row.published ? 'published' : 'draft'),
      note: row => (row.published && row.state === 'draft' ? this.lang.translate('formDesigner.list.waits') : '') },
    { key: 'owner_layer', label: this.lang.translate('queryPages.layer'), choose: this.lang.translate('queryPages.allLayers'), value: row => layerName(this.lang, row.owner_layer), wideOnly: true },
    { key: 'changed_at', label: this.lang.translate('formDesigner.list.changed'), kind: 'ago', wideOnly: true },
  ]);

  constructor() { this.load(); }

  load(): void {
    this.error.set(null);
    this.model.all('form').subscribe({
      next: forms => this.forms.set(forms),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** A record type's own form is named after it (`FormDesignerComponent`). */
  protected nameOf({ name, entity }: ObjectSummary): string {
    return entity && name === entity ? this.lang.translate('formDesigner.formOf', { type: this.names.label(entity) }) : this.names.shipped(name, entity ?? undefined);
  }

  // ── A new one ────────────────────────────────────────────────

  protected readonly asking = signal(false);
  /** Whose records it is for, by the type's id. */
  protected readonly type = signal<string | null>(null);
  protected readonly name = signal('');
  /** The API names of the record types, by id. */
  private readonly types = signal<ReadonlyMap<string, string>>(new Map());
  private readonly inUse = computed(() => new Set((this.forms() ?? []).map(form => form.name)));
  /** Whether the type has the form its records usually open with: another one needs a name of its own. */
  protected readonly hasOwn = computed(() => this.inUse().has(this.types().get(this.type() ?? '') ?? ''));
  protected readonly taken = computed(() => this.inUse().has(this.name().trim()));
  protected readonly ready = computed(() => this.types().has(this.type() ?? '') && (!this.hasOwn() || (!!this.name().trim() && !this.taken())));

  protected ask(): void {
    this.type.set(null);
    this.name.set('');
    this.asking.set(true);
    if (this.types().size) return;
    this.admin.listEntities().subscribe({
      next: all => this.types.set(new Map(all.map(one => [one.id, one.logicalname]))),
      error: (e: ApiError) => { this.asking.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  protected start(): void {
    if (this.ready()) void this.router.navigate(['/xrm/admin/forms/new/design'], { queryParams: { entity: this.type(), ...(this.hasOwn() ? { called: this.name().trim() } : {}) } });
  }
}
