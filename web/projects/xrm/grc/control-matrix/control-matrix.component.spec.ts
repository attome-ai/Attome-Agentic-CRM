import { TestBed } from '@angular/core/testing';
import type { EntityRecord } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { ChooseRecordsComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { ControlMatrixComponent, requirementRows } from './control-matrix.component';

const record = (id: string, data: Record<string, unknown>) => ({ id, data }) as EntityRecord;
const link = (id: string, control: string, requirement: string) => record(id, { control_id: control, requirement_id: requirement });

const REGULATIONS = [record('old', { name: 'ECC 2018', status: 'retired' }), record('ecc', { name: 'ECC 2024', status: 'active' })];
const REQUIREMENTS = [
  record('r10', { clause: '1-10', requirement_text: 'A programme of awareness', regulation_id: 'ecc' }),
  record('r2', { clause: '1-2', requirement_text: 'A second factor', regulation_id: 'ecc' }),
  record('r3', { clause: '1-3', requirement_text: 'Copies are kept', regulation_id: 'ecc' }),
];
const CONTROLS = [record('mfa', { name: 'Second factor', status: 'active' }), record('copies', { name: 'Backups', status: 'draft' })];

describe('requirementRows', () => {
  it('counts a requirement as met by a control in use only', () => {
    const rows = requirementRows(REQUIREMENTS, [link('l1', 'mfa', 'r2'), link('l2', 'copies', 'r3'), link('l3', 'gone', 'r10')], CONTROLS);
    expect(rows.map(row => [row.clause, row.controls.map(one => one.name), row.met])).toEqual([
      ['1-10', [], false], ['1-2', ['Second factor'], true], ['1-3', ['Backups'], false],
    ]);
  });
});

describe('ControlMatrixComponent', () => {
  let rights: string[];
  let links: EntityRecord[];
  let regulations: EntityRecord[];
  const entities = { list: vi.fn(), create: vi.fn(), delete: vi.fn(), getSchema: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    rights = ['grc_control_requirement.create', 'grc_control_requirement.delete'];
    links = [link('l1', 'mfa', 'r2'), link('l2', 'copies', 'r3')];
    regulations = REGULATIONS;
    entities.list.mockImplementation((type: string, ask: { filters?: { value: string }[] }) => of({ data: {
      grc_regulation: regulations, grc_control: CONTROLS, grc_control_requirement: links,
      grc_requirement: ask.filters?.[0].value === 'ecc' ? REQUIREMENTS : [],
    }[type] ?? [] }));
    entities.create.mockReturnValue(of({}));
    entities.delete.mockReturnValue(of(undefined));
    entities.getSchema.mockReturnValue(of({ name: 'Control', plural_name: 'Controls', primary_name_attribute: 'name', fields: [] }));
    TestBed.configureTestingModule({ providers: [
      ...pageProviders({}),
      { provide: EntityService, useValue: entities },
      { provide: AccessService, useValue: { hasPrivilege: (key: string) => rights.includes(key), ready: () => true } },
    ] });
  });

  const open = async () => {
    const page = await openInTest(ControlMatrixComponent);
    const all = (selector: string) => [...page.page.querySelectorAll(selector)].map(one => one.textContent!.trim());
    return { ...page, clauses: () => all('tbody td:first-child'), figures: () => all('.figure-value') };
  };

  it('opens the regulation in force, its clauses in order', async () => {
    const page = await open();
    expect(page.clauses()).toEqual(['1-2', '1-3', '1-10']);
    expect(page.figures()).toEqual(['3', '1', '2']);
    expect(page.text('[data-figure="met"] .figure-note')).toContain('33');
    expect(page.find('[data-control="mfa"]').dataset['tone']).toBe('good');
    expect(page.find('[data-control="copies"]').dataset['tone']).toBeUndefined();
  });

  it('shows only what is still open', async () => {
    const page = await open();
    await page.press('[data-figure="open"]');
    expect(page.clauses()).toEqual(['1-3', '1-10']);
  });

  it('links a control to a requirement and says so', async () => {
    const page = await open();
    await page.press('[data-add="r10"]');
    page.part(ChooseRecordsComponent).chosen.emit(['mfa', 'copies']);
    await page.settle();
    expect(entities.create.mock.calls).toEqual([
      ['grc_control_requirement', { control_id: 'mfa', requirement_id: 'r10' }], ['grc_control_requirement', { control_id: 'copies', requirement_id: 'r10' }],
    ]);
    expect(page.text('[data-done]')).toContain('grc.controlMatrix.added');
  });

  it('takes a link away and reads the page again', async () => {
    const page = await open();
    links = [link('l2', 'copies', 'r3')];
    await page.press('[data-control="mfa"] [data-remove]');
    expect(entities.delete).toHaveBeenCalledWith('grc_control_requirement', 'l1');
    expect(page.has('[data-control="mfa"]')).toBe(false);
    expect(page.figures()).toEqual(['3', '0', '3']);
  });

  it('only shows what is linked to somebody who may not change it', async () => {
    rights = [];
    const page = await open();
    expect([page.has('[data-add]'), page.has('[data-remove]'), page.has('[data-control="mfa"]')]).toEqual([false, false, true]);
  });

  it('starts with the first regulation, and says when something cannot be read', async () => {
    regulations = [];
    expect((await open()).text('base-message')).toContain('grc.controlMatrix.none');
    regulations = REGULATIONS;
    entities.list.mockImplementation((type: string) => type === 'grc_control' ? throwError(() => ({ kind: 'forbidden' })) : of({ data: type === 'grc_regulation' ? regulations : [] }));
    expect((await open()).text('base-data-table')).toContain('words for the error');
  });
});
