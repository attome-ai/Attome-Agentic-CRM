import { type Provider, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { type ApiError, apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { StepUpService } from '@attome/base/step-up';
import { AccessService } from '@attome/xrm/core/access/data';
import { AdminService, FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { type Observable, defer, isObservable, of, throwError } from 'rxjs';
import { vi } from 'vitest';

import { pageProviders } from './page-providers';

/** Two record types. */
export const TYPES = [{ id: 't1', logicalname: 'account', name: 'Account' }, { id: 't2', logicalname: 'lead', name: 'Lead' }];

export interface AdminPageOptions {
  /** The features that are switched on. */
  features?: string[];
  /** A write whose path starts like this is answered with a conflict. */
  refuse?: string;
  holds?: (privilege: string) => boolean;
  providers?: Provider[];
}

/**
 * A stand-in for one part of the administration: `answers` by what follows
 * `root` in the address, those of writes with the verb before it (`'post x'`),
 * lists and single answers alike; a write that fails is an `Observable` that does. Everything that is sent is kept in `sent` as
 * `[verb, path, body]`, what is read in `asked`. Outside of `root` there is nothing.
 */
export function adminPage(root: string, answers: Record<string, unknown>, { features = [], refuse, holds = () => true, providers = [] }: AdminPageOptions = {}) {
  const all: Record<string, unknown> = { ...answers };
  const sent: [string, string, unknown?][] = [];
  const read = (path: string): Observable<unknown> => {
    const name = path.replace(root, '');
    return name in all ? of(all[name]) : throwError(() => apiErrorOf(404, { error: 'not_found', message: name }, null));
  };
  // As with the real one, nothing is sent before somebody listens for the answer.
  const write = (verb: string) => (path: string, body?: unknown, ...more: unknown[]): Observable<unknown> => defer(() => {
    const name = path.replace(root, '');
    sent.push(more.length ? [verb, name, body, ...more] as [string, string, unknown] : body === undefined ? [verb, name] : [verb, name, body]);
    if (refuse && name.startsWith(refuse)) return throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null));
    const answer = all[`${verb} ${name}`] ?? {};
    return isObservable(answer) ? answer : of(answer);
  });
  const asked: [string, unknown][] = [];
  const api = {
    get: vi.fn((path: string, query?: unknown) => { asked.push([path.replace(root, ''), query]); return path.startsWith(root) ? read(path) : of({ items: [], fields: [], attributes: [] }); }),
    getAllPages: vi.fn((path: string, query?: unknown) => { asked.push([path.replace(root, ''), query]); return path.startsWith(root) ? read(path) : of([]); }),
    post: write('post'), put: write('put'), patch: write('patch'), delete: (path: string) => write('delete')(path),
  };
  const confirm = vi.fn((_question: { title?: string; message: string }) => Promise.resolve(true));
  const stepUp = vi.fn((_what: string, ask: () => unknown) => ask());
  const flags = { known: signal(true), problem: signal<Partial<ApiError> | null>(null), ensureLoaded: vi.fn(), flags: () => ({}), isOn: (key: string) => features.includes(key), refresh: vi.fn(() => of(undefined)), listAdmin: () => of({ items: [] as unknown[] }), putAdmin: vi.fn(() => of({})) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]), ...pageProviders(api),
      { provide: AdminService, useValue: { listEntities: () => of(TYPES), listCalendars: () => of([]), getSidebar: () => of([]) } },
      { provide: FeatureFlagsService, useValue: flags },
      { provide: DialogService, useValue: { confirm } },
      { provide: StepUpService, useValue: { run: stepUp } },
      { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: holds } },
      ...providers,
    ],
  });
  return { all, api, sent, asked, confirm, stepUp, flags };
}
