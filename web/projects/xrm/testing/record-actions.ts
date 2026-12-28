import { TestBed } from '@angular/core/testing';
import { SdkService } from '@attome/base';
import { DialogService, type PromptOptions } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { RecordActionsFactory, RecordActionResult, RecordValues } from '@attome/xrm/core/entity/data';
import { Observable, of } from 'rxjs';
import { vi } from 'vitest';
import { pageProviders } from './page-providers';

/** One thing sent to the server: where, what, and for which version of the record. */
export interface SentThing {
  to: string;
  body?: unknown;
  version?: number;
}

/**
 * The buttons of a record type, tried without a page around them, on record
 * `r1` in its version 4. `answers` are the server's, by path (an Observable is
 * given as it is); a changed record has the next version. `says` is what the person does when asked: `sure` for a
 * yes-or-no question, `words` for one with a box, null for "Cancel".
 */
export function tryActions(make: RecordActionsFactory, answers: Record<string, unknown> = {}, says: { sure?: boolean; words?: string | null } = {}) {
  const sent: SentThing[] = [];
  const post = (path: string, options?: { body?: unknown }, write?: { ifMatch?: number }): Observable<unknown> => {
    sent.push({ to: path, body: options?.body, version: write?.ifMatch });
    const answer = answers[path];
    return answer instanceof Observable ? answer : of(answer ?? {});
  };
  const update = (entity: string, id: string, body: unknown, version: number): Observable<unknown> => {
    sent.push({ to: `${entity}/${id}`, body, version });
    return of({ row_version: version + 1 });
  };
  const confirm = vi.fn(() => Promise.resolve(says.sure ?? true));
  const prompt = vi.fn((_question: PromptOptions) => Promise.resolve(says.words === undefined ? 'Sara' : says.words));
  TestBed.configureTestingModule({
    providers: [
      ...pageProviders({}),
      { provide: SdkService, useValue: { post } },
      { provide: EntityService, useValue: { update } },
      { provide: DialogService, useValue: { confirm, prompt } },
    ],
  });
  const actions = TestBed.runInInjectionContext(make);
  return {
    actions, sent, confirm, prompt,
    /** Those that fit a record with these values, in their order. */
    fitting: (values: RecordValues): string[] => actions.filter(action => action.fits(values)).map(action => action.key),
    run: (key: string, values: RecordValues = {}): Promise<RecordActionResult | null> =>
      actions.find(action => action.key === key)!.run({ id: 'r1', values, version: 4 }),
  };
}
