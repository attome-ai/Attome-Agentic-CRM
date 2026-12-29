import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { OrgChartComponent } from './org-chart.component';
import { type OrgChart, OrgChartService, type OrgNode } from './orgchart.service';

const person = (id: string, name: string, children: OrgNode[] = []): OrgNode => ({ id, full_name: name, is_former_employee: false, children });
const card = (id: string) => `[data-testid="person"][data-id="${id}"]`;
const by = (id: string) => `[data-testid="${id}"]`;

describe('OrgChartComponent', () => {
  const service = { chart: vi.fn(), setManager: vi.fn() };
  let rights: string[];
  let chart: OrgChart;

  beforeEach(() => {
    vi.resetAllMocks();
    rights = ['contact.update', 'contact.create'];
    chart = {
      roots: [person('ceo', 'Ceo', [person('a', 'Amal'), person('b', 'Badr')]), person('new', 'Nora')],
      unplaced: [person('u', 'Umar')], companies: [{ id: 'acc', name: 'Acme' }],
    };
    service.chart.mockImplementation(() => of(chart));
    service.setManager.mockReturnValue(of({ contact_id: 'a', row_version: 2, previous_manager_id: 'ceo' }));
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({}),
        { provide: OrgChartService, useValue: service },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (right: string) => rights.includes(right) } },
      ],
    });
  });

  const open = () => openInTest(OrgChartComponent, { id: 'acc' });

  it('draws who reports to whom, and below them who has no place', async () => {
    const { page, text } = await open();
    expect(service.chart).toHaveBeenCalledWith('acc', false, []);
    expect([...page.querySelectorAll(`.plane ${by('person')}`)].map(one => one.getAttribute('data-id'))).toEqual(['ceo', 'a', 'b']);
    expect(text(card('a'))).toContain('salesOrgChart.under Ceo');
    expect(text(by('alone'))).toContain('Nora');
    expect(text(`${card('u')} ${by('cut-off')}`)).toBe('salesOrgChart.hidden');
    expect(page.querySelector('.page-crumb a')?.getAttribute('href')).toContain('/account/form?id=acc');
  });

  it('gives a dropped person a new manager, and takes it back', async () => {
    const { find, press, settle, text, has } = await open();
    find(card('a')).dispatchEvent(new Event('dragstart'));
    find(card('b')).dispatchEvent(new Event('drop'));
    await settle();
    expect(service.setManager).toHaveBeenCalledWith('a', 'b');
    expect(service.chart).toHaveBeenCalledTimes(2);
    expect(text(by('moved'))).toContain('salesOrgChart.moved Amal Badr');
    await press(by('undo'));
    expect(service.setManager).toHaveBeenLastCalledWith('a', 'ceo');
    expect(has(by('moved'))).toBe(false);
  });

  it('does the same without a mouse, and offers nobody who is under the person', async () => {
    const { page, press, text, has } = await open();
    await press(`${card('ceo')} ${by('pick')}`);
    expect(text(by('picking'))).toContain('salesOrgChart.choose Ceo');
    expect([...page.querySelectorAll(by('take'))].map(one => one.closest(by('person'))?.getAttribute('data-id'))).toEqual(['new', 'u']);
    await press(by('stop'));
    expect(has(by('take'))).toBe(false);
    await press(`${card('new')} ${by('pick')}`);
    await press(`${card('b')} ${by('take')}`);
    expect(service.setManager).toHaveBeenCalledWith('new', 'b');
    await press(`${card('b')} ${by('pick')}`);
    await press(by('nobody'));
    expect(service.setManager).toHaveBeenLastCalledWith('b', null);
    expect(text(by('moved'))).toContain('salesOrgChart.movedTop Badr');
  });

  it('refuses a circle, and says what the server refuses', async () => {
    const { find, settle, text } = await open();
    const drop = async (moved: string, onto: string) => {
      find(card(moved)).dispatchEvent(new Event('dragstart'));
      find(card(onto)).dispatchEvent(new Event('drop'));
      await settle();
    };
    await drop('ceo', 'a');
    expect(service.setManager).not.toHaveBeenCalled();
    expect(text('[role="alert"]')).toBe('salesOrgChart.loop');
    service.setManager.mockReturnValue(throwError(() => ({ kind: 'validation' })));
    await drop('a', 'b');
    expect(text('[role="alert"]')).toBe('words for the error');
  });

  it('counts who a search finds, opens a branch, and shows the whole group', async () => {
    chart.roots[0].children[0].collapsed_children = 4;
    const { press, type, text, page } = await open();
    await type(by('find'), 'ba');
    expect(text(by('hits'))).toBe('salesOrgChart.hits 1 1');
    expect([...page.querySelectorAll('.found')].map(one => one.getAttribute('data-id'))).toEqual(['b']);
    await press(by('open-branch'));
    expect(service.chart).toHaveBeenLastCalledWith('acc', false, ['a']);
    await press(by('group'));
    expect(service.chart).toHaveBeenLastCalledWith('acc', true, ['a']);
    await press(by('smaller'));
    expect(text(by('zoom'))).toBe('90%');
  });

  it('changes nothing for somebody who may only read', async () => {
    rights = [];
    const { has, find } = await open();
    expect([by('add-person'), by('pick')].map(has)).toEqual([false, false]);
    expect(find(card('a')).getAttribute('draggable')).toBe('false');
  });

  it('says when nobody is there yet, when some are missing, and when it failed', async () => {
    chart = { roots: [], unplaced: [], companies: [] };
    const { fixture, text, has } = await open();
    expect(text('base-message')).toContain('salesOrgChart.empty');
    fixture.destroy();
    chart = { roots: [person('ceo', 'Ceo')], unplaced: [], companies: [], next_cursor: 'x' };
    const large = await open();
    expect(large.has(by('partial'))).toBe(true);
    large.fixture.destroy();
    service.chart.mockReturnValueOnce(throwError(() => ({ kind: 'not_found' })));
    const failed = await open();
    expect(failed.text('base-message')).toContain('words for the error');
    await failed.press('base-message button');
    expect(failed.has(card('ceo'))).toBe(true);
    expect(has(by('partial'))).toBe(false);
  });

  it('turns the cards round in Arabic, and leaves the plane as it is', async () => {
    vi.spyOn(TestBed.inject(LangService), 'isRtl').mockReturnValue(true);
    const { find } = await open();
    expect([find('.plane').getAttribute('dir'), find(card('a')).getAttribute('dir')]).toEqual(['ltr', 'rtl']);
  });
});
