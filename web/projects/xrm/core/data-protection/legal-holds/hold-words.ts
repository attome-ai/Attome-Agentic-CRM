import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import { EntityNames, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import type { LegalHold } from './legal-holds.service';

/** How legal holds are written. */
@Injectable({ providedIn: 'root' })
export class HoldWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`legalHolds.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number): string { return this.say(key, { count, n: this.format.number(count) }); }

  person(id: string): string { return this.names.record(PERSON, id) || this.lang.translate('names.record'); }

  /** The record a hold covers, or all of its type. */
  covers({ entity_logicalname, record_id }: LegalHold): string {
    const type = this.types.label(entity_logicalname);
    return record_id ? this.names.record(entity_logicalname, record_id) || type : this.say('all', { type });
  }

  /** How many of the people who were told have confirmed it; empty when nobody was. */
  people({ people_told, people_confirmed }: LegalHold): string {
    return people_told ? this.say('confirmed', { done: this.format.number(people_confirmed), told: this.format.number(people_told) }) : '';
  }

  fault(error: unknown): string {
    const { kind } = error as ApiError;
    return kind === 'not_found' ? this.say('endedMeanwhile') : this.lang.errorText(error as ApiError);
  }
}
