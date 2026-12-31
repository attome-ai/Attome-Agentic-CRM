import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { type ApiError, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { EntityRecordResponse, XrmFormTabDef } from '@attome/xrm/core/entity';
import { catchError, from, map, mergeMap, of, toArray } from 'rxjs';

/** One model as the provider names it (`attome_ai::provider_models::DiscoveredModel`). */
interface DiscoveredModel {
  id: string;
  display_name: string | null;
}

/**
 * A company or server that offers models (`ai_provider`). Two parts are no
 * fields of the record:
 *
 * - **The key.** As a field any query could read it. It is written through a
 *   route of its own, stored encrypted and never given back: the form can say
 *   that there is one, not which. "Save" stores it too, after the record, so a
 *   new provider has an id to attach it to.
 * - **Its models.** The provider is asked what it offers; the person ticks the
 *   ones wanted, and each becomes an `ai_model` that waits for approval.
 */
@Component({
  selector: 'attome-ai-provider-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, FormSectionComponent, ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-provider-form.component.html',
})
export class AiProviderFormComponent extends EngineFormBase {
  private readonly sdk = inject(SdkService);
  protected readonly format = inject(LocalFormat);
  private readonly lifetime = inject(DestroyRef);

  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [{ id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' }, ...recordTabDefs(this.name(), say)];
  }

  // ── The key ───────────────────────────────────────────────────────────────

  readonly apiKey = signal('');
  readonly savingKey = signal(false);
  readonly keyError = signal<string | null>(null);
  /** When a key was stored from this page. */
  readonly keySavedAt = signal<string | null>(null);

  /** Whether there is a key: the record names where it is kept, which is all anybody gets to know. */
  readonly keyConfigured = computed(() => {
    const value = this.record?.data?.['credential_ref'];
    return typeof value === 'string' && value.trim().length > 0;
  });

  /** A typed key is something to save too, also when nothing else was changed. */
  override readonly canSave = computed(() => !this.saving() && !this.viewOnly() && (!this.isEdit() || this.dirty() || this.apiKey().trim().length > 0));

  /** One Save for all of it: a key alone skips the record, otherwise the key follows it (`onSaved`). */
  override save(): void {
    if (this.isEdit() && !this.dirty() && this.apiKey().trim()) {
      if (!this.canSave()) { return; }
      this.beginSave();
      this.storeKey(this.id()!, ok => {
        this.completeSave();
        if (ok) {
          this.editing.set(false);
          this.confirmSaved();
        }
        this.goOn(ok ? this.id() : null);
      });
      return;
    }
    super.save();
  }

  protected override onSaved(record: EntityRecordResponse): void {
    // Before the base class goes to the new record's page: the key belongs to this record's id, not to `id()`.
    if (this.apiKey().trim()) { this.storeKey(record.id); }
    super.onSaved(record);
  }

  private storeKey(id: string, done?: (ok: boolean) => void): void {
    const key = this.apiKey().trim();
    if (!key || this.savingKey()) { done?.(false); return; }

    this.savingKey.set(true);
    this.keyError.set(null);
    this.sdk.post<{ is_set: boolean; updated_at: string }>(`/api/v1/admin/ai/providers/${id}/credential`, { body: { api_key: key } })
      .subscribe({
        next: result => {
          this.keySavedAt.set(result.is_set ? result.updated_at : null);
          // It does not stay readable in the page once it is stored.
          this.apiKey.set('');
          this.savingKey.set(false);
          done?.(true);
        },
        error: (err: ApiError) => {
          // The typed key stays, to try again; the record itself may be saved already.
          this.keyError.set(this.lang.errorText(err));
          this.savingKey.set(false);
          done?.(false);
        },
      });
  }

  // ── Its models ────────────────────────────────────────────────────────────

  readonly fetchingModels = signal(false);
  readonly models = signal<DiscoveredModel[] | null>(null);
  readonly modelsError = signal<string | null>(null);

  fetchModels(): void {
    const id = this.id();
    if (!id || this.fetchingModels()) return;
    this.fetchingModels.set(true);
    this.modelsError.set(null);
    this.addModelsError.set(null);
    this.added.set(0);
    this.sdk.post<{ models: DiscoveredModel[] }>(`/api/v1/admin/ai/providers/${id}/models/fetch`, { body: {} }).subscribe({
      next: result => {
        this.models.set(result.models);
        this.selected.set(new Set());
        this.fetchingModels.set(false);
        this.loadAddedModels(id);
      },
      error: (err: ApiError) => {
        this.models.set(null);
        this.modelsError.set(this.lang.errorText(err));
        this.fetchingModels.set(false);
      },
    });
  }

  /** The ones ticked, by the provider's own id for them. */
  readonly selected = signal<ReadonlySet<string>>(new Set());
  /** The ones there is a model record for; `null` until that is known. */
  readonly addedModelIds = signal<ReadonlySet<string> | null>(null);
  readonly addingModels = signal(false);
  readonly addModelsError = signal<string | null>(null);
  /** How many the last "Add" brought. */
  readonly added = signal(0);

  protected readonly columns = computed<DataColumn<DiscoveredModel>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiProviderForm.${key}`);
    return [
      { key: 'pick', label: say('pick'), sortable: false },
      { key: 'display_name', label: say('model'), value: row => row.display_name || row.id },
      { key: 'id', label: say('modelId'), kind: 'code', wideOnly: true },
      { key: 'state', label: say('state'), kind: 'status', value: row => (this.isAdded(row.id) ? say('isAdded') : ''), tone: () => 'good' },
    ];
  });

  private readonly pending = computed(() => (this.models() ?? []).filter(one => this.selected().has(one.id) && !this.isAdded(one.id)));
  readonly selectedCount = computed(() => this.pending().length);
  /** Not before it is known which are there already: none is added twice. */
  readonly canAddModels = computed(() => !this.addingModels() && this.addedModelIds() !== null && this.selectedCount() > 0);

  isAdded(model: string): boolean { return this.addedModelIds()?.has(model) ?? false; }

  toggleModel(model: string, on: boolean): void {
    const next = new Set(this.selected());
    if (on) next.add(model); else next.delete(model);
    this.selected.set(next);
  }

  private loadAddedModels(providerId: string): void {
    this.addedModelIds.set(null);
    this.svc.list('ai_model', {
      filters: [{ field: 'provider_ref', op: 'eq', value: providerId }],
      limit: 200,
    }).pipe(takeUntilDestroyed(this.lifetime)).subscribe({
      next: res => this.addedModelIds.set(
        new Set(res.data.map(r => String(r.data['provider_model_id'] ?? '')))),
      error: (err: ApiError) => this.addModelsError.set(
        this.lang.errorText(err)),
    });
  }

  /**
   * One model record for each ticked model, through the ordinary record route.
   * They wait for approval: adding one lets nothing use it yet. One that fails
   * does not stop the others.
   */
  addSelectedModels(): void {
    const provider = this.id();
    const chosen = this.pending();
    if (!provider || !this.canAddModels()) return;
    this.addingModels.set(true);
    this.addModelsError.set(null);
    this.added.set(0);
    from(chosen).pipe(
      mergeMap(one => this.svc.create('ai_model', {
        name: one.display_name || one.id,
        provider_ref: provider,
        provider_model_id: one.id,
        approval_status: 'pending',
        model_type: /embed/i.test(one.id) ? 'embedding' : 'chat',
      }).pipe(
        map(() => ({ id: one.id, error: null as string | null })),
        catchError((err: ApiError) => of({ id: one.id, error: this.lang.errorText(err) })),
      ), 4),
      toArray(),
      takeUntilDestroyed(this.lifetime),
    ).subscribe(results => {
      const done = results.filter(one => one.error === null).map(one => one.id);
      const failed = results.filter(one => one.error !== null);
      this.addedModelIds.update(all => new Set([...(all ?? []), ...done]));
      this.selected.update(all => new Set([...all].filter(id => !done.includes(id))));
      this.added.set(done.length);
      if (failed.length) this.addModelsError.set(this.lang.translate('aiProviderForm.notAdded', { count: failed.length, n: this.format.number(failed.length), why: failed[0].error ?? '' }));
      this.addingModels.set(false);
    });
  }
}
