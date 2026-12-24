import { Injector, inject } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { LangService, UnsavedWork } from '@attome/base';

/** The parts of a query that say which thing a page shows. */
const WHICH = ['id', 'pageId'];

/** Whether another address is another thing: the next page of the same list is not, another record is. Pure. */
export function leaves(from: string, to: string): boolean {
  const [now, next] = [from, to].map(address => new URL(address, 'http://here'));
  return now.pathname !== next.pathname || WHICH.some(name => now.searchParams.get(name) !== next.searchParams.get(name));
}

/**
 * Leaving a page with unsaved work asks first. The question's code is only
 * fetched when there is something to ask.
 */
export const keepsUnsavedWork: CanDeactivateFn<unknown> = async (_page, _route, now, next) => {
  if (!inject(UnsavedWork).any() || !leaves(now.url, next.url)) return true;
  const injector = inject(Injector);
  const lang = injector.get(LangService);
  const { DialogService } = await import('@attome/base/dialog');
  return injector.get(DialogService).confirm({
    title: lang.translate('xrmForm.unsaved'),
    message: lang.translate('xrmForm.unsavedText'),
    confirmText: lang.translate('xrmForm.leave'),
    cancelText: lang.translate('xrmForm.stay'),
    variant: 'warning',
  });
};
