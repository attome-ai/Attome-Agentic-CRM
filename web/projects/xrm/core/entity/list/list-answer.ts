import { Signal, computed, effect, inject, untracked } from '@angular/core';
import type { EntityRecord } from '@attome/xrm';
import { listRecord } from '@attome/xrm/core/entity/data';
import { Answer, QueryExecResponse, QueryFilter, QueryService, answerTo } from '@attome/xrm/core/query/data';
import type { ListQuery } from './list-query';

export interface ListAnswer extends Answer<QueryExecResponse> {
  /** The records as last read; `null` until the first answer. */
  readonly records: Signal<readonly EntityRecord[] | null>;
}

/**
 * The records of a list, `size` at a time, asked for again whenever the list
 * is narrowed, sorted or read again. `also` narrows them further, to the days
 * a calendar shows; `null` there means it is not time to ask yet. Call it
 * while the component is made.
 */
export function answerOf(query: () => ListQuery, size: () => number, also: () => readonly QueryFilter[] | null = () => []): ListAnswer {
  const queries = inject(QueryService);
  const question = computed(() => {
    const request = query().request();
    const more = also();
    return request && more && { request, size: size(), more };
  });
  const answer = answerTo(question, ({ request, size: most, more }) => queries.list(request, most, more));
  effect(() => {
    const value = answer.value();
    if (value) untracked(() => query().take(value));
  });
  // A page past the last one: records were deleted, or the address is old.
  effect(() => {
    const found = answer.value()?.data;
    const last = Math.max(1, Math.ceil((found?.total ?? 0) / size()));
    if (found && found.total !== null && !found.records.length && found.page > last) untracked(() => query().turnTo(last));
  });
  return { ...answer, records: computed(() => answer.value()?.data.records.map(listRecord) ?? null) };
}
