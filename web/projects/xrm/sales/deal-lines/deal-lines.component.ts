import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, linkedSignal, signal, untracked, viewChild,
} from '@angular/core';
import { CurrencyService, Exact, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { AmountComponent, ComboComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import type { ComboOption } from '@attome/base/ui';
import { dayOf } from '@attome/xrm';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { EntityService, RECORD_PAGE } from '@attome/xrm/core/entity/data';
import type { LineRecord, LineRulesFactory, RecordValues } from '@attome/xrm/core/entity/data';
import { RecordChangeNotifier } from '@attome/xrm/core/entity/fields';
import { LineTableComponent } from '@attome/xrm/core/entity/line-table';
import type { LineList } from '@attome/xrm/core/entity/line-table';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, map, of, switchMap, tap } from 'rxjs';
import { SalesApiService } from '../sales-api.service';
import type { SalesLine, SalesLineRow } from '../sales-api.service';
import { ONCE, dealTotals, isRecurring, lineTotal, monthsOf } from './deal-sums';

/** What is agreed for all lines: the price list their products come from, and the percent off all of them. */
interface Terms { list: string | null; discount: number | null }

/** The deal's fields the server writes when its lines are stored. */
const WRITTEN = ['amount', 'price_list_ref', 'deal_discount_percent', 'has_lines', 'one_time_total', 'recurring_annual', 'total_contract_value'];

const textIn = (value: unknown): string | null => typeof value === 'string' && value ? value : null;
const numberIn = (value: unknown): number | null => isEmptyFieldValue(value) ? null : Number(value);
/** A number as the sales routes take it: decimal text. */
const decimal = (value: unknown): string | undefined => isEmptyFieldValue(value) ? undefined : Exact.of(value).toString();

/** A line as the table has it. Its price is the one that counts: the list price, unless somebody set another. */
function lineRecord(line: SalesLine): LineRecord {
  const values: RecordValues = {
    product_ref: line.product_ref, name: line.name,
    quantity: numberIn(line.quantity), list_price: numberIn(line.list_price), sales_price: numberIn(line.sales_price ?? line.list_price),
    discount_percent: numberIn(line.discount_percent), discount_amount: numberIn(line.discount_amount),
    recurrence: line.line_kind === 'recurring' ? line.recurrence ?? 'monthly' : ONCE, term_months: numberIn(line.term_months),
    unit_cost: numberIn(line.unit_cost), line_total: numberIn(line.line_total),
  };
  return { id: line.id, values };
}

/** The same line for the server. A price nobody set is left out, so that the list price goes on counting. */
function lineRow({ id, values }: LineRecord): SalesLineRow {
  const again = isRecurring(values);
  const listed = !isEmptyFieldValue(values['list_price']) && Exact.of(values['sales_price']).is(Exact.of(values['list_price']));
  return {
    id: id ?? undefined,
    product_ref: String(values['product_ref']),
    quantity: decimal(values['quantity']),
    sales_price: listed ? undefined : decimal(values['sales_price']),
    discount_percent: decimal(values['discount_percent']),
    discount_amount: decimal(values['discount_amount']),
    line_kind: again ? 'recurring' : 'one_time',
    recurrence: again ? String(values['recurrence']) : undefined,
    term_months: again ? monthsOf(values) : undefined,
  };
}

/**
 * D6-T10: what is sold in a deal, as its Lines tab: the table that quotes
 * have, changed and saved with the page. Products come from the deal's price
 * list, which is chosen here, and a discount may come off all lines; both are
 * stored together with the lines, and the server prices all of them again.
 */
@Component({
  selector: 'xrm-deal-lines',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AmountComponent, ComboComponent, LineTableComponent, OutcomeComponent, TranslatePipe],
  host: { class: 'page-stack' },
  templateUrl: './deal-lines.component.html',
  styles: '.terms { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 1rem 1.5rem; max-inline-size: 44rem; }',
})
export class DealLinesComponent {
  private readonly sales = inject(SalesApiService);
  private readonly entities = inject(EntityService);
  private readonly currencies = inject(CurrencyService);
  private readonly features = inject(FeatureFlagsService);
  private readonly changes = inject(RecordChangeNotifier);
  private readonly dialogs = inject(DialogService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly injector = inject(Injector);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly page = (page => computed(() => page?.() ?? null))(inject(RECORD_PAGE, { optional: true }));

  readonly entityName = input('opportunity');
  readonly recordId = input<string | null>(null);

  private readonly table = viewChild.required<LineTableComponent>('table');
  private readonly percentOff = viewChild<AmountComponent>('percentOff');
  protected readonly work = pageWork();
  private readonly free = computed(() => { const page = this.page(); return !!page && !page.viewOnly(); });
  protected readonly typing = computed(() => this.free() && !this.page()?.reading());
  private readonly currency = computed(() => textIn(this.page()?.recordValue()['currency']));

  // ── What is agreed for all lines ──────────────────────────────────────────

  /** As the deal has it, or as this tab stored it a moment ago. */
  private readonly stored = linkedSignal<Terms>(() => {
    const deal = this.page()?.savedValues() ?? {};
    return { list: textIn(deal['price_list_ref']), discount: numberIn(deal['deal_discount_percent']) };
  });
  private readonly typed = signal<Partial<Terms>>({});
  protected readonly terms = computed<Terms>(() => ({ ...this.stored(), ...this.typed() }));
  private readonly off = computed(() => Exact.of(this.terms().discount));

  private readonly found = answerTo(
    () => (this.typing() ? 200 : null),
    limit => this.entities.list('price_list', { sorts: [{ field: 'name', dir: 'asc' }], limit }),
  );
  /** The price lists that count for this deal today: the server takes no price from any other. */
  protected readonly lists = computed<ComboOption[]>(() => (this.found.value()?.data ?? [])
    .filter(({ id, data }) => id === this.terms().list || this.counts(data))
    .map(({ id, data }) => ({ value: id, label: String(data['name'] ?? ''), note: this.currency() ? null : textIn(data['currency']) })));
  /** The price list that counts. Where there is only one to choose, nobody has to. */
  protected readonly priceList = computed(() => this.terms().list ?? (this.lists().length === 1 ? this.lists()[0].value : null));
  protected readonly listName = computed(() => { const id = this.priceList(); return id ? this.names.record('price_list', id) ?? '' : ''; });
  protected readonly listHint = computed(() => this.found.value() && !this.lists().length
    ? this.say('noList', { currency: this.currency() ?? '' })
    : this.say('listHint'));
  /** The same in words, while nobody types. */
  protected readonly agreed = computed(() => {
    const { list, discount } = this.terms();
    return [
      ...(list && this.listName() ? [this.say('from', { list: this.listName() })] : []),
      ...(discount ? [this.say('off', { percent: this.percent(discount) })] : []),
    ].join(' · ');
  });

  private counts(list: RecordValues): boolean {
    const [today, from, to] = [this.format.today(), dayOf(list['valid_from']), dayOf(list['valid_to'])];
    const [here, its] = [this.currency(), list['currency']];
    return list['is_active_list'] !== false && (!from || from <= today) && (!to || to >= today) && (!here || !its || its === here);
  }

  protected agree(terms: Partial<Terms>): void { this.typed.update(typed => ({ ...typed, ...terms })); }
  protected agreeDiscount(percent: number | null): void { this.agree({ discount: percent === null ? null : Math.min(100, Math.max(0, percent)) }); }

  // ── The lines ─────────────────────────────────────────────────────────────

  /** The lines as they were read last: what some of them have decides on the columns. */
  private readonly read = signal<readonly SalesLine[]>([]);
  private readonly recurring = computed(() => this.features.isOn('sales.recurring_lines') || this.read().some(line => line.line_kind === 'recurring'));
  private readonly amountsOff = computed(() => this.read().some(line => !!numberIn(line.discount_amount)));
  private readonly costs = computed(() => this.read().some(line => !isEmptyFieldValue(line.unit_cost)));
  protected readonly list = computed<LineList>(() => ({
    entity: 'opportunity_line', via: 'opportunity_ref', editable: true,
    fields: [
      'product_ref', 'quantity', 'sales_price', 'discount_percent', ...(this.amountsOff() ? ['discount_amount'] : []),
      ...(this.recurring() ? ['recurrence', 'term_months'] : []), ...(this.costs() ? ['unit_cost'] : []), 'line_total',
    ],
    totals: this.recurring() ? ['one_time_total', 'recurring_annual', 'total_contract_value'] : ['one_time_total'],
  }));

  protected readonly rules: LineRulesFactory = document => {
    const places = computed(() => this.currencies.decimals(textIn(document()['currency'])));
    const paid = (how: unknown) => this.say(`paid.${isEmptyFieldValue(how) ? ONCE : String(how)}`);
    return {
      closed: signal(null),
      columns: {
        product_ref: { label: 'xrmLines.product', find: text => this.products(text) },
        quantity: { label: 'xrmLines.quantity' },
        sales_price: { label: 'xrmLines.price', money: true },
        discount_percent: { label: 'xrm.sales.lines.discountPercent', text: line => line['discount_percent'] ? this.percent(Number(line['discount_percent'])) : '' },
        discount_amount: { label: 'xrm.sales.lines.discountEach', money: true, value: line => line['discount_amount'] || null },
        recurrence: {
          label: 'xrm.sales.lines.paidHow', text: line => paid(line['recurrence']),
          choices: () => [ONCE, 'monthly', 'yearly'].map(value => ({ value, label: paid(value) })),
        },
        term_months: { label: 'xrm.sales.lines.months', counts: isRecurring },
        unit_cost: { label: 'xrm.sales.lines.cost', money: true },
        line_total: { label: 'xrmLines.total', money: true, strong: true },
      },
      begins: { quantity: 1, recurrence: ONCE },
      workedOut: ['line_total', 'unit_cost'],
      workOut: line => ({ line_total: lineTotal(line, this.off(), places()).toNumber() }),
      totals: lines => {
        const { once, perYear, overTerm } = dealTotals(lines, this.off(), places());
        return [
          { field: 'one_time_total', label: this.recurring() ? 'xrm.sales.lines.once' : 'xrmLines.total', amount: once.toNumber() },
          { field: 'recurring_annual', label: 'xrm.sales.lines.perYear', amount: perYear.toNumber() },
          { field: 'total_contract_value', label: 'xrm.sales.lines.overTerm', amount: overTerm.toNumber() },
        ];
      },
      known: {
        field: 'product_ref', fills: ['sales_price'], also: [], about: this.priceList,
        ask: line => this.price(String(line['product_ref'])).pipe(map(price => price === null
          ? { values: {}, missing: { product_ref: 'product_not_on_price_list' } }
          : { values: { list_price: price, sales_price: price } })),
      },
      whole: {
        changed: computed(() => { const [now, before] = [this.terms(), this.stored()]; return now.list !== before.list || now.discount !== before.discount; }),
        fits: () => {
          if (!this.percentOff()?.wrong()) return true;
          this.focus('deal-discount');
          return false;
        },
        read: deal => this.readLines(deal),
        save: (deal, lines, version) => this.saveLines(deal, lines, version),
        undo: () => this.typed.set({}),
      },
    };
  };

  private products(text: string): Observable<ComboOption[]> {
    const list = this.priceList();
    if (!list) return of([]);
    return this.sales.products(list, { q: text }).pipe(map(found => found.map(({ product_id, name, sku }) => ({ value: product_id, label: name ?? sku ?? '', note: sku }))));
  }

  private price(product: string): Observable<number | null> {
    const list = this.priceList();
    return list ? this.sales.products(list, { product }).pipe(map(found => numberIn(found.at(0)?.list_price))) : of(null);
  }

  private readLines(deal: string): Observable<LineRecord[]> {
    return this.sales.lines(deal).pipe(tap(lines => this.read.set(lines)), map(lines => lines.map(lineRecord)));
  }

  private saveLines(deal: string, lines: readonly LineRecord[], version: number | null): Observable<LineRecord[]> {
    const terms = { list: this.priceList(), discount: this.terms().discount };
    const body = { lines: lines.map(lineRow), price_list_ref: terms.list ?? undefined, deal_discount_percent: decimal(terms.discount) };
    return this.sales.saveLines(deal, version ?? 0, body).pipe(
      switchMap(() => this.readLines(deal)),
      tap(() => { this.stored.set(terms); this.typed.set({}); this.dealChanged(deal); }),
    );
  }

  /** The amount in the page's head follows the lines. */
  private dealChanged(deal: string): void { this.changes.notify({ entityName: 'opportunity', recordId: deal, fields: WRITTEN }); }

  // ── What a person can do beside typing ────────────────────────────────────

  /** Somebody asked for a line before it was known where its product comes from. */
  private readonly beginning = signal(false);

  constructor() {
    effect(() => {
      if (!this.beginning() || !this.found.value()) return;
      untracked(() => {
        this.beginning.set(false);
        if (this.priceList()) this.table().add();
        else afterNextRender(() => this.focus('deal-price-list'), { injector: this.injector });
      });
    });
  }

  /** Starts with a new line, or with the price list where one has to be chosen first. */
  protected add(): void {
    if (this.priceList()) { this.table().add(); return; }
    this.page()?.edit();
    this.beginning.set(true);
  }

  protected readonly mayTake = computed(() => this.free() && !this.typing() && this.features.isOn('sales.quote_sync') && !!textIn(this.page()?.savedValues()['primary_quote_ref']));
  protected async take(): Promise<void> {
    const deal = this.recordId();
    if (!deal || !await this.dialogs.confirm({ message: this.say('takeAsk'), confirmText: this.say('takeGo') })) return;
    if (await this.work.run(this.sales.takeQuoteLines(deal), this.say('taken'))) this.dealChanged(deal);
  }

  private focus(id: string): void { this.host.querySelector<HTMLElement>(`#${id}`)?.focus(); }
  private percent(value: number): string { return this.format.percent(value / 100, 2); }
  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.sales.lines.${key}`, values); }
}
