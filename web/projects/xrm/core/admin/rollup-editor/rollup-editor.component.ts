import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import type { EntitySchema } from '@attome/xrm';
import { AdminService, apiName, isApiName } from '@attome/xrm/core/admin/data';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { QueryService } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

export type RollupFunction = 'count' | 'distinct_count' | 'sum' | 'avg' | 'min' | 'max' | 'first' | 'last';
export const ROLLUP_FUNCTIONS: RollupFunction[] = ['count', 'distinct_count', 'sum', 'avg', 'min', 'max', 'first', 'last'];
/** Parents one backfill run fills (`attome_records::rollup_heal::BACKFILL_BATCH`). */
export const BACKFILL_BATCH = 1000;

const NUMERIC = ['number', 'currency'];
const ORDERED = ['number', 'currency', 'date', 'date_time'];
const DISTINCT = ['text', 'number', 'currency', 'date', 'date_time', 'bool', 'choice', 'lookup', 'icon', 'color'];

/** Whether `fn` can aggregate a field of `fieldType` (the server's `fits`). Pure. */
export function fits(fn: RollupFunction, fieldType: string): boolean {
  if (fn === 'count') return true;
  if (fn === 'distinct_count') return DISTINCT.includes(fieldType);
  if (fn === 'sum' || fn === 'avg') return NUMERIC.includes(fieldType);
  return ORDERED.includes(fieldType);
}

/** The result type the server requires (`expected_result_type`). Pure. */
export function resultType(fn: RollupFunction, fieldType: string | null): string {
  if (fn === 'count' || fn === 'distinct_count' || !fieldType) return 'number';
  return fieldType;
}

/** Whether exact mode is allowed: a count or sum with no filter or window. Pure. */
export function exactAllowed(fn: RollupFunction, filter: string, windowDays: number | null): boolean {
  return (fn === 'count' || fn === 'sum') && !filter.trim() && !windowDays;
}

/** How many backfill runs fill `parents`. Pure. */
export function backfillRuns(parents: number): number {
  return Math.max(1, Math.ceil(parents / BACKFILL_BATCH));
}

/** A lookup of another record type that points at this one. */
interface Related { entity: string; via: string; label: string }
/** A field of the related record type. */
interface ChildField { name: string; label: string; type: string }

/**
 * A10-T6: adds a total to a record type: what to work out over the records
 * that point at it, which of them count, and how soon it follows a change.
 * One lookup far; a longer path is written through the API. It says how many
 * records it fills, and the server checks the definition again on saving
 * (`POST /api/v1/admin/entities/{id}/fields`).
 */
@Component({
  selector: 'xrm-rollup-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExpressionEditorComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal side [open]="true" [heading]="'rollupEditor.title' | translate" [lead]="'rollupEditor.lead' | translate" testId="rollup-editor" (closed)="cancelled.emit()">
      @if (related()?.length === 0) {
        <p class="notice"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'rollupEditor.nothingRelated' | translate }}</p>
      }
      <form id="rollup-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (error(); as message) {
          <p class="notice" data-tone="danger" role="alert" data-testid="rollup-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
        }
        <label class="field">
          <span>{{ 'rollupEditor.name' | translate }}</span>
          <input type="text" required autocomplete="off" dir="auto" data-testid="rollup-name" [value]="name()" (input)="name.set($any($event.target).value)" />
        </label>
        <label class="field">
          <span>{{ 'rollupEditor.key' | translate }}</span>
          <input type="text" class="mono-input" dir="ltr" required autocomplete="off" spellcheck="false" data-testid="rollup-key" [value]="shownKey()"
                 (input)="key.set($any($event.target).value)" />
          <span class="hint">{{ 'fieldChange.rename.hint' | translate }}</span>
        </label>
        <label class="field">
          <span>{{ 'rollupEditor.related' | translate }}</span>
          <select required data-testid="rollup-related" (change)="setRelated(+$any($event.target).value)">
            <option value="-1" [selected]="picked() < 0">{{ 'rollupEditor.choose' | translate }}</option>
            @for (one of related() ?? []; track $index) { <option [value]="$index" [selected]="$index === picked()">{{ one.label }}</option> }
          </select>
        </label>
        <label class="field">
          <span>{{ 'rollupEditor.function' | translate }}</span>
          <select data-testid="rollup-function" (change)="setFunction($any($event.target).value)">
            @for (f of functions; track f) { <option [value]="f" [selected]="f === fn()">{{ 'rollupEditor.functions.' + f | translate }}</option> }
          </select>
        </label>
        @if (fn() !== 'count') {
          <label class="field">
            <span>{{ 'rollupEditor.field' | translate }}</span>
            <select required data-testid="rollup-field" [disabled]="!fittingFields().length" (change)="field.set($any($event.target).value)">
              <option value="" [selected]="!field()">{{ 'rollupEditor.choose' | translate }}</option>
              @for (f of fittingFields(); track f.name) { <option [value]="f.name" [selected]="f.name === field()">{{ f.label }}</option> }
            </select>
          </label>
        }
        @if (child(); as entity) {
          <div class="field">
            <span class="field-label">{{ 'rollupEditor.filter' | translate }}</span>
            <xrm-expression-editor [entity]="entity" [(value)]="filter" [preview]="false" [rows]="2" [label]="'rollupEditor.filter' | translate" [placeholder]="'rollupEditor.filterHint' | translate" />
          </div>
        }
        <label class="field">
          <span>{{ 'rollupEditor.windowDays' | translate }}</span>
          <input type="number" min="1" max="3660" data-testid="rollup-window" [value]="windowDays() ?? ''" (input)="setWindow($any($event.target).value)" />
          <span class="hint">{{ 'rollupEditor.windowHint' | translate }}</span>
        </label>
        @if (windowDays()) {
          <label class="field">
            <span>{{ 'rollupEditor.windowField' | translate }}</span>
            <select required data-testid="rollup-window-field" (change)="windowField.set($any($event.target).value)">
              <option value="" [selected]="!windowField()">{{ 'rollupEditor.choose' | translate }}</option>
              @for (f of dateFields(); track f.name) { <option [value]="f.name" [selected]="f.name === windowField()">{{ f.label }}</option> }
            </select>
          </label>
        }
        <label class="field">
          <span>{{ 'rollupEditor.mode' | translate }}</span>
          <select data-testid="rollup-mode" (change)="mode.set($any($event.target).value)">
            <option value="fast" [selected]="mode() === 'fast'">{{ 'rollupEditor.fast' | translate }}</option>
            <option value="exact" [selected]="mode() === 'exact'" [disabled]="!canBeExact()">{{ 'rollupEditor.exact' | translate }}</option>
          </select>
        </label>
        @if (parents() !== null) {
          <p class="hint" data-testid="rollup-impact">{{ 'rollupEditor.impact' | translate: { parents: format.number(parents()!), runs: format.number(runs()) } }}</p>
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="cancelled.emit()">{{ 'rollupEditor.cancel' | translate }}</button>
        <button type="submit" form="rollup-form" class="btn-primary" data-testid="rollup-save" [disabled]="!ready() || saving()">{{ 'rollupEditor.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class RollupEditorComponent {
  private readonly admin = inject(AdminService);
  private readonly sdk = inject(SdkService);
  private readonly query = inject(QueryService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  protected readonly format = inject(LocalFormat);

  /** The record type's id, for the save route. */
  readonly entityId = input.required<string>();
  /** The record type's API name. */
  readonly entity = input.required<string>();
  /** The API name of the field that was added. */
  readonly saved = output<string>();
  readonly cancelled = output<void>();

  protected readonly functions = ROLLUP_FUNCTIONS;
  readonly name = signal('');
  /** What the person typed as the API name; `null` while the suggested one stands. */
  readonly key = signal<string | null>(null);
  readonly fn = signal<RollupFunction>('sum');
  readonly related = signal<Related[] | null>(null);
  /** Which of `related`; -1 for none yet. */
  readonly picked = signal(-1);
  readonly field = signal('');
  readonly filter = signal('');
  readonly windowDays = signal<number | null>(null);
  readonly windowField = signal('');
  readonly mode = signal<'fast' | 'exact'>('fast');
  readonly childFields = signal<ChildField[]>([]);
  readonly parents = signal<number | null>(null);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  readonly shownKey = computed(() => this.key() ?? apiName(this.name()));
  readonly link = computed(() => this.related()?.[this.picked()] ?? null);
  readonly child = computed(() => this.link()?.entity ?? '');
  readonly fittingFields = computed(() => this.childFields().filter(f => fits(this.fn(), f.type)));
  readonly dateFields = computed(() => this.childFields().filter(f => f.type === 'date' || f.type === 'date_time'));
  readonly canBeExact = computed(() => exactAllowed(this.fn(), this.filter(), this.windowDays()));
  readonly runs = computed(() => backfillRuns(this.parents() ?? 0));
  readonly ready = computed(() =>
    !!this.name().trim() && isApiName(this.shownKey().trim()) && !!this.link()
    && (this.fn() === 'count' || !!this.field())
    && (!this.windowDays() || !!this.windowField()));

  constructor() {
    effect(() => {
      const id = this.entityId();
      const entity = this.entity();
      untracked(() => {
        this.admin.getEntity(id).subscribe({
          next: type => {
            const links = type.referenced_by.filter(one => one.entity !== entity);
            const times = (name: string) => links.filter(one => one.entity === name).length;
            this.related.set(links.map(one => {
              const label = this.names.label(one.entity);
              return { entity: one.entity, via: one.attribute, label: times(one.entity) > 1 ? `${label} (${one.attribute_name})` : label };
            }));
          },
          error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
        });
        // How many records it has to fill.
        this.query.execute({ entity, page: 1, page_size: 1, include_total: true }).subscribe({
          next: res => this.parents.set(res.data.total ?? res.data.records.length),
          error: () => this.parents.set(null),
        });
      });
    });
    effect(() => {
      if (!this.canBeExact() && this.mode() === 'exact') untracked(() => this.mode.set('fast'));
    });
  }

  setFunction(value: string): void {
    this.fn.set(value as RollupFunction);
    if (!this.fittingFields().some(f => f.name === this.field())) this.field.set('');
  }

  setWindow(value: string): void {
    const n = Number(value);
    this.windowDays.set(value && Number.isFinite(n) && n > 0 ? Math.floor(n) : null);
  }

  setRelated(index: number): void {
    const before = this.child();
    this.picked.set(index);
    const entity = this.child();
    if (entity === before) return;
    this.field.set('');
    this.filter.set('');
    this.windowField.set('');
    this.childFields.set([]);
    if (!entity) return;
    this.sdk.get<EntitySchema>(`/api/v1/schema/${encodeURIComponent(entity)}`).subscribe({
      next: schema => this.childFields.set((schema.fields ?? []).map(f => ({
        name: f.name,
        label: f.display_name || f.name,
        type: f.field_type === 'formula' ? ((f.options as { result_type?: string } | null)?.result_type ?? 'text') : f.field_type,
      }))),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  /** The `options` the field is saved with. */
  options(): Record<string, unknown> {
    const link = this.link();
    const field = this.fn() === 'count' ? null : this.field();
    const type = field ? this.childFields().find(f => f.name === field)?.type ?? null : null;
    const options: Record<string, unknown> = {
      function: this.fn(),
      path: [{ entity: link?.entity, via: link?.via }],
      mode: this.mode(),
      result_type: resultType(this.fn(), type),
    };
    if (field) options['attribute'] = field;
    if (this.filter().trim()) options['filter'] = this.filter().trim();
    if (this.windowDays()) options['window'] = { days: this.windowDays(), date_attribute: this.windowField() };
    return options;
  }

  save(): void {
    if (!this.ready() || this.saving()) return;
    const logicalname = this.shownKey().trim();
    this.saving.set(true);
    this.error.set(null);
    this.admin.createAttribute(this.entityId(), {
      logicalname, name: this.name().trim(), field_type: 'rollup', options: this.options(),
    }).subscribe({
      next: () => { this.saving.set(false); this.saved.emit(logicalname); },
      error: (e: ApiError) => { this.saving.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
