import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LangService, LocalFormat, SdkService, TranslatePipe, absentAs, compareText } from '@attome/base';
import { ComboComponent, ComboOption, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, forkJoin, map, of, switchMap } from 'rxjs';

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

/** A bundle's option groups as they are stored, and what is in them. */
interface StoredBundle { bundle: string; groups: readonly EntityRecord[]; options: readonly EntityRecord[] }

/** The most products whose prices are asked for at once: their ids go in the address. */
const AT_ONCE = 100;

const productOf = (option: EntityRecord): string => String(option.data['product_ref'] ?? '');
const priceOf = (product: PricedProduct | undefined): number | null => (product?.list_price == null ? null : Number(product.list_price));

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
 * the chosen options' from the price list, updated as choices change. What
 * has no price there is named: the total leaves it out. The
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

      @if (bundles() === null && choices.error(); as message) {
        <base-message kind="error" [text]="message" (retry)="again()" />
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
        } @else if (problem(); as message) {
          <base-message kind="error" [text]="message" (retry)="again()" />
        } @else if (loading()) {
          <base-message kind="loading" [rows]="4" />
        } @else {
          <div class="with-aside">
            <div>
              @for (q of questions(); track q.id) {
                <fieldset class="card cfg-q" [attr.data-question]="q.id">
                  <legend>{{ label(q.name, q.nameAr) }}</legend>
                  <p class="hint">{{ 'configurator.' + ask(q) | translate: { max: q.max ?? q.options.length, min: q.min } }}</p>
                  @for (o of q.options; track o.productId) {
                    <label class="cfg-option">
                      <input [type]="ask(q) === 'pickOne' ? 'radio' : 'checkbox'" [name]="q.id" [attr.data-option]="o.productId"
                             [checked]="chosen().has(o.productId)" (change)="toggle(q, o.productId)" />
                      <span dir="auto">{{ label(o.name, o.nameAr) }}</span>
                      @if (o.listPrice !== null) { <span class="cfg-price">{{ format.price(o.listPrice, currency()) }}</span> }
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
                    <li><span dir="auto">{{ line.name }}</span><span>{{ line.price === null ? '—' : format.price(line.price, currency(), true) }}</span></li>
                  }
                </ul>
                <p class="cfg-total"><span>{{ 'configurator.total' | translate }}</span><strong data-total>{{ format.money(total(), currency(), true) || '—' }}</strong></p>
                @if (unpriced(); as products) {
                  <p class="notice" data-tone="warning" role="status" data-testid="cfg-unpriced"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'configurator.unpriced' | translate: { products } }}</p>
                }
                @if (check.error(); as message) {
                  <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
                } @else if (problems().length) {
                  <div class="notice" data-tone="warning" role="status">
                    <i class="las la-exclamation-triangle" aria-hidden="true"></i>
                    <div>@for (p of problems(); track $index) { <div data-problem>{{ explain(p) }}</div> }</div>
                  </div>
                } @else if (check.value() && !check.loading()) {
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
    .cfg-total ~ .notice { margin: 0; }
    .cfg-total ~ .notice + .notice { margin-block-start: .5rem; }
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

  private readonly turn = signal(0);

  /** The option groups of every bundle, and the price lists. */
  protected readonly choices = answerTo(() => this.turn(), () => forkJoin({
    groups: this.entities.list('product_option_group', { limit: 1000 }),
    lists: this.entities.list('price_list', { sorts: [{ field: 'name', dir: 'asc' }], limit: 200 }).pipe(absentAs(null)),
  }));
  /** The products that have option groups; null while they are read. */
  readonly bundles = computed<ComboOption[] | null>(() => {
    const groups = this.choices.value()?.groups.data;
    if (!groups) return null;
    const bundles = new Map(groups.map(g => [String(g.data['bundle_product_ref'] ?? ''), g.lookups?.['bundle_product_ref']?.name ?? '']));
    return [...bundles].filter(([id, name]) => id && name).map(([value, label]) => ({ value, label }))
      .sort((a, b) => compareText(a.label, b.label, this.lang.intlLocale()));
  });
  readonly priceLists = computed(() => (this.choices.value()?.lists?.data ?? []).filter(l => l.data['is_active_list'] !== false).map(l => ({
    value: l.id, label: String(l.data['name'] ?? ''), note: String(l.data['currency'] ?? ''), currency: String(l.data['currency'] ?? ''),
  })));
  readonly currency = computed(() => this.priceLists().find(l => l.value === this.priceListId())?.currency ?? null);

  private readonly stored = answerTo(() => {
    const bundle = this.bundleId();
    return bundle ? { bundle, turn: this.turn() } : null;
  }, ({ bundle }) => this.optionsOf(bundle));
  /** The bundle in the address; null while it is on its way. */
  private readonly bundle = computed(() => {
    const stored = this.stored.value();
    return stored && stored.bundle === this.bundleId() ? stored : null;
  });

  private readonly priced = answerTo(() => {
    const [bundle, list] = [this.bundle(), this.priceListId()];
    return bundle && list ? { list, products: [...new Set([bundle.bundle, ...bundle.options.map(productOf)])] } : null;
  }, ({ list, products }) => this.pricesOn(list, products));
  /** What its products cost on the price list in the address; null without one, or while they are on their way. */
  private readonly prices = computed(() => {
    const priced = this.priced.value();
    return priced && priced.list === this.priceListId() ? priced.products : null;
  });

  protected readonly loading = computed(() => !this.bundle() || (!!this.priceListId() && !this.prices()));
  /** Why the bundle cannot be shown. A wrong total is worse than none, so its prices count as well. */
  protected readonly problem = computed(() => {
    if (!this.loading() || this.stored.loading() || this.priced.loading()) return null;
    return this.stored.error() ?? this.priced.error();
  });

  readonly questions = computed<OptionQuestion[]>(() => {
    const [bundle, prices] = [this.bundle(), this.prices()];
    return (bundle?.groups ?? []).map(({ id: group, data }) => ({
      id: group,
      name: String(data['name'] ?? ''),
      nameAr: (data['name_ar'] as string | null) ?? null,
      min: Number(data['min_choices'] ?? 0),
      max: data['max_choices'] == null ? null : Number(data['max_choices']),
      options: bundle!.options.filter(option => option.data['group_ref'] === group).map(option => {
        const id = productOf(option);
        const product = prices?.get(id);
        const name = product?.name ?? option.lookups?.['product_ref']?.name ?? this.names.record('product', id);
        return { productId: id, name: name ?? '', nameAr: product?.name_ar ?? null, listPrice: priceOf(product) };
      }),
    }));
  });
  /** Everything the bundle offers, a product that is in two of its groups once. */
  private readonly offered = computed(() => [...new Map(this.questions().flatMap(q => q.options).map(o => [o.productId, o])).values()]);
  /** What is chosen: to begin with what the bundle suggests. Another price list leaves it as it is. */
  readonly chosen = linkedSignal<ReadonlySet<string>>(() =>
    new Set((this.bundle()?.options ?? []).filter(option => option.data['is_default'] === true).map(productOf)));

  /** What the server says about the choice; asked again with every change of it. */
  protected readonly check = answerTo(() => {
    const bundle = this.bundle();
    return bundle?.groups.length ? { bundle_product_id: bundle.bundle, chosen: [...this.chosen()] } : null;
  }, body => this.sdk.post<{ valid: boolean; problems: CpqProblem[] }>('/api/v1/sales/cpq/validate', { body }));
  readonly problems = computed(() => this.check.value()?.problems ?? []);

  /** The bundle and what was chosen for it, as the quote would list them. */
  readonly lines = computed(() => {
    const bundle = this.bundleId();
    const chosen = this.offered().filter(o => this.chosen().has(o.productId))
      .map(o => ({ id: o.productId, name: this.label(o.name, o.nameAr), price: o.listPrice }));
    return bundle ? [{ id: bundle, name: this.bundleName(bundle), price: priceOf(this.prices()?.get(bundle)) }, ...chosen] : chosen;
  });
  /** What the choice costs; null without a price list. */
  readonly total = computed(() => {
    const [prices, bundle] = [this.prices(), this.bundleId()];
    return prices && bundle ? listTotal(priceOf(prices.get(bundle)), this.offered(), this.chosen()) : null;
  });
  /** What was chosen and has no price on the list, in words. */
  protected readonly unpriced = computed(() =>
    (this.prices() ? this.format.list(this.lines().filter(line => line.price === null).map(line => line.name)) : ''));

  protected again(): void { this.turn.update(turn => turn + 1); }

  /** How a question is asked. One that may stay open can be left open again as well. */
  protected ask({ min, max }: OptionQuestion): 'pickOne' | 'pickOneOrNone' | 'pickAny' | 'pickUpTo' | 'pickExactly' | 'pickBetween' {
    if (max === 1) return min > 0 ? 'pickOne' : 'pickOneOrNone';
    if (min <= 0) return max === null ? 'pickAny' : 'pickUpTo';
    return min === max ? 'pickExactly' : 'pickBetween';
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
    if (next.has(productId) && this.ask(question) !== 'pickOne') {
      next.delete(productId);
    } else {
      if (question.max === 1) for (const o of question.options) next.delete(o.productId);
      next.add(productId);
    }
    this.chosen.set(next);
  }

  /** A problem in the reader's words. */
  explain(p: CpqProblem): string {
    if (p.code === 'rule_failed' && p.message) return p.message;
    const name = (id: string | null) => {
      const o = this.offered().find(x => x.productId === id);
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

  private optionsOf(bundle: string): Observable<StoredBundle> {
    return this.entities.list('product_option_group', {
      filters: [{ field: 'bundle_product_ref', op: 'eq', value: bundle }],
      sorts: [{ field: 'sort_order', dir: 'asc' }],
      limit: 50,
    }).pipe(switchMap(({ data: groups }) => (groups.length ? this.entities.list('product_option', {
      filters: [{ field: 'group_ref', op: 'in', value: groups.map(group => group.id) }],
      sorts: [{ field: 'created_at', dir: 'asc' }],
      limit: 1000,
    }).pipe(map(({ data }) => data)) : of<EntityRecord[]>([])).pipe(map(options => ({ bundle, groups, options })))));
  }

  private pricesOn(list: string, products: readonly string[]): Observable<{ list: string; products: ReadonlyMap<string, PricedProduct> }> {
    const parts = Array.from({ length: Math.ceil(products.length / AT_ONCE) }, (_, at) => products.slice(at * AT_ONCE, (at + 1) * AT_ONCE));
    return forkJoin(parts.map(part => this.sdk.get<{ items: PricedProduct[] }>(
      `/api/v1/sales/price-lists/${encodeURIComponent(list)}/products`,
      { query: { product: part.join(','), page_size: '200' } },
    ))).pipe(map(pages => {
      // A product that is on the list twice costs what its first entry says, as on a deal.
      const found = new Map<string, PricedProduct>();
      for (const item of pages.flatMap(page => page.items)) if (!found.has(item.product_id)) found.set(item.product_id, item);
      return { list, products: found };
    }));
  }
}
