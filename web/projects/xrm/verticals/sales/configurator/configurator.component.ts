import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { ComboComponent, ComboOption, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { forkJoin, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

/** One option a question offers. */
export interface OptionChoice {
  productId: string;
  name: string;
  nameAr: string | null;
  listPrice: number | null;
}

/** One option group, asked as a question. */
export interface OptionQuestion {
  id: string;
  name: string;
  nameAr: string | null;
  min: number;
  max: number | null;
  options: OptionChoice[];
}

/** `attome_sales::cpq::SalesCpqProblem`. */
export interface CpqProblem {
  code: string;
  group_id: string | null;
  option_id: string | null;
  other_option_id: string | null;
  rule_id: string | null;
  min: number | null;
  max: number | null;
  chosen: number | null;
  message: string | null;
}

interface PricedProduct {
  product_id: string;
  name: string | null;
  name_ar: string | null;
  list_price: string | null;
}

/** The list-price total of a configuration: the bundle plus each chosen option. Pure. */
export function listTotal(bundlePrice: number | null, options: OptionChoice[], chosen: ReadonlySet<string>): number {
  return options
    .filter(o => chosen.has(o.productId))
    .reduce((sum, o) => sum + (o.listPrice ?? 0), bundlePrice ?? 0);
}

/**
 * The bundle configurator (roadmap F1-T3): each option group of a bundle
 * product is a question (pick one, or pick up to N), with the defaults
 * already chosen. Every change is checked by the server
 * (`POST /api/v1/sales/cpq/validate`, the same rules an agent gets) and
 * each problem is explained; the price is the bundle's list price plus
 * the chosen options' from the price list, updated as choices change. The
 * quote line itself is priced by the CPQ waterfall when it is saved. The
 * address names the bundle and the price list; opened without a bundle the
 * page asks for one of the products that have option groups.
 */
@Component({
  selector: 'xrm-configurator',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, ComboComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'configurator.title' | translate" [lead]="'configurator.lead' | translate" />
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      @if (failed(); as message) {
        <base-message kind="error" [text]="message" (retry)="loadChoices()" />
      } @else if (bundles() === null) {
        <base-message kind="loading" [rows]="4" />
      } @else if (!bundles()!.length && !bundleId()) {
        <base-message kind="empty" icon="las la-boxes" [heading]="'configurator.none' | translate" [text]="'configurator.noneText' | translate" data-testid="cfg-none">
          <xrm-add-record entity="product_option_group">{{ 'configurator.addGroup' | translate }}</xrm-add-record>
        </base-message>
      } @else {
        <div class="filter-bar cfg-pick">
          <div class="field">
            <label for="cfg-bundle">{{ 'configurator.bundle' | translate }}</label>
            <base-combo inputId="cfg-bundle" [options]="bundles()!" [value]="bundleId()" [text]="names.record('product', bundleId()) ?? ''" (valueChange)="pick({ bundleId: $event })"
                        required [placeholder]="'configurator.chooseBundle' | translate" testId="cfg-bundle" />
          </div>
          @if (priceLists().length) {
            <div class="field">
              <label for="cfg-price-list">{{ 'configurator.priceList' | translate }}</label>
              <base-combo inputId="cfg-price-list" [options]="priceLists()" [value]="priceListId()" (valueChange)="pick({ priceListId: $event })"
                          [placeholder]="'configurator.choosePriceList' | translate" testId="cfg-price-list" />
            </div>
          }
        </div>
        @if (!bundleId()) {
          <base-message kind="empty" icon="las la-boxes" [heading]="'configurator.chooseFirst' | translate" [text]="'configurator.chooseFirstText' | translate" data-testid="cfg-choose" />
        } @else if (loading()) {
          <base-message kind="loading" [rows]="4" />
        } @else {
          <div class="with-aside">
            <div>
              @for (q of questions(); track q.id) {
                <fieldset class="card cfg-q" [attr.data-question]="q.id">
                  <legend>{{ label(q.name, q.nameAr) }}</legend>
                  <p class="hint">{{ (q.max === 1 ? 'configurator.pickOne' : 'configurator.pickUpTo') | translate: { max: q.max ?? q.options.length, min: q.min } }}</p>
                  @for (o of q.options; track o.productId) {
                    <label class="cfg-option">
                      <input [type]="q.max === 1 ? 'radio' : 'checkbox'" [name]="q.id" [attr.data-option]="o.productId"
                             [checked]="chosen().has(o.productId)" (change)="toggle(q, o.productId)" />
                      <span dir="auto">{{ label(o.name, o.nameAr) }}</span>
                      @if (o.listPrice !== null) { <span class="cfg-price">{{ format.money(o.listPrice, currency()) }}</span> }
                    </label>
                  }
                </fieldset>
              } @empty {
                <base-message kind="empty" [heading]="'configurator.noOptions' | translate" />
              }
            </div>
            <aside>
              <div class="card">
                <h2>{{ 'configurator.summary' | translate }}</h2>
                <ul class="cfg-lines">
                  @for (line of lines(); track line.id) {
                    <li><span dir="auto">{{ line.name }}</span><span>{{ line.price === null ? '—' : format.money(line.price, currency(), true) }}</span></li>
                  }
                </ul>
                <p class="cfg-total"><span>{{ 'configurator.total' | translate }}</span><strong data-total>{{ format.money(total(), currency(), true) }}</strong></p>
                @if (problems().length) {
                  <div class="notice" data-tone="warning" role="status">
                    <i class="las la-exclamation-triangle" aria-hidden="true"></i>
                    <div>@for (p of problems(); track $index) { <div data-problem>{{ explain(p) }}</div> }</div>
                  </div>
                } @else if (questions().length) {
                  <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'configurator.fits' | translate }}</p>
                }
              </div>
            </aside>
          </div>
        }
      }
    </section>
  `,
  styles: [`
    .cfg-pick > .field { flex: 1 1 14rem; max-inline-size: 24rem; }
    .cfg-q { display: grid; gap: .25rem; margin: 0; }
    .cfg-q .hint { margin: 0 0 .5rem; }
    .cfg-option { display: flex; align-items: center; gap: .625rem; min-block-size: var(--control-height); }
    .cfg-price { margin-inline-start: auto; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
    .cfg-lines { display: grid; gap: .5rem; margin: 0; padding: 0; list-style: none; }
    .cfg-lines li, .cfg-total { display: flex; justify-content: space-between; gap: 1rem; font-variant-numeric: tabular-nums; }
    .cfg-total { margin-block: .75rem; padding-block-start: .75rem; border-block-start: 1px solid var(--color-line); font-size: var(--text-section); }
    .cfg-total + .notice { margin: 0; }
  `],
})
export class ConfiguratorComponent {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  readonly names = inject(RecordNames);
  readonly format = inject(LocalFormat);

  /** The bundle product. */
  readonly bundleId = input<string | null>(null);
  /** The price list the prices come from (none: no prices shown). */
  readonly priceListId = input<string | null>(null);

  readonly questions = signal<OptionQuestion[]>([]);
  readonly chosen = signal<ReadonlySet<string>>(new Set());
  readonly problems = signal<CpqProblem[]>([]);
  readonly bundlePrice = signal<number | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  /** Why there is nothing to choose from. */
  readonly failed = signal<string | null>(null);

  /** The products that have option groups; null while they are read. */
  readonly bundles = signal<ComboOption[] | null>(null);
  readonly priceLists = signal<(ComboOption & { currency: string })[]>([]);
  readonly currency = computed(() => this.priceLists().find(l => l.value === this.priceListId())?.currency ?? null);
  /** The bundle and what was chosen for it, as the quote would list them. */
  readonly lines = computed(() => {
    const bundle = this.bundleId();
    const chosen = this.questions().flatMap(q => q.options).filter(o => this.chosen().has(o.productId))
      .map(o => ({ id: o.productId, name: this.label(o.name, o.nameAr), price: o.listPrice }));
    return bundle ? [{ id: bundle, name: this.bundleName(bundle), price: this.bundlePrice() }, ...chosen] : chosen;
  });

  readonly total = computed(() =>
    listTotal(this.bundlePrice(), this.questions().flatMap(q => q.options), this.chosen()));

  constructor() {
    this.loadChoices();
    effect(() => {
      const bundle = this.bundleId();
      const priceList = this.priceListId();
      untracked(() => { if (bundle) this.load(bundle, priceList); });
    });
  }

  /** The bundles and the price lists to choose from. */
  loadChoices(): void {
    this.failed.set(null);
    forkJoin({
      groups: this.entities.list('product_option_group', { limit: 500 }),
      lists: this.entities.list('price_list', { sorts: [{ field: 'name', dir: 'asc' }], limit: 200 }).pipe(catchError(() => of(null))),
    }).subscribe({
      next: ({ groups, lists }) => {
        const bundles = new Map(groups.data.map(g => [String(g.data['bundle_product_ref'] ?? ''), g.lookups?.['bundle_product_ref']?.name ?? '']));
        this.bundles.set([...bundles].filter(([id, name]) => id && name).map(([value, label]) => ({ value, label }))
          .sort((a, b) => a.label.localeCompare(b.label)));
        this.priceLists.set((lists?.data ?? []).filter(l => l.data['is_active_list'] !== false).map(l => ({
          value: l.id, label: String(l.data['name'] ?? ''), note: String(l.data['currency'] ?? ''), currency: String(l.data['currency'] ?? ''),
        })));
      },
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }

  /** The choice goes into the address, so it can be sent on and opened again. */
  pick(change: { bundleId?: string | null; priceListId?: string | null }): void {
    const only = this.priceLists().length === 1 && !this.priceListId() ? { priceListId: this.priceLists()[0].value } : {};
    void this.router.navigate([], { queryParams: { ...only, ...change }, queryParamsHandling: 'merge' });
  }

  label(name: string, nameAr: string | null): string {
    return this.lang.current() === 'ar' && nameAr ? nameAr : name;
  }

  toggle(question: OptionQuestion, productId: string): void {
    const next = new Set(this.chosen());
    if (question.max === 1) {
      for (const o of question.options) next.delete(o.productId);
      next.add(productId);
    } else if (next.has(productId)) {
      next.delete(productId);
    } else {
      next.add(productId);
    }
    this.chosen.set(next);
    this.validate();
  }

  /** A problem in the reader's words. */
  explain(p: CpqProblem): string {
    if (p.code === 'rule_failed' && p.message) return p.message;
    const name = (id: string | null) => {
      const all = this.questions().flatMap(q => q.options);
      const o = all.find(x => x.productId === id);
      if (o) return this.label(o.name, o.nameAr);
      const q = this.questions().find(x => x.id === id);
      return q ? this.label(q.name, q.nameAr) : '';
    };
    return this.lang.translate(`configurator.problem.${p.code}`, {
      group: name(p.group_id),
      option: name(p.option_id),
      other: name(p.other_option_id),
      min: p.min ?? 0,
      max: p.max ?? 0,
    });
  }

  private bundleName(id: string): string {
    return this.bundles()?.find(b => b.value === id)?.label || this.names.record('product', id) || '';
  }

  private load(bundle: string, priceList: string | null): void {
    this.error.set(null);
    this.problems.set([]);
    this.loading.set(true);
    const prices$ = priceList
      ? this.sdk.get<{ items: PricedProduct[] }>(
        `/api/v1/sales/price-lists/${encodeURIComponent(priceList)}/products`,
        { query: { page_size: '200' } },
      )
          .pipe(map(page => page.items), catchError(() => of([] as PricedProduct[])))
      : of([] as PricedProduct[]);
    forkJoin({
      groups: this.entities.list('product_option_group', {
        filters: [{ field: 'bundle_product_ref', op: 'eq', value: bundle }],
        sorts: [{ field: 'sort_order', dir: 'asc' }],
        limit: 50,
      }),
      prices: prices$,
    }).subscribe({
      next: ({ groups, prices }) => {
        const price = (id: string) => {
          const p = prices.find(x => x.product_id === id);
          return p?.list_price != null ? Number(p.list_price) : null;
        };
        this.bundlePrice.set(price(bundle));
        if (!groups.data.length) { this.questions.set([]); this.chosen.set(new Set()); this.loading.set(false); return; }
        forkJoin(groups.data.map(g => this.entities.list('product_option', {
          filters: [{ field: 'group_ref', op: 'eq', value: g.id }],
          limit: 100,
        }))).subscribe({
          next: lists => {
            const defaults = new Set<string>();
            const questions = groups.data.map((g, i) => ({
              id: g.id,
              name: String(g.data['name'] ?? ''),
              nameAr: (g.data['name_ar'] as string | null) ?? null,
              min: Number(g.data['min_choices'] ?? 0),
              max: g.data['max_choices'] == null ? null : Number(g.data['max_choices']),
              options: lists[i].data.map(o => {
                const id = String(o.data['product_ref'] ?? '');
                if (o.data['is_default'] === true) defaults.add(id);
                const p = prices.find(x => x.product_id === id);
                return { productId: id, name: p?.name ?? this.names.record('product', id) ?? '', nameAr: p?.name_ar ?? null, listPrice: price(id) };
              }),
            }));
            this.questions.set(questions);
            this.chosen.set(defaults);
            this.loading.set(false);
            this.validate();
          },
          error: (e: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(e)); },
        });
      },
      error: (e: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  private validate(): void {
    const bundle = this.bundleId();
    if (!bundle) return;
    this.sdk.post<{ valid: boolean; problems: CpqProblem[] }>(
      '/api/v1/sales/cpq/validate',
      { body: {
      bundle_product_id: bundle,
      chosen: [...this.chosen()],
    } },
    ).subscribe({
      next: r => this.problems.set(r.problems),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
