import type { EnvironmentProviders, Provider } from '@angular/core';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { NEVER, Observable, of } from 'rxjs';
import { vi } from 'vitest';
import { menuProviders } from './menu';

/** A record type and one of its records, as a test sets them up. */
export interface TestRecord {
  /** The record type's API name. */
  entity: string;
  /** What it is called. */
  name?: string;
  fields: FieldSchema[];
  /** What the record holds; its id is always `r1`. */
  data?: Record<string, unknown>;
  schema?: Partial<EntitySchema>;
}

/**
 * What a record's page needs in a test: a stubbed server that knows the
 * record type and its record `r1`, takes a save, and leaves every other
 * question open. `answers` are more answers by path, those to a post with
 * `post ` before it. `asked` is every path read, `sent` everything posted.
 */
export function recordProviders(record: TestRecord, answers: Record<string, (body?: unknown) => Observable<unknown>> = {}) {
  let version = 1;
  const body = () => ({ id: 'r1', entity_id: 'e1', data: { id: 'r1', ...record.data }, row_version: version, created_at: '', updated_at: '' });
  const asked: string[] = [];
  const get = (path: string): Observable<unknown> => {
    asked.push(path);
    if (answers[path]) return answers[path]();
    if (path === `/api/v1/schema/${record.entity}`) {
      return of({ id: 'e1', name: record.name ?? record.entity, plural_name: `${record.name ?? record.entity}s`, fields: record.fields, relationships: [], ...record.schema });
    }
    return path === `/api/v1/${record.entity}/r1` ? of(body()) : NEVER;
  };
  const sent: [string, unknown][] = [];
  const post = (path: string, values?: unknown): Observable<unknown> => {
    sent.push([path, values]);
    return answers[`post ${path}`]?.(values) ?? NEVER;
  };
  const patch = vi.fn((_path: string, values: Record<string, unknown>): Observable<unknown> => {
    record.data = { ...record.data, ...values };
    version += 1;
    return of(body());
  });
  const providers: (EnvironmentProviders | Provider)[] = menuProviders(undefined, { get, post, patch });
  return { providers, asked, sent, patch };
}
