import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, compareText, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { definitionKind, humanise } from '@attome/xrm/core/admin/data';
import { layerName } from '@attome/xrm/core/generic/components';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { type DefinitionChoice, DefinitionListComponent } from '../definition-list.component';
import { type KindView, ModelService, type ObjectSummary, type Page, titleOf } from '../model.service';
import { DefinitionViewComponent } from './definition-view.component';

/** Whose definitions belong to the deployment, not to an app. */
const OWN = new Set(['customer', 'project']);

/**
 * Y1-T15: everything the platform is described by: the kinds beside the
 * definitions of one kind, and one definition with its versions. The kind and
 * the definition stand in the address.
 */
@Component({
  selector: 'xrm-metadata-explorer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, DefinitionListComponent, DefinitionViewComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    @if (id() && kind()) {
      <xrm-definition-view [kind]="kind()!" [id]="id()!" />
    } @else {
      <section class="page-stack">
        <base-page-header [heading]="'metadataExplorer.title' | translate" [lead]="'metadataExplorer.lead' | translate" />
        @if (error(); as message) {
          <base-message kind="error" [text]="message" (retry)="load()" />
        } @else if (!kinds()) {
          <base-message kind="loading" [rows]="8" />
        } @else {
          <div class="with-list">
            <xrm-definition-list [items]="choices()" [chosen]="shown()" [label]="'metadataExplorer.kinds' | translate" (picked)="pick($event)" />
            <base-data-table [columns]="columns()" [rows]="page()?.items" [total]="page()?.total ?? 0" [at]="page()?.page ?? 1" [pageSize]="page()?.page_size ?? 50"
                             [error]="listError()" [label]="'metadataExplorer.title' | translate" testId="definitions"
                             [emptyHeading]="'metadataExplorer.none' | translate" [emptyText]="'metadataExplorer.noneText' | translate" (turned)="list($event)" (retry)="list(1)" />
          </div>
        }
      </section>
    }
  `,
})
export class MetadataExplorerComponent {
  private readonly lang = inject(LangService);
  private readonly model = inject(ModelService);
  private readonly names = inject(EntityNames);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** `?kind=`: the kind to list; `&id=`: one of its definitions. */
  readonly kind = input<string>();
  readonly id = input<string>();

  readonly kinds = signal<readonly KindView[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly page = signal<Page<ObjectSummary> | null>(null);
  readonly listError = signal<string | null>(null);

  /** The kinds by name, the ones that have nothing yet last. */
  readonly choices = computed<DefinitionChoice[]>(() => {
    const locale = this.lang.intlLocale();
    return (this.kinds() ?? []).map(kind => ({ id: kind.name, name: definitionKind(this.lang, kind.name), many: kind.object_count ?? 0 }))
      .sort((a, b) => Number(b.many > 0) - Number(a.many > 0) || compareText(a.name, b.name, locale))
      .map(({ many, ...one }) => ({ ...one, count: this.format.number(many) }));
  });
  readonly shown = computed(() => this.kind() || this.choices()[0]?.id || null);

  readonly columns = computed<DataColumn<ObjectSummary>[]>(() => {
    const kind = this.shown();
    const t = (key: string): string => this.lang.translate(`metadataExplorer.${key}`);
    return [
      { key: 'name', label: t('name'), value: one => titleOf(one, this.lang.current()), link: one => `/xrm/model/explorer?kind=${kind}&id=${one.id}` },
      ...(this.page()?.items.some(one => one.entity) ? [{ key: 'entity', label: t('type'), value: (one: ObjectSummary) => (one.entity ? this.names.label(one.entity) : '') }] : []),
      { key: 'app', label: t('app'), value: one => (OWN.has(one.owner_layer) ? layerName(this.lang, one.owner_layer) : humanise(one.app)) },
      { key: 'state', label: t('state'), kind: 'status', value: one => (one.published ? 'published' : one.state), note: one => (one.published && one.state === 'draft' ? t('waiting') : null) },
      { key: 'changed_at', label: t('changed'), kind: 'ago', value: one => one.changed_at },
    ];
  });

  constructor() {
    this.load();
    effect(() => {
      if (this.shown() && !this.id()) untracked(() => this.list(1));
    });
  }

  load(): void {
    this.error.set(null);
    this.model.kinds().subscribe({
      next: page => this.kinds.set(page.items),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  protected pick(kind: string): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { kind } }); }

  list(page: number): void {
    const kind = this.shown();
    if (!kind) return;
    this.listError.set(null);
    this.page.set(null);
    this.model.objects(kind, page).subscribe({
      next: found => { if (this.shown() === kind) this.page.set(found); },
      error: (e: ApiError) => { if (this.shown() === kind) this.listError.set(this.lang.errorText(e)); },
    });
  }
}
