import { Injectable, inject, signal } from '@angular/core';
import { ApiError, LangService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ViewAdminService } from '@attome/xrm/core/query/data';
import { Observable, firstValueFrom } from 'rxjs';
import type { ListQuery } from './list-query';

/** The views a person makes for themselves: keep what the list shows now, share it, take it away. */
@Injectable()
export class OwnViews {
  private readonly service = inject(ViewAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  readonly busy = signal(false);

  /** Keeps what the list shows now under a name. */
  async save(query: ListQuery): Promise<void> {
    const returned = query.returned();
    if (!returned || this.busy()) return;
    const name = (await this.dialogs.prompt({
      title: this.lang.translate('recordList.view.save'),
      label: this.lang.translate('recordList.view.name'),
      confirmText: this.lang.translate('recordList.view.keep'),
    }))?.trim();
    if (!name) return;
    const { columns, metadata } = query.asSaved();
    await this.send(this.service.createMine({
      name, icon: query.view()?.icon || 'las la-list', entity: query.entity(), sql_query_ref: returned.id,
      table_definition: columns, kind: 'list', view_metadata: metadata,
    }), ({ id, icon, kind, view_metadata, scope }) => {
      query.views.update(views => [...(views ?? []), { id, name, icon, kind, view_metadata, scope, is_default: false, is_mine: true }]);
      query.choose(id);
    });
  }

  /** Lets everybody who may see these records use the view too. */
  async share(query: ListQuery): Promise<void> {
    const view = query.view();
    if (!view || this.busy()) return;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('recordList.view.shareTitle', { name: view.name }),
      message: this.lang.translate('recordList.view.shareAsk'),
      confirmText: this.lang.translate('recordList.view.share'),
      variant: 'primary',
    });
    if (sure) await this.send(this.service.share(view.id), () => query.load());
  }

  async remove(query: ListQuery): Promise<void> {
    const view = query.view();
    if (!view || this.busy()) return;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('recordList.view.removeTitle', { name: view.name }),
      message: this.lang.translate('recordList.view.removeAsk'),
      confirmText: this.lang.translate('recordList.view.remove'),
      variant: 'danger',
    });
    if (!sure) return;
    await this.send(this.service.deleteMine(view.id), () => {
      query.views.update(views => (views ?? []).filter(each => each.id !== view.id));
      query.choose(null);
    });
  }

  /** Goes on with the answer; what did not work is said. */
  private async send<T>(request: Observable<T>, then: (answer: T) => void): Promise<void> {
    this.busy.set(true);
    try {
      then(await firstValueFrom(request));
    } catch (error) {
      void this.dialogs.error({ title: this.lang.translate('recordList.failed'), message: this.lang.errorText(error as ApiError) });
    } finally {
      this.busy.set(false);
    }
  }
}
