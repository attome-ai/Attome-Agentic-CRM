import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, newId } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable, catchError, firstValueFrom, from, ignoreElements, lastValueFrom, mergeMap, of, toArray } from 'rxjs';

/** Seconds "Deleted. Undo" stays, and so does what an action says when it is done. */
export const UNDO_SECONDS = 8;
/** How many records are changed at the same moment. */
const AT_ONCE = 4;

/**
 * Takes records out of a list and puts them back. It asks first, says what
 * would go with them or what holds them, and offers to undo. Every method
 * answers whether anything changed.
 */
@Injectable()
export class RecordRemoval {
  private readonly entities = inject(EntityService);
  private readonly dialogs = inject(DialogService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly busy = signal(false);
  /** The last delete, for as long as it can be undone. */
  readonly offer = signal<{ operation: string; count: number } | null>(null);
  /** What the last action came to. */
  readonly done = signal<string | null>(null);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** Moves records to the recycle bin, all under one operation, so Undo brings all of them back. */
  async remove(entity: string, ids: readonly string[]): Promise<boolean> {
    // The preview is a courtesy; the delete itself still checks everything.
    const impact = await firstValueFrom(this.entities.deleteImpact(entity, [...ids])).catch(() => null);
    if (impact?.blocked_by.length) {
      this.fail(this.lang.translate('recordList.delete.blocked', { details: await this.names.countedTypes(impact.blocked_by) }));
      return false;
    }
    const message = [
      this.counted('recordList.delete.ask', ids.length),
      !impact ? this.lang.translate('recordList.delete.unchecked')
        : impact.cascades.length ? this.lang.translate('recordList.delete.cascades', { details: await this.names.countedTypes(impact.cascades) }) : '',
    ].filter(Boolean).join(' ');
    const title = this.counted('recordList.delete.title', ids.length);
    const confirmText = this.lang.translate('recordList.delete.go');
    let reason: string | undefined;
    if (impact?.reason_required) {
      const given = await this.dialogs.prompt({
        title, message, confirmText,
        label: this.lang.translate('recordList.delete.reason'),
        validator: value => (value.trim() ? null : this.lang.translate('recordList.delete.reasonNeeded')),
      });
      if (!given?.trim()) return false;
      reason = given.trim();
    } else if (!(await this.dialogs.confirm({ title, message, confirmText, variant: 'danger' }))) return false;
    const operationId = newId();
    const gone = await this.each(ids, id => this.entities.delete(entity, id, { operationId, reason }));
    if (gone) this.canUndo(operationId, gone);
    return gone > 0;
  }

  /** Puts records that are out of use back in use. */
  async restore(entity: string, ids: readonly string[]): Promise<boolean> {
    return (await this.each(ids, id => this.entities.restore(entity, id))) > 0;
  }

  async removeForGood(entity: string, ids: readonly string[]): Promise<boolean> {
    const sure = await this.dialogs.confirm({
      title: this.counted('recordList.erase.title', ids.length),
      message: this.lang.translate('recordList.erase.ask'),
      confirmText: this.lang.translate('recordList.erase.go'),
      variant: 'danger',
    });
    return sure && (await this.each(ids, id => this.entities.hardDelete(entity, id))) > 0;
  }

  /** Does the same to each record, a few at a time. What failed is said once; answers how many it worked for. */
  async each(ids: readonly string[], act: (id: string) => Observable<unknown>): Promise<number> {
    if (!ids.length || this.busy()) return 0;
    this.busy.set(true);
    const problems = await lastValueFrom(from(ids).pipe(
      mergeMap(id => act(id).pipe(ignoreElements(), catchError((error: ApiError) => of(this.lang.errorText(error)))), AT_ONCE),
      toArray(),
    ));
    this.busy.set(false);
    if (problems.length) {
      const why = this.format.list([...new Set(problems)]);
      this.fail(ids.length === 1 ? why : this.lang.translate('recordList.someFailed', { count: problems.length, n: this.format.number(problems.length), why }));
    }
    return ids.length - problems.length;
  }

  async undo(): Promise<boolean> {
    const offer = this.offer();
    if (!offer) return false;
    this.dismiss();
    try {
      const { failed } = await firstValueFrom(this.entities.restoreOperation(offer.operation));
      if (failed.length) this.fail(this.counted('recordList.delete.notAllBack', failed.length));
      return true;
    } catch (error) {
      this.fail(this.lang.errorText(error as ApiError));
      return false;
    }
  }

  dismiss(): void {
    clearTimeout(this.timer);
    this.offer.set(null);
    this.done.set(null);
  }

  tell(text: string): void {
    this.dismiss();
    this.done.set(text);
    this.timer = setTimeout(() => this.dismiss(), UNDO_SECONDS * 1000);
  }

  private canUndo(operation: string, count: number): void {
    this.dismiss();
    this.offer.set({ operation, count });
    this.timer = setTimeout(() => this.dismiss(), UNDO_SECONDS * 1000);
  }

  private counted(key: string, count: number): string {
    return this.lang.translate(key, { count, n: this.format.number(count) });
  }

  private fail(message: string): void {
    void this.dialogs.error({ title: this.lang.translate('recordList.failed'), message });
  }
}
