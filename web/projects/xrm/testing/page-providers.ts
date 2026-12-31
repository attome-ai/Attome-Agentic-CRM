import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { ATTOME_CONFIG, AuthService, LangService, LocalFormat, SdkService, UserPreferencesService } from '@attome/base';
import { RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable, map, of } from 'rxjs';
import { sdkFromApi } from './sdk-from-api';

/** The menu stays empty unless a test answers for it: most stubbed servers give every question the same answer. */
function withMenu(server: { get: (path: string, options?: object) => unknown }): unknown {
  const { get } = server;
  return { ...server, get: (path: string, options?: object) => {
    const answer = get(path, options);
    if (path !== '/api/v1/sidebar/get') return answer;
    return answer instanceof Observable ? answer.pipe(map(items => Array.isArray(items) ? items : [])) : of([]);
  } };
}

/** What the test of a page needs: a stubbed server, English, UTC, and names by id. */
export function pageProviders(api: Record<string, unknown>, me = 'u-9') {
  const lang = {
    translate: (key: string, params?: Record<string, unknown>) => params ? `${key} ${Object.values(params).join(' ')}` : key,
    current: signal('en'),
    intlLocale: () => 'en-GB',
    isRtl: () => false,
    errorText: () => 'words for the error',
    reasonText: (message: string) => message,
  };
  return [
    provideRouter([]),
    { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } },
    { provide: SdkService, useValue: withMenu(sdkFromApi(api) as Parameters<typeof withMenu>[0]) },
    { provide: AuthService, useValue: { userId: () => me, isLoggedIn: () => false } },
    { provide: LangService, useValue: lang },
    { provide: UserPreferencesService, useValue: { timezone: () => 'UTC', calendar: () => null, digits: () => null } },
    { provide: RecordNames, useValue: { record: (_: string, id: string) => `name of ${id}`, type: (name: string) => ({ name, given_name: name }),
      countedTypes: async (rows: { entity: string; count: number }[]) => rows.map(row => `${row.count} ${row.entity}`).join(', ') } },
    LocalFormat,
  ];
}
