import { inject } from '@angular/core';
import { ApiComponents, LangService, LocalFormat, SdkService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { ActedRecord, RecordAction, RecordActionResult, RecordValues } from '@attome/xrm/core/entity/data';
import { firstValueFrom } from 'rxjs';

type Answers = ApiComponents['schemas'];

const isOne = (quote: RecordValues, ...states: string[]): boolean => states.includes(String(quote['status'] ?? 'draft'));

/**
 * What can be done with a quote. A draft goes to the customer, under the
 * discount limits; the customer answers it on a page of their own, or tells
 * the salesperson; an accepted one becomes an order. After it is sent, a
 * change is another version.
 */
export function quoteActions(): RecordAction[] {
  const [sdk, records, dialogs, lang, format] = [inject(SdkService), inject(EntityService), inject(DialogService), inject(LangService), inject(LocalFormat)];
  const words = (key: string, params?: Record<string, unknown>) => lang.translate(`quoteActions.${key}`, params);
  const post = <T>({ id, version }: ActedRecord, what: string, body?: object, guarded = false): Promise<T> =>
    firstValueFrom(sdk.post<T>(`/api/v1/sales/quotes/${encodeURIComponent(id)}/${what}`, { body }, guarded ? { ifMatch: version } : {}));

  const customerPage = async (quote: ActedRecord): Promise<RecordActionResult> => {
    const { url, expires_at } = await post<Answers['GuestLink']>(quote, 'guest-link', {});
    return { text: words('link', { until: format.day(expires_at) }), link: url };
  };

  /** Notes what the customer decided. First who and why, while the quote is open: once it is decided, both are locked. */
  const decide = async ({ id, version }: ActedRecord, status: 'accepted' | 'rejected', details: Record<string, unknown>): Promise<void> => {
    const noted = await firstValueFrom(records.update('quote', id, { ...details, decided_at: new Date().toISOString() }, version));
    await firstValueFrom(records.update('quote', id, { status }, noted.row_version));
  };

  /** Notes that the customer agreed, and who said so. False when the person thought better of it. */
  const accept = async (quote: ActedRecord, message: string, confirmText: string): Promise<boolean> => {
    const name = await dialogs.prompt({
      title: words('acceptAsk'), message, label: words('acceptedBy'), confirmText,
      validator: value => value.trim() ? null : words('acceptedByNeeded'),
    });
    if (!name?.trim()) return false;
    await decide(quote, 'accepted', { accepted_by_name: name.trim() });
    return true;
  };

  return [
    {
      key: 'send', labelKey: 'quoteActions.send', icon: 'las la-paper-plane', place: 'main', needs: 'quote.update',
      fits: quote => isOne(quote, 'draft'),
      run: async quote => {
        if (!await dialogs.confirm({ title: words('sendAsk'), message: words('sendText'), confirmText: words('sendGo') })) return null;
        const { status } = await post<Answers['QuoteSubmitted']>(quote, 'submit', {}, true);
        if (status !== 'sent') return { tone: 'info', text: words('needsApproval') };
        // It is sent, whatever becomes of the address.
        const page = await customerPage(quote).catch(() => null);
        return { text: [words('sent'), page?.text].filter(Boolean).join(' '), link: page?.link };
      },
    },
    {
      key: 'order', labelKey: 'quoteActions.order', madeKey: 'quoteActions.openOrder', icon: 'las la-shopping-cart', place: 'main', needs: 'order.create',
      fits: quote => isOne(quote, 'sent', 'accepted'),
      run: async quote => {
        if (isOne(quote.values, 'sent') && !await accept(quote, words('orderText'), words('orderGo'))) return null;
        const { order_id } = await post<Answers['OrderMade']>(quote, 'order');
        return { open: { entity: 'order', id: order_id } };
      },
    },
    {
      key: 'link', labelKey: 'quoteActions.customerPage', icon: 'las la-link', place: 'button', needs: 'quote.update',
      fits: quote => isOne(quote, 'sent'),
      run: async quote => {
        const until = quote.values['expires_on'];
        if (typeof until === 'string' && new Date(until) <= new Date()) return { tone: 'info', text: words('expired') };
        return customerPage(quote);
      },
    },
    {
      key: 'accepted', labelKey: 'quoteActions.markAccepted', icon: 'las la-thumbs-up', place: 'menu', needs: 'quote.update',
      fits: quote => isOne(quote, 'sent'),
      run: async quote => await accept(quote, words('acceptText'), words('acceptGo')) ? { text: words('accepted') } : null,
    },
    {
      key: 'declined', labelKey: 'quoteActions.markDeclined', icon: 'las la-thumbs-down', place: 'menu', needs: 'quote.update',
      fits: quote => isOne(quote, 'sent'),
      run: async quote => {
        const why = await dialogs.prompt({ title: words('declineAsk'), message: words('declineText'), label: words('declineWhy'), confirmText: words('declineGo') });
        if (why === null) return null;
        await decide(quote, 'rejected', { decision_note: why.trim() || null });
        return { text: words('declined') };
      },
    },
    {
      key: 'version', labelKey: 'quoteActions.newVersion', icon: 'las la-code-branch', place: 'menu', needs: 'quote.create',
      fits: quote => !isOne(quote, 'draft'),
      run: async quote => ({ open: { entity: 'quote', id: (await post<Answers['QuoteVersioned']>(quote, 'versions')).quote_id } }),
    },
    {
      key: 'reprice', labelKey: 'quoteActions.reprice', icon: 'las la-sync', place: 'menu', needs: 'quote.update',
      fits: quote => isOne(quote, 'draft'),
      run: async quote => {
        await post(quote, 'reprice', undefined, true);
        return { text: words('repriced') };
      },
    },
    {
      key: 'primary', labelKey: 'quoteActions.makePrimary', icon: 'las la-star', place: 'menu', needs: 'quote.update',
      fits: quote => !!quote['opportunity_ref'] && quote['is_primary'] !== true && !isOne(quote, 'rejected', 'expired'),
      run: async quote => {
        await post(quote, 'primary', undefined, true);
        return { text: words('isPrimary') };
      },
    },
  ];
}
