import { inject } from '@angular/core';
import { ApiComponents, LangService, LocalFormat, SdkService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import type { ActedRecord, RecordAction, RecordValues } from '@attome/xrm/core/entity/data';
import { firstValueFrom } from 'rxjs';

type Answers = ApiComponents['schemas'];

const isOne = (invoice: RecordValues, ...states: string[]): boolean => states.includes(String(invoice['status'] ?? 'draft'));
const isKind = (invoice: RecordValues, ...kinds: string[]): boolean => kinds.includes(String(invoice['kind'] ?? 'invoice'));
/** Made here, by the billing app; not the copy of one that another system keeps. */
const isOurs = (invoice: RecordValues): boolean => 'kind' in invoice && invoice['source'] !== 'external_mirror';
/** With the customer, and still correctable. */
const isIssued = (invoice: RecordValues): boolean =>
  isOurs(invoice) && isOne(invoice, 'issued', 'sent', 'paid', 'overdue') && !isKind(invoice, 'credit_note', 'pro_forma');
const isOwed = (invoice: RecordValues): boolean =>
  isIssued(invoice) && Number(invoice['open_total'] ?? 0) > 0 && !['paid', 'written_off'].includes(String(invoice['payment_status']));

/**
 * What can be done with an invoice. A draft is issued: it gets its number and
 * never changes again, so what is wrong with it is put right by a note.
 */
export function invoiceActions(): RecordAction[] {
  const [sdk, dialogs, lang, format] = [inject(SdkService), inject(DialogService), inject(LangService), inject(LocalFormat)];
  const words = (key: string, params?: Record<string, unknown>) => lang.translate(`invoiceActions.${key}`, params);
  const post = <T>({ id }: ActedRecord, what: string, body?: object): Promise<T> =>
    firstValueFrom(sdk.post<T>(`/api/v1/billing/invoices/${encodeURIComponent(id)}/${what}`, { body }));
  /** Why, in words that stay with the document. Null when the person thought better of it. */
  const reason = async (about: string, params?: Record<string, unknown>): Promise<string | null> =>
    (await dialogs.prompt({
      title: words(`${about}Ask`), message: words(`${about}Text`, params), label: words('reason'), confirmText: words(`${about}Go`),
      validator: value => value.trim() ? null : words('reasonNeeded'),
    }))?.trim() || null;

  return [
    {
      key: 'issue', labelKey: 'invoiceActions.issue', icon: 'las la-check', place: 'main', needs: 'billing.issue', savesFirst: true,
      fits: invoice => isOurs(invoice) && isOne(invoice, 'draft') && !isKind(invoice, 'pro_forma'),
      run: async invoice => {
        if (!await dialogs.confirm({ title: words('issueAsk'), message: words('issueText'), confirmText: words('issueGo') })) return null;
        const { status, invoice_number } = await post<Answers['IssueOutcome']>(invoice, 'issue');
        return status === 'issued' ? { text: words('issued', { number: invoice_number }) } : { tone: 'info', text: words('issueWaits') };
      },
    },
    {
      key: 'convert', labelKey: 'invoiceActions.convert', icon: 'las la-file-invoice', place: 'main', needs: 'invoice.create',
      fits: invoice => isOurs(invoice) && isKind(invoice, 'pro_forma'),
      run: async invoice => ({ open: { entity: 'invoice', id: (await post<Answers['ProFormaConverted']>(invoice, 'convert-pro-forma')).invoice_id } }),
    },
    {
      key: 'payment-link', labelKey: 'invoiceActions.paymentLink', icon: 'las la-link', place: 'button', needs: 'payment_link.create',
      fits: isOwed,
      run: async ({ id }) => {
        const { url, expires_at, payable } = await firstValueFrom(
          sdk.post<Answers['LinkCreated'] & { payable: boolean }>('/api/v1/billing/payment-links', { body: { invoice_id: id } }));
        return payable ? { text: words('payHere', { until: format.day(expires_at) }), link: url } : { tone: 'info', text: words('notPayable') };
      },
    },
    {
      key: 'credit', labelKey: 'invoiceActions.credit', icon: 'las la-undo', place: 'menu', needs: 'billing.credit',
      fits: isIssued,
      run: async invoice => {
        const why = await reason('credit');
        return why ? { open: { entity: 'invoice', id: (await post<Answers['NoteCreated']>(invoice, 'credit-notes', { reason: why })).note_id } } : null;
      },
    },
    {
      key: 'debit', labelKey: 'invoiceActions.debit', icon: 'las la-plus', place: 'menu', needs: 'billing.credit',
      fits: isIssued,
      run: async invoice => {
        const why = await reason('debit');
        return why ? { open: { entity: 'invoice', id: (await post<Answers['NoteCreated']>(invoice, 'debit-notes', { reason: why })).note_id } } : null;
      },
    },
    {
      key: 'write-off', labelKey: 'invoiceActions.writeOff', icon: 'las la-eraser', place: 'menu', needs: 'billing.write_off',
      fits: isOwed,
      run: async invoice => {
        const amount = Number(invoice.values['open_total']);
        const open = format.money(amount, invoice.values['currency'] as string | null, true);
        const why = await reason('writeOff', { amount: open });
        if (!why) return null;
        const { approval_id } = await post<Answers['WriteOffOutcome']>(invoice, 'write-off', { amount, reason: why });
        return approval_id ? { tone: 'info', text: words('writeOffWaits') } : { text: words('writtenOff', { amount: open }) };
      },
    },
    {
      key: 'cancel', labelKey: 'invoiceActions.cancel', icon: 'las la-ban', place: 'menu', danger: true, needs: 'billing.credit',
      fits: isIssued,
      run: async invoice => {
        const why = await reason('cancel');
        if (!why) return null;
        const { status, invoice_number } = await post<Answers['NoteCreated']>(invoice, 'cancel', { reason: why });
        return status === 'issued' ? { text: words('cancelled', { number: invoice_number }) } : { tone: 'info', text: words('cancelWaits') };
      },
    },
  ];
}
