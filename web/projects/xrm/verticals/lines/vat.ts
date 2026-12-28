import { Injectable, Signal, computed, effect, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService } from '@attome/base';
import type { LineColumn, RecordValues } from '@attome/xrm/core/entity/data';

/** The VAT categories, as the server names them. */
export const VAT_KINDS = ['standard', 'reduced', 'zero_rated', 'exempt', 'out_of_scope'] as const;

/** Percents by category, each a decimal in text. */
export type Rates = ReadonlyMap<string, string>;

interface RatesOfDay { rates: { category: string; percent: string }[] }

/** Today, as the server counts it. */
const TODAY = '';

/** What VAT each category carries on a day. Rates change on announced days, so one answer lasts while the app is open. */
@Injectable({ providedIn: 'root' })
export class VatRates {
  private readonly sdk = inject(SdkService);
  private readonly days = signal<ReadonlyMap<string, Rates>>(new Map());
  /** What the prices of products said, where the server lists no rate for a category: a shop may have one of its own. */
  private readonly told = signal<Rates>(new Map());
  private readonly asked = new Set<string>();

  /** As far as they are known by now. */
  on(day: string): Rates {
    return new Map([...this.told(), ...this.days().get(day) ?? []]);
  }

  need(day: string): void {
    if (this.asked.has(day)) return;
    this.asked.add(day);
    this.sdk.get<RatesOfDay>('/api/v1/billing/vat-rates', { query: day ? { day } : {} }).subscribe({
      next: ({ rates }) => this.days.update(days => new Map([...days, [day, new Map(rates.map(rate => [rate.category, rate.percent] as const))]])),
      // Whoever needs them next may ask again. A line is worked out by the server anyway.
      error: () => this.asked.delete(day),
    });
  }

  tell(category: string, percent: string): void {
    if (this.told().get(category) !== percent) this.told.update(told => new Map([...told, [category, percent]]));
  }
}

/** The rates of `day`, today when it names none; follows both. It is called where `inject()` works. */
export function ratesOn(day: Signal<string | null>): Signal<Rates> {
  const vat = inject(VatRates);
  effect(() => vat.need(day() ?? TODAY));
  return computed(() => vat.on(day() ?? TODAY));
}

/** The column of a line's VAT: "15%", or the category's name where a percent alone does not say it. */
export function vatColumn(rates: Signal<Rates>): LineColumn {
  const [lang, format] = [inject(LangService), inject(LocalFormat)];
  const words = (kind: string, percent: unknown): string => {
    const name = (VAT_KINDS as readonly string[]).includes(kind) ? lang.translate(`xrmLines.vatKinds.${kind}`) : kind;
    if (kind === 'exempt' || kind === 'out_of_scope' || percent === null || percent === undefined) return name;
    const share = format.percent(Number(percent) / 100, 2);
    return Number(percent) ? share : `${share} ${name}`;
  };
  return {
    label: 'xrmLines.vat',
    text: line => typeof line['vat_category'] === 'string' ? words(line['vat_category'], line['vat_rate'] ?? rates().get(line['vat_category'])) : '',
    choices: line => VAT_KINDS
      .filter(kind => kind === 'standard' || kind === line['vat_category'] || rates().has(kind))
      .map(kind => ({ value: kind, label: words(kind, rates().get(kind)) })),
  };
}

/** The percent of a line by its category; a line that names none is sold at the standard rate. */
export function rateFor(line: RecordValues, rates: Rates): string | null {
  const kind = line['vat_category'];
  return rates.get(typeof kind === 'string' && kind ? kind : 'standard') ?? null;
}
