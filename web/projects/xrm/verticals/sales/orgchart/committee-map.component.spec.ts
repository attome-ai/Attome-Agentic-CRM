import { TestBed } from '@angular/core/testing';
import { AccessService } from '@attome/xrm/core/access/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { CommitteeMapComponent, committeeRoots } from './committee-map.component';
import { type DealContact, type DealMap, OrgChartService, type OrgNode } from './orgchart.service';
import { everybody } from './people-chart';

const person = (id: string, name: string, children: OrgNode[] = []): OrgNode => ({ id, full_name: name, is_former_employee: false, children });
const onDeal = (id: string, name: string, more: Partial<DealContact> = {}): DealContact => ({ contact_id: id, full_name: name, is_primary: false, met_recently: true, ...more });
const by = (id: string) => `[data-testid="${id}"]`;
const card = (id: string) => `${by('person')}[data-id="${id}"]`;

const dealMap = (overrides: Partial<DealMap> = {}): DealMap => ({
  opportunity_id: 'opp',
  account_id: 'acc',
  chart: { roots: [person('ceo', 'Ceo', [person('a', 'Amal'), person('b', 'Badr')]), person('z', 'Zaid')], unplaced: [], companies: [] },
  contacts: [
    onDeal('a', 'Amal', { role: 'champion', is_primary: true, influence: 'high', attitude: 'supporter' }),
    onDeal('b', 'Badr', { role: 'technical_buyer' }),
    onDeal('b', 'Badr', { role: 'user' }),
  ],
  influences: [{ from_contact: 'a', to_contact: 'b' }],
  required_roles: ['economic_buyer', 'champion'],
  gaps: [{ kind: 'missing_role', role: 'economic_buyer' }, { kind: 'unmet_high_influence', contact_id: 'a' }],
  ...overrides,
});

describe('committeeRoots', () => {
  const drawn = (map: DealMap) => everybody(committeeRoots(map)).map(one => one.id);

  it('keeps who is on the deal and who is above them', () => {
    expect(drawn(dealMap())).toEqual(['ceo', 'a', 'b']);
    expect(drawn(dealMap({ contacts: [onDeal('z', 'Zaid')] }))).toEqual(['z']);
  });

  it('adds who is not on the chart of the account', () => {
    expect(drawn(dealMap({ chart: null, contacts: [onDeal('x', 'Xena'), onDeal('x', 'Xena')] }))).toEqual(['x']);
  });
});

describe('CommitteeMapComponent', () => {
  const service = { committeeMap: vi.fn(), addInfluence: vi.fn(), removeInfluence: vi.fn() };
  let rights: string[];
  let map: DealMap;

  beforeEach(() => {
    vi.resetAllMocks();
    rights = ['opportunity_contact_role.create', 'record_relationship.create'];
    map = dealMap();
    service.committeeMap.mockImplementation(() => of(map));
    service.addInfluence.mockReturnValue(of({ id: 'link' }));
    service.removeInfluence.mockReturnValue(of(undefined));
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({}),
        { provide: OrgChartService, useValue: service },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (right: string) => rights.includes(right) } },
      ],
    });
  });

  const open = () => openInTest(CommitteeMapComponent, { id: 'opp' });
  const parts = (page: HTMLElement, id: string) => [...page.querySelectorAll(`${card(id)} [data-part]`)].map(one => one.getAttribute('data-part'));

  it('shows the part each person plays, and only what the server tells', async () => {
    const { page } = await open();
    expect(service.committeeMap).toHaveBeenCalledWith('opp');
    expect(parts(page, 'a')).toEqual(['main', 'role', 'attitude', 'influence']);
    expect(parts(page, 'b')).toEqual(['role', 'role']);
    expect(parts(page, 'ceo')).toEqual([]);
    expect(page.querySelectorAll(by('influence')).length).toBe(1);
    expect(page.querySelector('.page-crumb a')?.getAttribute('href')).toContain('/opportunity/form?id=opp');
  });

  it('says what is missing, with a way to fill it', async () => {
    const { page, find, text } = await open();
    const rows = [...page.querySelectorAll(`${by('gaps')} li`)].map(row => row.textContent);
    expect(rows[0]).toContain('salesCommittee.missingRole economic_buyer');
    expect(rows[1]).toContain('salesCommittee.unmet Amal');
    const address = new URL(find<HTMLAnchorElement>(by('fill')).href).searchParams;
    expect([address.get('opportunity_ref'), address.get('role')]).toEqual(['opp', 'economic_buyer']);
    map = dealMap({ gaps: [], required_roles: [] });
    const other = await open();
    expect(other.text(by('no-gaps'))).toBe('salesCommittee.noRules');
    expect(text(by('no-gaps'))).toBe('');
  });

  it('records who influences whom by dragging, and takes it back', async () => {
    const { find, press, settle, text, has } = await open();
    find(`${card('b')} ${by('pick')}`).dispatchEvent(new Event('dragstart'));
    find(card('a')).dispatchEvent(new Event('drop'));
    await settle();
    expect(service.addInfluence).toHaveBeenCalledWith('b', 'a');
    expect(text(by('linked'))).toContain('salesCommittee.linked Badr Amal');
    await press(by('undo'));
    expect(service.removeInfluence).toHaveBeenCalledWith('link');
    expect(service.committeeMap).toHaveBeenCalledTimes(3);
    expect(has(by('linked'))).toBe(false);
  });

  it('does the same without a mouse, and offers no link twice and nobody who is not on the deal', async () => {
    const { page, press, has, text } = await open();
    await press(`${card('a')} ${by('pick')}`);
    expect(text(by('picking'))).toContain('salesCommittee.choose Amal');
    expect(has(by('take'))).toBe(false);
    await press(by('stop'));
    await press(`${card('b')} ${by('pick')}`);
    expect([...page.querySelectorAll(by('take'))].map(one => one.closest(by('person'))?.getAttribute('data-id'))).toEqual(['a']);
    await press(by('take'));
    expect(service.addInfluence).toHaveBeenCalledWith('b', 'a');
  });

  it('leaves out what a person may not do', async () => {
    rights = [];
    const { has } = await open();
    expect([by('add-person'), by('fill'), by('pick')].map(has)).toEqual([false, false, false]);
  });

  it('says when nobody is on the deal, and when it failed', async () => {
    map = dealMap({ contacts: [], influences: [] });
    const { text } = await open();
    expect(text('base-message')).toContain('salesCommittee.empty');
    service.committeeMap.mockReturnValueOnce(throwError(() => ({ kind: 'not_found' })));
    const failed = await open();
    expect(failed.text('base-message')).toContain('words for the error');
  });
});
