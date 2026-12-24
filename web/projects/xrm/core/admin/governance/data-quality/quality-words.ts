import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import type { Dimension, ProblemState } from './data-quality.service';

const TONES: Readonly<Record<ProblemState, Tone>> = { open: 'warning', in_progress: 'info', fixed: 'good', accepted: 'neutral', resolved: 'good' };

/** How scores and problems of the stored data are written. */
@Injectable({ providedIn: 'root' })
export class QualityWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly types = inject(EntityNames);
  private readonly fields = inject(FieldNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`dataQuality.${key}`, params); }

  type(entity: string): string { return this.types.label(entity); }
  field(entity: string, name: string): string { return this.fields.of(entity, name); }
  dimension(one: Dimension): string { return this.say(`dimension.${one}`); }

  /** A score of 0 to 100; one just short of it never reads as 100%. */
  score(value: number): string {
    return value > 99 && value < 100 ? this.format.percent(Math.floor(value * 10) / 1000, 1) : this.format.percent(value / 100);
  }
  /** How many days, or how many of anything `key` names. */
  count(key: string, count: number): string { return this.say(key, { count, n: this.format.number(count) }); }

  state(state: ProblemState): string { return this.say(`state.${state}`); }
  tone(state: ProblemState): Tone { return TONES[state]; }
  /** Which value a record lacks. */
  missing(entity: string, field: string): string { return this.say('problem.missing', { field: this.field(entity, field) }); }

  /** Why the server refused; somebody else's change of the same rule in this page's own words. */
  fault(error: unknown): string {
    return (error as ApiError).code === 'version_conflict' ? this.say('changedMeanwhile') : this.lang.errorText(error as ApiError);
  }
}
