import { inject, Injectable, InjectionToken } from '@angular/core';
import { Observable } from 'rxjs';
import { ATTOME_CONFIG, SdkService } from '@attome/base';
import type { ApiComponents, Page } from '@attome/base';

/**
 * AE2-T4 — the extension admin routes (`attome_api::extension_admin`,
 * automation administrators): every version of every extension, and an
 * extension's latest runs with their time, fuel, result and log lines
 * (secrets already masked by the server).
 */
export type ExtensionVersion = ApiComponents['schemas']['ExtensionVersion'];
export type ExtensionRun = ApiComponents['schemas']['ExtensionRun'];
/** AE2-T4: where in its source a failed run stopped. */
export type SourcePlace = ApiComponents['schemas']['SourcePlace'];

/** AE2-T4: the part of `EventSource` the live tail uses, so a test can supply its own. */
export interface RunTailSource {
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void): void;
  close(): void;
}

/** AE2-T4: how the screen opens a live tail: the browser's `EventSource`, or a test's fake. */
export const EXTENSION_RUN_TAIL = new InjectionToken<(url: string) => RunTailSource>('EXTENSION_RUN_TAIL', {
  providedIn: 'root',
  factory: () => (url: string) => new EventSource(url, { withCredentials: true }),
});

/** One log line of a run, as the server stores it. */
export interface ExtensionLogLine {
  level: string;
  message: string;
}

@Injectable({ providedIn: 'root' })
export class ExtensionAdminService {
  private readonly sdk = inject(SdkService);
  private readonly config = inject(ATTOME_CONFIG, { optional: true });
  private readonly openTail = inject(EXTENSION_RUN_TAIL);

  /** `GET /api/v1/admin/extensions`: every version, by name and newest first. */
  versions(): Observable<Page<ExtensionVersion>> {
    return this.sdk.get<Page<ExtensionVersion>>('/api/v1/admin/extensions');
  }

  /** `GET /api/v1/admin/extensions/{name}/runs`: the latest 200 runs, newest first. */
  runs(name: string): Observable<Page<ExtensionRun>> {
    return this.sdk.get<Page<ExtensionRun>>(
      `/api/v1/admin/extensions/${encodeURIComponent(name)}/runs`,
    );
  }

  /**
   * AE2-T4 — `GET /api/v1/admin/extensions/{name}/runs/live`: a Server-Sent
   * Events stream with a `run` event for each new run. The caller closes it.
   */
  tail(name: string): RunTailSource {
    return this.openTail(
      `${this.config?.apiUrl ?? ''}/api/v1/admin/extensions/${encodeURIComponent(name)}/runs/live`,
    );
  }
}
