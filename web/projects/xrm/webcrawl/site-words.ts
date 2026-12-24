import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import type { DialogService } from '@attome/base/dialog';
import type { Tone } from '@attome/base/ui';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import type { Site, SitePage, SiteSettings, SiteStatus, TakenIn } from './sites.service';

/** Every reason a crawl or a page can stop, as the server names it (`attome-webcrawl`); an answer of the site is `http`. */
export const FAULTS = [
  'address', 'client', 'credential', 'errors_in_a_row', 'http', 'interrupted', 'no_answer', 'no_right', 'no_such_site', 'not_taken_in',
  'page_limit', 'private_address', 'redirects', 'robots', 'sitemap', 'timeout', 'too_large',
] as const;

/** How the pages of a site come in: somebody chooses them, all of them do, or none and changes are told. */
export const WAYS = ['choose', 'all', 'watch'] as const;
export type Way = (typeof WAYS)[number];

export const wayOf = ({ import_mode, watch_only }: Pick<SiteSettings, 'import_mode' | 'watch_only'>): Way => (watch_only ? 'watch' : import_mode === 'automatic' ? 'all' : 'choose');
export const ofWay = (way: Way): Pick<SiteSettings, 'import_mode' | 'watch_only'> => ({ import_mode: way === 'all' ? 'automatic' : 'review', watch_only: way === 'watch' });

/** Where a page stands. */
export type PageState =
  | 'published' | 'draft' | 'retired' | 'same' | 'gone' | 'unread' | 'waiting' | 'fileComing' | 'fileRefused' | 'file' | 'noText' | 'otherLanguage' | 'seen' | 'ready';

const PAGE_TONES: Record<PageState, Tone> = {
  published: 'good', draft: 'info', retired: 'neutral', same: 'neutral', gone: 'neutral', unread: 'danger', waiting: 'neutral', fileComing: 'info',
  fileRefused: 'danger', file: 'neutral', noText: 'neutral', otherLanguage: 'neutral', seen: 'neutral', ready: 'accent',
};
const SITE_TONES: Record<SiteStatus, Tone> = { pending: 'neutral', crawling: 'info', completed: 'good', failed: 'danger' };

const isGone = (fault: string | null): boolean => fault === 'http:404' || fault === 'http:410';

export function pageState(page: SitePage, site: Pick<Site, 'languages' | 'watch_only'>): PageState {
  if (page.imported_data_item_ref) return page.item_state === 'published' ? 'published' : page.item_state === 'expired' ? 'retired' : 'draft';
  if (page.alias_of) return 'same';
  if (isGone(page.fault)) return 'gone';
  if (page.status === 'failed') return 'unread';
  if (page.status === 'pending') return 'waiting';
  if (page.status === 'document' && !page.has_text) {
    if (site.watch_only) return 'file';
    if (page.fault) return 'unread';
    return page.file_status === 'rejected' || page.file_status === 'expired' ? 'fileRefused' : page.file_status === 'clean' ? 'noText' : 'fileComing';
  }
  if (!page.has_text) return 'noText';
  if (site.watch_only) return 'seen';
  return site.languages.length && page.language && !site.languages.includes(page.language) ? 'otherLanguage' : 'ready';
}

/** Whether somebody can take the page in, or publish the item it became. */
export const canTake = (state: PageState): boolean => ['ready', 'otherLanguage', 'draft', 'retired'].includes(state);

/** How crawled sites are written. */
@Injectable({ providedIn: 'root' })
export class SiteWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`webcrawl.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number, params: Record<string, string> = {}): string { return this.say(key, { ...params, count, n: this.format.number(count) }); }

  /** An address the way people write it. */
  address(url: string): string { return url.replace(/^https?:\/\//, '').replace(/\/$/, ''); }
  person(id: string): string { return this.names.record(PERSON, id) || this.lang.translate('names.record'); }
  language(code: string | null): string { return code === 'ar' || code === 'en' ? this.say(`language.${code}`) : (code ?? ''); }
  /** How its pages come in and how often it is read. */
  rhythm(site: Site): string { return this.say('rhythm', { way: this.say(`way.${wayOf(site)}`), often: this.say(`often.${site.schedule}`) }); }

  isRunning({ status }: Site): boolean { return status === 'pending' || status === 'crawling'; }
  tone({ status, last_error }: Site): Tone { return status === 'completed' && last_error ? 'warning' : SITE_TONES[status]; }
  pageTone(state: PageState): Tone { return PAGE_TONES[state]; }

  /** Why a page or a whole site could not be read, or what a crawl left undone. */
  fault(code: string | null): string {
    if (!code) return '';
    const [name, detail = ''] = code.split(':');
    const n = Number(detail);
    if (name === 'http') return this.say(`answer.${n === 401 || n === 403 ? 'refused' : n === 404 || n === 410 ? 'gone' : n === 429 ? 'busy' : n >= 500 ? 'broken' : 'other'}`, { status: detail });
    if (!(FAULTS as readonly string[]).includes(name)) return this.say('fault.other');
    return this.say(`fault.${name}`, { n: name === 'too_large' ? this.format.bytes(n) : this.format.number(n) });
  }

  /** What stands below the state of a page. */
  pageNote(page: SitePage, state: PageState, same: string | undefined): string {
    if (state === 'same') return same ?? '';
    if (state !== 'gone' && page.fault) return this.fault(page.fault);
    return page.missing_count > 0 && page.imported_data_item_ref ? this.count('notFound', page.missing_count) : '';
  }

  taken({ imported_count, updated_count, aliased_count }: TakenIn, published: boolean): string {
    const parts = published
      ? [[imported_count + updated_count, 'donePublished']] as const
      : [[imported_count, 'doneDrafts'], [updated_count, 'doneUpdated']] as const;
    const said = [...parts, [aliased_count, 'doneSame'] as const].flatMap(([many, key]) => (many ? this.count(key, many) : []));
    return said.join(' ') || this.say('doneNothing');
  }

  asksToStop(dialogs: DialogService, site: Site): Promise<boolean> {
    return dialogs.confirm({ title: this.say('stopAsk', { site: this.address(site.url) }), message: this.say('stopText'), confirmText: this.say('stop'), variant: 'danger' });
  }

  /** What went wrong when somebody pressed a button. */
  refused(error: unknown): string {
    const { kind } = error as ApiError;
    return kind === 'version_conflict' ? this.say('changedMeanwhile') : kind === 'unavailable' ? this.say('off') : this.lang.errorText(error as ApiError);
  }
}
