import type { LangService } from '@attome/base';
import type { EntitySchema } from '@attome/xrm';
import { describe, expect, it } from 'vitest';
import { testChoice, testColumn, testField, testLink, testListColumn } from '../../../testing/list';
import { isInactive, isLate, isTechnical, listColumns, listRecord } from './list-columns';

const lang = (code = 'en') => ({ current: () => code, translate: (key: string) => key }) as unknown as LangService;
const schema = (...fields: EntitySchema['fields']) => ({ id: 'e1', name: 'Deal', plural_name: 'Deals', fields, relationships: [] }) as EntitySchema;

describe('the columns of a list', () => {
  it('takes what the query does not say from the record type', () => {
    const columns = listColumns(
      [testColumn('amount'), testColumn('stage'), testColumn('owner_ref'), testColumn('account_ref'), testColumn('photo', 'image')],
      schema(testField('amount', 'currency'), testChoice('stage', ['open']), testLink('owner_ref', 'user_account'), testLink('account_ref', 'account')),
      lang(),
    );
    expect(columns.map(column => [column.name, column.face, column.figure])).toEqual([
      ['amount', 'words', true], ['stage', 'state', false], ['owner_ref', 'person', false], ['account_ref', 'record', false], ['photo', 'picture', false],
    ]);
    expect(columns[3].shape.target).toBe('account');
  });

  // regression: a column the view only names by its code was headed "close_date".
  it('heads a column with its field\'s label unless somebody wrote a heading', () => {
    const fields = schema(testField('close_date', 'date', { display_name: 'تاريخ الإغلاق' }));
    expect(listColumns([testColumn('close_date')], fields, lang())[0].label).toBe('تاريخ الإغلاق');
    expect(listColumns([testColumn('close_date', 'date', { display_name: 'Expected by' })], fields, lang())[0].label).toBe('Expected by');
    expect(listColumns([testColumn('close_date', 'date', { display_name: 'Expected by' })], fields, lang('ar'))[0].label).toBe('تاريخ الإغلاق');
    expect(listColumns([testColumn('created_at')], null, lang())[0].label).toBe('recordList.columns.created_at');
    expect(listColumns([testColumn('lead_score')], null, lang())[0].label).toBe('Lead score');
  });

  it('lets an amount say its currency instead of a column of its own', () => {
    const fields = schema(testField('grand_total', 'currency'), testField('amount', 'number'), testField('currency', 'text'), testField('quantity', 'number'));
    const shown = (...names: string[]) => listColumns(names.map(name => testColumn(name)), fields, lang()).filter(column => column.shown).map(column => column.name);
    expect(shown('grand_total', 'grand_total_currency', 'currency')).toEqual(['grand_total']);
    expect(shown('amount', 'currency')).toEqual(['amount']);
    expect(shown('quantity', 'currency')).toEqual(['quantity', 'currency']);
  });

  it('draws an id of any type as a record, which says its type itself', () => {
    const about = testField('record_id', 'text', { options: { polymorphic: { pair: 'entity_name', any: true } } as never });
    const [subject, record, type] = listColumns([testColumn('subject'), testColumn('record_id'), testColumn('entity_name')], schema(testField('subject'), about, testField('entity_name')), lang());
    expect([subject.face, record.face, record.shape.pair]).toEqual(['words', 'record', 'entity_name']);
    expect([subject.shown, record.shown, type.shown]).toEqual([true, true, false]);
  });

  it('knows a person by the column\'s name when no field describes it', () => {
    expect(listColumns([testColumn('owner_ref'), testColumn('created_at')], null, lang()).map(column => column.face)).toEqual(['person', 'words']);
  });

  it('leaves the technical ones out', () => {
    expect(['id', 'row_version', '__lookups', 'name'].map(isTechnical)).toEqual([true, true, true, false]);
  });

  it('reads a row with what the server says about its links', () => {
    const record = listRecord({ id: 'r1', name: 'Acme', row_version: '7', __lookups: { owner_ref: { exists: true, is_active: true, name: 'Sara' } } });
    expect(record).toMatchObject({ id: 'r1', row_version: 7, data: { name: 'Acme' }, lookups: { owner_ref: { name: 'Sara' } } });
    expect(record.data).not.toHaveProperty('__lookups');
  });

  it('calls a record late only when its day has passed and it is still open', () => {
    const due = testListColumn('due_date', 'date');
    const format = { today: () => '2026-12-23', dayOf: (value: Date | string | number) => new Date(value).toISOString().slice(0, 10) };
    const late = (data: Record<string, unknown>) => isLate({ data }, due, format);
    expect(late({ due_date: '2026-12-22', status: 'open' })).toBe(true);
    expect(late({ due_date: '2026-12-23', status: 'open' })).toBe(false);
    expect(late({ due_date: '2026-12-22', status: 'paid' })).toBe(false);
  });

  it('knows a record that is out of use', () => {
    expect([false, 'f', 'false', '0'].every(is_active => isInactive({ data: { is_active } }))).toBe(true);
    expect([true, 't', null, undefined].some(is_active => isInactive({ data: { is_active } }))).toBe(false);
  });
});
