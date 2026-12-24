import { describe, expect, it } from 'vitest';
import { testChoice, testField, testLink } from '../../testing/list';
import { type ReportState, answersFor, crossTable, emptyReport, isReady, newQuestion, numberOf, parametersOf, reportFromSpec, reportSpec, usualAnswers, waysOf } from './report';

const fields = [
  testField('name'), testChoice('stage', ['open', 'won']), testField('closed_on', 'date'), testField('opened_at', 'date_time'), testField('amount', 'number'),
  testLink('owner_ref', 'user_account'),
];
const fieldOf = (name: string) => fields.find(field => field.name === name);
const by = (name: string) => fieldOf(name)!;
// Three hours ahead of UTC.
const clock = {
  today: '2026-12-24', startOf: (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString(), dayOf: (moment: string) => new Date(Date.parse(moment) + 3 * 3_600_000).toISOString().slice(0, 10),
  after: (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10), before: (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10),
};
const totals: ReportState = {
  ...emptyReport('deal'), layout: 'cross', down: { field: 'closed_on', bucket: 'month' }, across: { field: 'stage', bucket: '' }, figure: { func: 'sum', field: 'amount' },
};

describe('a report (P1-T1)', () => {
  it('is ready once it has a column, or groups with a figure', () => {
    expect(isReady(emptyReport('deal'))).toBe(false);
    expect(isReady({ ...emptyReport('deal'), columns: ['name'] })).toBe(true);
    expect(isReady(totals)).toBe(true);
    expect(isReady({ ...totals, across: totals.down })).toBe(false);
    expect(isReady({ ...totals, figure: { func: 'avg', field: '' } })).toBe(false);
  });

  it('asks the server for the totals of every row and column', () => {
    expect(reportSpec(totals, fieldOf, clock)).toEqual({
      entity: 'deal', group_by: [{ field: 'closed_on', bucket: 'month' }, { field: 'stage' }], aggregates: [{ func: 'sum', field: 'amount', alias: 'sum_amount' }], totals: 'cube',
    });
    expect(reportSpec({ ...totals, layout: 'totals' }, fieldOf, clock)['totals']).toBe('rollup');
  });

  it('comes back from what was saved as it was', () => {
    const asked = { ...emptyReport('deal'), columns: ['name'], conditions: [{ field: 'amount', operator: 'gt', value: '10' }], questions: [{ field: 'opened_at', way: 'until' as const, name: 'opened_at' }] };
    const spec = reportSpec(asked, fieldOf, clock);
    expect(spec['where']).toEqual({ kind: 'and', all: [{ kind: 'compare', field: 'amount', op: 'gt', value: '10' }, { kind: 'param', field: 'opened_at', op: 'lt', param: 'opened_at' }] });
    const back = reportFromSpec(spec, fieldOf)!;
    expect(back.questions).toEqual(asked.questions);
    expect(reportSpec(back, fieldOf, clock)).toEqual(spec);
    expect(reportSpec(reportFromSpec(reportSpec(totals, fieldOf, clock), fieldOf)!, fieldOf, clock)).toEqual(reportSpec(totals, fieldOf, clock));
  });

  it('leaves a query alone that says more than the page can show', () => {
    expect(reportFromSpec({ entity: 'deal', select: ['name'], having: { kind: 'compare' } }, fieldOf)).toBeNull();
    expect(reportFromSpec({ entity: 'deal', group_by: [{ field: 'stage' }], aggregates: [{ func: 'count' }, { func: 'sum', field: 'amount' }] }, fieldOf)).toBeNull();
    expect(reportFromSpec({ entity: 'deal', select: ['name'], where: { kind: 'param', field: 'name', op: 'ends_with', param: 'x' } }, fieldOf)).toBeNull();
  });

  it('asks about a field once in each way, under names of its own', () => {
    const first = newQuestion(by('amount'), []);
    expect(first).toEqual({ field: 'amount', way: 'least', name: 'amount' });
    expect(newQuestion(by('amount'), [first])).toEqual({ field: 'amount', way: 'most', name: 'amount_2' });
    expect(waysOf(testField('files', 'choice', { options: { choices: ['a'], multi: true } }))).toEqual([]);
  });

  // regression: "until 24 December" left out everything that happened on the 24th.
  it('counts the last day in, by the clock of whoever asks', () => {
    const questions = [{ field: 'opened_at', way: 'from' as const, name: 'since' }, { field: 'opened_at', way: 'until' as const, name: 'till' }, { field: 'amount', way: 'least' as const, name: 'least' }];
    const { values, missing } = answersFor(questions, { since: '2026-12-01', till: '2026-12-24', least: '10' }, fieldOf, clock);
    expect(values).toEqual({ since: '2026-11-30T21:00:00.000Z', till: '2026-12-24T21:00:00.000Z', least: 10 });
    expect(missing).toBe(false);
    const parameters = parametersOf(questions, values, fieldOf);
    expect(parameters[1]).toEqual({ name: 'till', type: 'date', required: true, default: '2026-12-24T21:00:00.000Z' });
    expect(usualAnswers(questions, parameters, fieldOf, clock)).toEqual({ since: '2026-12-01', till: '2026-12-24', least: '10' });
    expect(answersFor(questions, { since: '2026-12-01' }, fieldOf, clock).missing).toBe(true);
  });

  it('puts groups into rows and columns, with the server’s own totals', () => {
    const table = crossTable([
      { keys: { stage: 'won', owner_ref: 'sara' }, values: { n: '2.50' } }, { keys: { stage: null, owner_ref: 'sara' }, values: { n: 1 } },
      { keys: { stage: 'won', owner_ref: null }, values: { n: 3 }, rolled_up: ['owner_ref'] }, { keys: { stage: null, owner_ref: 'sara' }, values: { n: 4 }, rolled_up: ['stage'] },
      { keys: { stage: null, owner_ref: null }, values: { n: 7 }, rolled_up: ['stage', 'owner_ref'] },
    ], 'n', 'stage', 'owner_ref');
    expect(table.rows.map(row => row.key)).toEqual(['won', '']);
    expect([table.at('won', 'sara'), table.at('', 'sara'), table.at('won', null), table.at(null, 'sara'), table.at(null, null)]).toEqual(['2.50', 1, 3, 4, 7]);
    expect([numberOf('2.50'), numberOf('2026-12-01'), numberOf(null)]).toEqual([2.5, null, null]);
  });
});
