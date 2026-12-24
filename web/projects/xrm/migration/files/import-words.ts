import { Injectable, inject } from '@angular/core';
import { type ApiError, LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { RECORD_ID, RECORD_VERSION } from './import-fields';
import type { ImportJob, ImportRow, ImportStatus, RowProblem } from './import-jobs.service';

const TONES: Record<ImportStatus, Tone> = {
  uploaded: 'info', staged: 'warning', validated: 'warning', awaiting_approval: 'warning', applying: 'info',
  applied: 'good', failed: 'danger', undoing: 'info', undone: 'neutral', cancelled: 'neutral',
};

/** What can be wrong with a row, as the server names it; each has its words under `imports.problem`. */
export const PROBLEMS: readonly string[] = [
  'invalid', 'invalid_bool', 'invalid_number', 'invalid_choice', 'invalid_id', 'not_importable', 'required', 'too_long', 'unknown_field',
  'missing_lookup', 'ambiguous_lookup', 'ambiguous_match', 'rule_violation', 'forbidden', 'not_found', 'changed_since_validation',
  'duplicate_detected', 'conflict',
];
/** Why an import can stop; each has its words under `imports.fault`. */
export const FAULTS: readonly string[] = ['unclosed_quote', 'not_a_workbook', 'no_such_sheet', 'too_large', 'no_header', 'too_many_rows', 'row_refused', 'gone'];

/** How an import from a file is written. */
@Injectable({ providedIn: 'root' })
export class ImportWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly fields = inject(FieldNames);
  private readonly names = inject(RecordNames);

  say(key: string, params?: Record<string, string | number>): string { return this.lang.translate(`imports.${key}`, params); }
  /** How many of what `key` names. */
  count(key: string, count: number): string { return this.say(key, { count, n: this.format.number(count) }); }

  status(status: ImportStatus): string { return this.say(`status.${status}`); }
  tone(status: ImportStatus): Tone { return TONES[status]; }
  person(id: string): string { return this.names.record(PERSON, id) || this.lang.translate('names.record'); }

  /** What a field holds: a text, a number, a date. */
  kind(type: string): string { return this.lang.translate(`fieldTypes.${type}`); }

  /** A column by its heading; one without a heading by its place. */
  column(name: string): string {
    const place = /^column_(\d+)$/.exec(name)?.[1];
    return place ? this.say('noHeading', { n: this.format.number(Number(place)) }) : name;
  }

  field(entity: string, name: string): string {
    return name === RECORD_ID ? this.say('recordId') : name === RECORD_VERSION ? this.say('version') : this.fields.of(entity, name);
  }

  /** Where a row stands in the file, which starts with the headings. */
  row(no: number): string { return this.format.number(no + 1); }

  /** One thing wrong with a row: the field, what the file says, and why it does not do. */
  problem(entity: string, row: ImportRow, { field, code }: RowProblem): string {
    const what = this.reason(code);
    if (!field) return what;
    const name = this.format.list(field.split(',').map(one => this.field(entity, one)));
    const given = row.given[field];
    return given ? this.say('wrongValue', { field: name, value: given, what }) : this.say('wrong', { field: name, what });
  }

  /** Why an import stopped. */
  stopped({ counts: { fault } }: ImportJob): string {
    if (!fault || !FAULTS.includes(fault.code)) return this.say('fault.other');
    const { line, sheet, rows, columns, most, reason } = fault;
    const number = (value: number | undefined) => this.format.number(value ?? 0);
    return this.say(`fault.${fault.code}`, {
      line: number(line), sheet: sheet ?? '', rows: number(rows), columns: number(columns), most: number(most), why: reason ? this.reason(reason) : '',
    });
  }

  /** What went wrong when somebody pressed a button. */
  refused(error: unknown): string {
    const { status } = error as ApiError;
    return status === 409 ? this.say('movedOn') : status === 403 ? this.say('mayNot') : this.lang.errorText(error as ApiError);
  }

  private reason(code: string): string { return this.say(`problem.${PROBLEMS.includes(code) ? code : 'invalid'}`); }
}
