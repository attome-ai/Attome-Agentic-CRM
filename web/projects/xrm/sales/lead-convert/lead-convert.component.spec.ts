import { TestBed } from '@angular/core/testing';
import { ConfirmService } from '@attome/base/dialog';
import { EntityService, RECORD_PAGE } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { testField } from '../../testing/list';
import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { testRecordPage } from '../../testing/record-page';
import { LeadConvertApiService, LeadConvertPreview, LeadHead } from '../lead-convert-api';
import { LeadConvertComponent, convertBody } from './lead-convert.component';

const PREVIEW: LeadConvertPreview = {
  lead_id: 'lead-1',
  account: { name: 'Acme', website: 'acme.sa', industry: null },
  contact: { full_name: 'Sara Ali', email: 'sara@acme.sa' },
  opportunity: { name: 'Acme deal' },
  account_matches: [{ record_id: 'acc-9', rule_id: 'r1', rule_name: 'Same domain', score: 0.92 }],
  contact_matches: [],
  hidden_matches: 1,
  undoable: null,
};

async function open(status = 'qualified', part: Partial<LeadConvertPreview> = {}) {
  const server: { lead: LeadHead; preview: LeadConvertPreview } = {
    lead: { id: 'lead-1', row_version: 7, name: 'Sara', status, became: {} }, preview: { ...PREVIEW, ...part },
  };
  const api = {
    lead: vi.fn(() => of(server.lead)),
    preview: vi.fn(() => of(server.preview)),
    convert: vi.fn(() => {
      server.lead = { ...server.lead, status: 'converted', became: { account: 'acc-9', contact: 'con-1' } };
      server.preview = { ...server.preview, undoable: 'conv-1' };
      return of({ lead_id: 'lead-1', conversion_id: 'conv-1', account_id: 'acc-9', contact_id: 'con-1', opportunity_id: null, moved: 3 });
    }),
    undo: vi.fn(() => {
      server.lead = { ...server.lead, status: 'qualified', became: {} };
      return of({ lead_id: 'lead-1', conversion_id: 'conv-1', removed: 1 });
    }),
  };
  const page = testRecordPage({ lead_status: status });
  const confirm = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({ providers: [
    ...pageProviders({}),
    { provide: LeadConvertApiService, useValue: api },
    { provide: RECORD_PAGE, useValue: () => page },
    { provide: ConfirmService, useValue: { confirm } },
    { provide: EntityService, useValue: { getSchema: () => of({ fields: [testField('website', 'text', { display_name: 'Web address' })] }), list: () => of({ data: [] }) } },
  ] });
  return { ...await openInTest(LeadConvertComponent, { recordId: 'lead-1' }), api, record: page, confirm };
}

describe('LeadConvertComponent (D3-T3)', () => {
  it('shows what each record would hold, and the ones there are already', async () => {
    const { text } = await open();
    expect(text('[data-target="account"]')).toContain('leadConvert.linkTo name of acc-9');
    expect(text('[data-target="account"]')).toContain('leadConvert.alike Same domain 92%');
    expect(text('[data-target="account"] dl')).toBe('NameAcmeWeb addressacme.sa');
    expect(text('[data-hidden-matches]')).toBe('leadConvert.hiddenMatches 1 1');
  });

  it('sends what was chosen with the version of the lead, then says what the lead became', async () => {
    const { press, text, has, api, record } = await open();
    await press('[data-link="acc-9"]');
    expect(has('[data-target="account"] dl')).toBe(false);
    await press('[data-target="opportunity"] [data-choice="skip"]');
    await press('[data-lead-confirm]');
    expect(api.convert).toHaveBeenCalledWith('lead-1', {
      account: { mode: 'link', id: 'acc-9' }, contact: { mode: 'create' }, opportunity: { mode: 'skip' },
    }, 7);
    expect(text('[data-done]')).toContain('leadConvert.done 3 3');
    expect(text('[data-lead-converted]')).toContain('name of acc-9');
    expect(text('[data-lead-converted]')).toContain('name of con-1');
    // The page around it shows the lead's new state.
    expect(record.refresh).toHaveBeenCalled();
  });

  it('links any other record, once it is picked', async () => {
    const { press, find, part, settle, api } = await open();
    const go = () => find('[data-lead-confirm]') as HTMLButtonElement;
    await press('[data-target="contact"] [data-choice="pick"]');
    expect(go().disabled).toBe(true);
    part(RecordPickerComponent, '[data-target="contact"]').value.set('con-5');
    await settle();
    expect(go().disabled).toBe(false);
    await press('[data-lead-confirm]');
    expect(api.convert).toHaveBeenCalledWith('lead-1', expect.objectContaining({ contact: { mode: 'link', id: 'con-5' } }), 7);
  });

  it('undoes a conversion, also after leaving the page, and asks first', async () => {
    const { press, api, confirm, has } = await open('converted', { undoable: 'conv-1' });
    confirm.mockResolvedValueOnce(false);
    await press('[data-lead-undo]');
    expect(api.undo).not.toHaveBeenCalled();
    await press('[data-lead-undo]');
    expect(api.undo).toHaveBeenCalledWith('conv-1');
    expect(has('[data-lead-confirm]')).toBe(true);
  });

  it('converts only a qualified lead, and says what to do with another', async () => {
    const fresh = await open('new');
    expect(fresh.text('[data-lead-not-convertible]')).toContain('leadConvert.qualifyFirst');
    // Somebody qualifies it at the top of the page.
    fresh.api.lead.mockReturnValue(of({ id: 'lead-1', row_version: 8, name: 'Sara', status: 'qualified', became: {} }));
    fresh.record.version.set(2);
    await fresh.settle();
    expect(fresh.has('[data-lead-confirm]')).toBe(true);
    TestBed.resetTestingModule();
    expect((await open('disqualified')).text('[data-lead-not-convertible]')).toContain('leadConvert.turnedDown');
    TestBed.resetTestingModule();
    expect((await open('converted')).has('[data-lead-undo]')).toBe(false);
  });

  it('makes no company without a name, and waits for changes to the lead', async () => {
    const { find, has, press, record, settle } = await open('qualified', { account: {} });
    const go = () => find('[data-lead-confirm]') as HTMLButtonElement;
    expect([has('[data-nameless]'), go().disabled]).toEqual([true, true]);
    await press('[data-link="acc-9"]');
    expect([has('[data-nameless]'), go().disabled]).toEqual([false, false]);
    record.edit();
    await settle();
    expect([has('[data-save-first]'), go().disabled]).toEqual([true, true]);
  });

  it('says why the server refused, and keeps the choices', async () => {
    const { press, text, find, api } = await open();
    api.convert.mockReturnValueOnce(throwError(() => new Error('no')));
    await press('[data-link="acc-9"]');
    await press('[data-lead-confirm]');
    expect(text('[data-failed]')).toContain('words for the error');
    expect((find('[data-link="acc-9"]') as HTMLInputElement).checked).toBe(true);
  });

  it('builds what is sent purely', () => {
    expect(convertBody({ account: { how: 'pick', id: 'a1' }, contact: { how: 'skip', id: null }, opportunity: { how: 'create', id: null } })).toEqual({
      account: { mode: 'link', id: 'a1' }, contact: { mode: 'skip' }, opportunity: { mode: 'create' },
    });
  });
});
