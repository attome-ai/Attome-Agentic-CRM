import { inject } from '@angular/core';
import { ApiComponents, LangService, SdkService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { RecordAction, RecordValues } from '@attome/xrm/core/entity/data';
import { firstValueFrom } from 'rxjs';

const isOne = (order: RecordValues, ...states: string[]): boolean => states.includes(String(order['status'] ?? 'draft'));

/** What can be done with an order: confirmed, its prices stand and its invoice is asked for; or it is cancelled. */
export function orderActions(): RecordAction[] {
  const [sdk, records, dialogs, lang] = [inject(SdkService), inject(EntityService), inject(DialogService), inject(LangService)];
  const words = (key: string) => lang.translate(`orderActions.${key}`);
  return [
    {
      key: 'confirm', labelKey: 'orderActions.confirm', icon: 'las la-check', place: 'main', needs: 'order.update',
      fits: order => isOne(order, 'draft'),
      run: async ({ id }) => {
        if (!await dialogs.confirm({ title: words('confirmAsk'), message: words('confirmText'), confirmText: words('confirm') })) return null;
        const done = await firstValueFrom(sdk.post<ApiComponents['schemas']['OrderConfirmed']>(`/api/v1/sales/orders/${encodeURIComponent(id)}/confirm`));
        return { text: words(done.invoice_request_id ? 'confirmedWithInvoice' : 'confirmed') };
      },
    },
    {
      key: 'cancel', labelKey: 'orderActions.cancel', icon: 'las la-ban', place: 'menu', danger: true, needs: 'order.update',
      fits: order => isOne(order, 'draft', 'confirmed'),
      run: async ({ id, version }) => {
        const sure = await dialogs.confirm({
          title: words('cancelAsk'), message: words('cancelText'), confirmText: words('cancel'), cancelText: words('keep'), variant: 'danger',
        });
        if (!sure) return null;
        await firstValueFrom(records.update('order', id, { status: 'cancelled' }, version));
        return { text: words('cancelled') };
      },
    },
  ];
}
