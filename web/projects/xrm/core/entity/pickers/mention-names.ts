import { Injectable, inject } from '@angular/core';
import { LangService, SdkService } from '@attome/base';
import type { MentionCandidate, MentionSearch, Mentioned } from '@attome/base/ui';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { catchError, forkJoin, map, of } from 'rxjs';
import { RecordSearch } from './record-search';

const TEAM = 'team';

/** What a search over every record type answers (`GET /api/v1/search`). */
interface Found { items: { entity_logicalname: string; record_id: string; title?: string | null }[] }

/** Whom and what a text can name with `@`, and what each of them is called. */
@Injectable({ providedIn: 'root' })
export class MentionNames {
  private readonly records = inject(RecordSearch);
  private readonly sdk = inject(SdkService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);

  /** People, teams and, from two letters on, records. A source this person may not read adds nothing. */
  readonly search: MentionSearch = query => {
    const text = query.trim();
    const none = of([] as MentionCandidate[]);
    const named = (kind: 'user' | 'team', most: number) => this.records.find(kind === 'user' ? PERSON : TEAM, text, [], most).pipe(
      map(found => found.map((one): MentionCandidate => ({ kind, id: one.value, label: one.label, detail: one.note ?? undefined }))),
      catchError(() => none),
    );
    const anything = text.length < 2 ? none : this.sdk.get<Found>('/api/v1/search', { query: { q: text, page_size: '5' } }).pipe(
      map(found => found.items.filter(hit => hit.title && hit.entity_logicalname !== PERSON && hit.entity_logicalname !== TEAM)
        .map((hit): MentionCandidate => ({
          kind: 'record', entity: hit.entity_logicalname, id: hit.record_id, label: hit.title ?? '',
          detail: this.names.type(hit.entity_logicalname)?.name,
        }))),
      catchError(() => none),
    );
    return forkJoin([named('user', 5), named('team', 3), anything]).pipe(map(all => all.flat()));
  };

  /** Its name: undefined while on its way, null or empty when there is none to show. */
  known(m: Mentioned): string | null | undefined {
    return this.names.record(m.kind === 'record' ? m.entity : m.kind === 'team' ? TEAM : PERSON, m.id);
  }

  /** Its name, or the words for not having one. */
  of(m: Mentioned): string {
    const name = this.known(m);
    if (name === undefined) return '…';
    return name || this.lang.translate(name === '' ? 'names.unnamed' : m.kind === 'user' ? 'names.person' : 'names.record');
  }
}
