import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import type { DataRequest, RequestKind } from './data-requests.service';

/** What a copy or an erasure always covers besides records. */
const LISTS = new Set(['memory', 'audit_consent', 'webportal_consent', 'dsr_copy']);

const TONES: Record<DataRequest['status'], Tone> = { pending: 'info', blocked: 'danger', fulfilled: 'good', rejected: 'neutral' };

/** Still to be answered. */
export function waits({ status }: DataRequest): boolean { return status === 'pending' || status === 'blocked'; }

/** How requests about personal data are written. */
@Injectable({ providedIn: 'root' })
export class RequestWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`dataRequests.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number): string { return this.say(key, { count, n: this.format.number(count) }); }

  kind(kind: RequestKind): string { return this.say(`kind.${kind}`); }
  state({ status }: DataRequest): string { return this.say(`status.${status}`); }
  tone({ status }: DataRequest): Tone { return TONES[status] ?? 'neutral'; }

  /** A record type, or a list that is always part of the answer. */
  thing(name: string): string { return LISTS.has(name) ? this.say(`list.${name}`) : this.types.label(name); }

  /** Why the server refused: most often somebody else has answered meanwhile. */
  fault(error: unknown): string {
    const { status } = error as ApiError;
    return status === 409 ? this.say('answeredMeanwhile') : this.lang.errorText(error as ApiError);
  }
}
