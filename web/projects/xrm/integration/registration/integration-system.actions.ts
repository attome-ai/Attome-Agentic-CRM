import { inject } from '@angular/core';
import { LangService, SdkService } from '@attome/base';
import type { SelectionAction } from '@attome/xrm/core/entity';
import { mergeMap, of, throwError } from 'rxjs';

/**
 * "Test connection" on the list of connected systems: the server calls the
 * system's address, and refuses one inside its own network
 * (`attome-integration/src/admin.rs`). One system at a time, since what comes
 * back is about that one.
 */
export function integrationSystemActions(): SelectionAction[] {
  return [{
    key: 'integration-test-connection',
    labelKey: 'connectedSystems.test',
    doneKey: 'connectedSystems.works',
    isVisible: rows => rows.length === 1,
    run: id => {
      const lang = inject(LangService);
      return inject(SdkService)
        .post<{ ok: boolean; detail: string | null }>(`/api/v1/admin/integrations/systems/${id}/test-connection`, { body: {} })
        .pipe(mergeMap(({ ok, detail }) => (ok
          ? of(true)
          : throwError(() => ({ kind: 'validation', message: lang.translate('connectedSystems.fails', { detail: detail ?? '' }).trim() })))));
    },
  }];
}
