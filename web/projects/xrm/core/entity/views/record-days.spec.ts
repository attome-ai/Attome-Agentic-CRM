import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TestList, listProviders, openedList, testAnswer, testColumn, testField, testView } from '../../../testing/list';
import { listRecord } from '@attome/xrm/core/entity/list';
import { RecordDays } from './record-days';

describe('RecordDays', () => {
  function setUp(list: TestList) {
    TestBed.configureTestingModule({ providers: listProviders(list).providers });
    const query = openedList();
    query.take(testAnswer(list));
    return { query, days: TestBed.inject(RecordDays), rows: (list.rows ?? []).map(listRecord) };
  }
  const by = (view_metadata: Record<string, unknown>) => [testView({ kind: 'calendar', view_metadata })];

  it('asks for what goes on between two days, also when it began before or ends after', () => {
    const { query, days } = setUp({ views: by({ start_field: 'start_date', end_field: 'end_date' }), fields: [testField('start_date', 'date'), testField('end_date', 'date')] });
    expect(days.between(query, '2026-08-01', '2026-08-31')).toEqual([
      { field: 'end_date', op: 'gte', value: '2026-08-01' }, { field: 'start_date', op: 'lt', value: '2026-09-01' },
    ]);
  });

  it('compares a moment with the start of the viewer\'s day', () => {
    const { query, days } = setUp({ views: by({ start_field: 'starts_at' }), fields: [testField('starts_at', 'date_time')] });
    expect(days.between(query, '2026-08-01', '2026-08-01')).toEqual([
      { field: 'starts_at', op: 'gte', value: '2026-08-01T00:00:00.000Z' }, { field: 'starts_at', op: 'lt', value: '2026-08-02T00:00:00.000Z' },
    ]);
  });

  it('puts records on their days, the earliest first, and leaves out those without a start', () => {
    const { query, days, rows } = setUp({
      views: by({ start_field: 'starts_at', end_field: 'ends_at', color_field: 'status' }),
      fields: [testField('starts_at', 'date_time'), testField('ends_at', 'date_time'), testField('status')],
      columns: [testColumn('name')],
      rows: [
        { id: 'b', name: 'Fair', starts_at: '2026-08-20T08:00:00Z', ends_at: '2026-08-22T16:00:00Z', status: 'overdue' },
        { id: 'a', name: '', starts_at: '2026-08-03T09:30:00Z', ends_at: '2026-08-01T00:00:00Z' },
        { id: 'c', name: 'Some day', starts_at: null },
      ],
    });
    expect(days.of(query, rows).map(({ record, title, from, to, time, tone }) => [record.id, title, from, to, time, tone])).toEqual([
      // An end before its start is a mistake: it stands on the day it starts.
      ['a', 'names.unnamed', '2026-08-03', '2026-08-03', '09:30', 'neutral'],
      ['b', 'Fair', '2026-08-20', '2026-08-22', '08:00', 'danger'],
    ]);
  });

  it('places nothing while nobody said by which day', () => {
    const { query, days, rows } = setUp({ views: by({}), rows: [{ id: 'a' }] });
    expect(days.placedBy(query)).toBeNull();
    expect(days.between(query, '2026-08-01', '2026-08-31')).toBeNull();
    expect(days.of(query, rows)).toEqual([]);
  });
});
