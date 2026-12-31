import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { FileDropComponent } from '@attome/base/ui';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { ImportJobComponent } from './import-job.component';
import type { ImportColumn, ImportJob, ImportRow } from './import-jobs.service';

const JOB = '/api/v1/contact/imports/i-1';
const FIELDS = [
  { name: 'name', display_name: 'Name', field_type: 'text', is_required: true }, { name: 'email', display_name: 'Email', field_type: 'text' },
  { name: 'phone', display_name: 'Phone', field_type: 'text' }, { name: 'account_ref', display_name: 'Company', field_type: 'lookup' },
  { name: 'photo', display_name: 'Photo', field_type: 'image' },
];
const COLUMNS: ImportColumn[] = [
  { name: 'Full name', samples: ['Sara', 'Omar'], masked: false, suggested: 'name' }, { name: 'E-Mail', samples: [], masked: true, suggested: null },
  { name: 'column_3', samples: ['0501234567'], masked: false, suggested: null }, { name: 'Company', samples: ['Acme'], masked: false, suggested: 'account_ref' },
];
const job = (more: Partial<ImportJob> = {}): ImportJob => ({
  id: 'i-1', entity_logicalname: 'contact', file_name: 'people.csv', status: 'staged', counts: { staged: 12 }, mapping: {}, match_mode: 'create', match_columns: [],
  all_or_nothing: false, triggers_on: false, created_by: 'u-1', created_at: '2026-12-24T08:00:00Z', finished_at: null, row_version: 3, ...more,
});
const checked = (counts: ImportJob['counts'] = {}, more: Partial<ImportJob> = {}): ImportJob =>
  job({ status: 'validated', counts: { staged: 12, create: 9, update: 1, invalid: 0, ...counts }, mapping: { columns: [{ source: 'Full name', target: 'name' }, { source: 'E-Mail', skip: true }] }, ...more });
const row = (row_no: number, more: Partial<ImportRow> = {}): ImportRow => ({ row_no, status: 'valid', action: 'create', mapped: { name: `Person ${row_no}` }, error: null, given: {}, ...more });

describe('ImportJobComponent (A23-T8)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  /** A server with one import; `now` is how it stands. */
  async function open(first: ImportJob, { rows = [row(1)], columns = COLUMNS, again = false, yes = true } = {}) {
    const server = { now: first };
    const api = {
      get: vi.fn((path: string, _query?: unknown) => {
        if (path === JOB) return of(server.now);
        if (/\/imports\/[^/]+$/.test(path)) return throwError(() => ({ kind: 'not_found', status: 404, message: '' }));
        if (path === `${JOB}/columns`) return of({ columns });
        if (path === `${JOB}/preview`) return of({ rows, masked: [] });
        return of(path === '/api/v1/schema/contact' ? { name: 'Contact', plural_name: 'Contacts', fields: FIELDS } : { items: [], fields: [], attributes: [] });
      }),
      getAllPages: vi.fn(() => of([])),
      patch: vi.fn((_path: string, body: object) => of({ ...server.now, ...body }) as never),
      post: vi.fn((_path: string, _body?: unknown) => of({}) as never),
    };
    const confirm = vi.fn(async (_: object) => yes);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
    const page = await openInTest(ImportJobComponent, { type: 'contact', id: 'i-1', again });
    /** The import moves on, and the page looks again after `ms`. */
    const goesOn = async (next: ImportJob, ms = 1500): Promise<void> => { server.now = next; vi.advanceTimersByTime(ms); await page.settle(); await page.settle(); };
    return { ...page, api, confirm, server, goesOn };
  }

  it('shows each column with its examples and the field it fills, and what new records still need', async () => {
    const { text, rows, choose, has } = await open(job());
    expect(text('base-page-header')).toContain('people.csv');
    expect(text('[aria-current="step"]')).toBe('imports.step.columns');
    const [name, mail, third] = rows('import-columns');
    expect(name).toContain('Sara and Omar');
    expect(mail).toContain('imports.hidden');
    // regression: a column without a heading was silently left out; it stands here by its place.
    expect(third).toContain('imports.noHeading 3');
    expect(has('[data-needed]')).toBe(false);
    await choose('[data-testid="into-Full name"]', 'email');
    expect(text('[data-needed]')).toContain('Name');
  });

  it('checks the rows with these choices: every column has its field or is left out', async () => {
    const { api, choose, press, submit, text } = await open(job());
    await choose('into-column_3', 'phone');
    await press('[name="import-known"][value="update"]');
    expect(document.querySelector<HTMLButtonElement>('[data-check]')!.disabled).toBe(true);
    await press('[data-by] input[value="phone"]');
    await press('[data-links]');
    await press('[data-whole]');
    await submit('form');
    expect(api.patch).toHaveBeenCalledWith(JOB, {
      mapping: { columns: [{ source: 'Full name', target: 'name' }, { source: 'E-Mail', skip: true }, { source: 'column_3', target: 'phone' }, { source: 'Company', target: 'account_ref' }], lookups: {}, ignore_missing_links: true },
      match_mode: 'upsert', match_columns: ['phone'], all_or_nothing: true, triggers_on: false,
    });
    expect(api.post).toHaveBeenLastCalledWith(`${JOB}/dry-run`);
    expect(text('[data-working]')).toContain('imports.working.checking 12 12');
  });

  it('takes only one column into each field', async () => {
    const { choose, find, page } = await open(job());
    await choose('into-E-Mail', 'name');
    expect(page.querySelectorAll('.field-error')).toHaveLength(2);
    expect(find<HTMLButtonElement>('[data-check]').disabled).toBe(true);
  });

  it('recognises the records of an exported file by themselves', async () => {
    const columns = [{ name: 'id', samples: ['c-1'], masked: false, suggested: 'id' }, { name: 'row_version', samples: ['4'], masked: false, suggested: 'row_version' }, { name: 'name', samples: ['Sara'], masked: false, suggested: 'name' }];
    const { api, has, page, submit } = await open(job({ match_mode: 'upsert' }), { columns });
    expect(has('[data-by-record]')).toBe(true);
    expect([...page.querySelectorAll('[name="import-known"]')].map(one => one.getAttribute('value'))).toEqual(['update', 'leave', 'only']);
    await submit('form');
    expect(api.patch).toHaveBeenCalledWith(JOB, expect.objectContaining({ match_mode: 'upsert', match_columns: [] }));
  });

  it('lets the assistant suggest fields for the columns that are left, never for the others', async () => {
    const { api, press, text } = await open(job());
    api.post.mockReturnValue(of({ result: { columns: [{ column: 'Full name', attribute: 'phone' }, { column: 'E-Mail', attribute: 'email' }, { column: 'column_3', attribute: 'name' }] } }) as never);
    await press('[data-suggest]');
    expect(api.post).toHaveBeenCalledWith('/api/v1/actions/import.propose_mapping/invoke', { args: { job_id: 'i-1' } });
    expect(text('[role="status"]')).toBe('imports.suggested 1 1');
    api.post.mockReturnValue(throwError(() => ({ kind: 'unavailable', status: 503, message: '' })) as never);
    await press('[data-suggest]');
    expect(text('[role="alert"]')).toBe('imports.noAssistant');
  });

  it('keeps looking until the rows are checked, then says what the import will do', async () => {
    const { submit, goesOn, text, rows, has } = await open(job());
    await submit('form');
    // The server has not begun yet: the import stands where it stood.
    await goesOn(job({ mapping: checked().mapping }));
    expect(has('[data-working]')).toBe(true);
    await goesOn(checked({ invalid: 2, ignored_columns: ['Fax'] }), 1500);
    expect(has('[data-working]')).toBe(false);
    expect(text('[data-figure="create"]')).toContain('9');
    expect(text('[data-figure="problems"]')).toContain('2');
    expect(text('[data-plan]')).toBe('imports.plan.rest 2 2');
    expect(text('[data-import]')).toBe('imports.import 10 10');
    expect(text('base-data-table')).toContain('imports.look.problems');
    expect(rows('import-rows')).toHaveLength(1);
    expect(document.querySelector('.notice[data-tone="warning"]')?.textContent).toContain('Fax');
  });

  it('says what is wrong with each row, and hands the rows out to be corrected', async () => {
    const wrong = row(4, { status: 'invalid', error: { errors: [{ field: 'email', code: 'invalid' }, { field: 'account_ref', code: 'missing_lookup' }, { field: '', code: 'rule_violation' }] }, given: { email: 'sara(at)acme' } });
    const { api, rows, find, page, navigate, fixture, settle, part } = await open(checked({ invalid: 1 }), { rows: [wrong] });
    expect(api.get).toHaveBeenCalledWith(`${JOB}/preview`, { limit: 100, status: 'invalid', duplicates: undefined });
    // The headings are the file's first row.
    expect(rows('import-rows')[0]).toContain('5');
    expect(rows('import-rows')[0]).toContain('imports.wrongValue Email sara(at)acme imports.problem.invalid');
    expect(rows('import-rows')[0]).toContain('imports.wrong Company imports.problem.missing_lookup');
    expect(rows('import-rows')[0]).toContain('imports.problem.rule_violation');
    expect(find('[data-problems]').getAttribute('href')).toBe(`${JOB}/errors`);
    api.post.mockReturnValue(of({ job_id: 'i-2', existing: false }) as never);
    part(FileDropComponent).files.emit([new File(['x'], 'corrected.csv')]);
    await settle();
    const [path, body] = api.post.mock.calls.at(-1)! as [string, FormData];
    expect(path).toBe('/api/v1/contact/imports');
    expect(JSON.parse(body.get('options') as string)).toEqual({ source_job_id: 'i-1', stage_only: true });
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { type: 'contact', id: 'i-2' } }));
    expect(page.contains(fixture.nativeElement)).toBe(true);
  });

  it('imports nothing while a row has a problem and all or none was asked for', async () => {
    const { find, text } = await open(checked({ invalid: 1 }, { all_or_nothing: true }));
    expect(find<HTMLButtonElement>('[data-import]').disabled).toBe(true);
    expect(text('[data-plan]')).toBe('imports.plan.whole 1 1');
  });

  it('imports, says how many records came in, and takes them back when asked', async () => {
    const { api, press, goesOn, text, confirm, has } = await open(checked());
    await press('[data-import]');
    expect(api.post).toHaveBeenLastCalledWith(`${JOB}/apply`);
    expect(text('[data-working]')).toContain('imports.working.importing 10 10');
    await goesOn(checked({ applied: 10 }, { status: 'applied' }));
    expect(text('[data-outcome]')).toContain('imports.done 10 10');
    expect(document.querySelector('[data-records]')!.getAttribute('href')).toBe('/xrm/entity/contact/list');
    await press('[data-undo]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'imports.undoAsk' }));
    expect(api.post).toHaveBeenLastCalledWith(`${JOB}/undo`);
    await goesOn(checked({ applied: 10, undo: { reverted: 9, skipped: 1, skipped_rows: [{ row_no: 7, record_id: 'c-7' }] } }, { status: 'undone' }));
    expect(text('[data-outcome]')).toBe('imports.undone 9 9 imports.undoneKept 1 1');
    expect(text('[data-testid="import-kept"]')).toContain('name of c-7');
    expect(has('[data-undo]')).toBe(false);
  });

  it('says when an import waits for the end of the quiet hours', async () => {
    const { press, goesOn, text, has } = await open(checked());
    await press('[data-import]');
    await goesOn(checked({ waits_until: '2026-12-24T20:00:00Z' }));
    expect(text('[data-plan]')).toContain('imports.plan.waits');
    expect(text('[data-plan]')).toContain('20:00');
    expect([has('[data-import]'), has('[data-working]'), has('[data-back]')]).toEqual([false, false, true]);
    // It looks again now and then, not every second.
    await goesOn(checked({}, { status: 'applying' }), 1500);
    expect(has('[data-working]')).toBe(false);
    await goesOn(checked({}, { status: 'applying' }), 60_000);
    expect(has('[data-working]')).toBe(true);
  });

  it('says why an import stopped, in words', async () => {
    const { text, find } = await open(job({ status: 'failed', counts: { fault: { code: 'no_such_sheet', sheet: 'Customers' } } }));
    expect(text('[data-outcome]')).toContain('imports.fault.no_such_sheet');
    expect(text('[data-outcome]')).toContain('Customers');
    expect(find('[data-anew]').getAttribute('href')).toBe('/xrm/admin/migration?type=contact');
  });

  it('offers no way back for the rows of a move: the whole load is taken back', async () => {
    const { text, has } = await open(checked({ source: 'migration', applied: 10, invalid: 1 }, { status: 'applied', file_name: 'move-3-contact-2.csv' }));
    expect(text('base-page-header')).toContain('imports.moveLead');
    expect([has('[data-undo]'), has('[data-testid="corrected-file"]'), has('[data-problems]')]).toEqual([false, false, true]);
    expect(text('[data-testid="import-correct"]')).toContain('imports.correctThere');
  });

  it('says when somebody else was faster, and shows how the import stands now', async () => {
    const { api, press, server, settle, text } = await open(checked());
    api.post.mockReturnValue(throwError(() => ({ kind: 'conflict', status: 409, message: '' })) as never);
    server.now = checked({ applied: 10 }, { status: 'applied' });
    await press('[data-import]');
    await settle();
    expect(text('[role="alert"]')).toBe('imports.movedOn');
    expect(text('[data-outcome]')).toContain('imports.done 10 10');
  });

  it('goes back to the columns of a checked import, and discards it after asking', async () => {
    const { api, press, has, goTo, confirm } = await open(checked());
    await press('[data-back]');
    expect(has('[data-testid="import-columns"]')).toBe(true);
    await press('[data-discard]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'imports.discardAsk' }));
    expect(api.post).toHaveBeenLastCalledWith(`${JOB}/cancel`);
    expect(goTo).toHaveBeenCalledWith('/xrm/admin/migration');
  });

  it('says when the file was brought in before, and when an import is not here', async () => {
    const { text, give } = await open(checked({ applied: 10 }, { status: 'applied' }), { again: true });
    expect(text('[data-again]')).toBe('imports.again');
    await give({ id: 'i-9' });
    expect(text('base-message')).toContain('imports.missingText');
  });
});
