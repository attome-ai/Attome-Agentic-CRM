import { TestBed } from '@angular/core/testing';
import { NEVER, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { DashboardParameter } from '@attome/xrm/dashboard/data';
import { testChoice, testField, testLink } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { DashboardFilterComponent } from './dashboard-filter.component';

const fields: FieldSchema[] = [testChoice('status', ['open', 'closed_won']), testField('is_new', 'bool'), testField('city'), testLink('account_ref', 'account')];

/** A filter that narrows `field` of a deal. */
function render(part: Partial<DashboardParameter>, field?: string, value = '') {
  TestBed.configureTestingModule({
    imports: [DashboardFilterComponent],
    providers: [...pageProviders({}), { provide: EntityService, useValue: {
      getSchema: () => of({ id: 'e1', name: 'Deal', plural_name: 'Deals', fields, relationships: [] }), lookupSearch: () => NEVER,
    } }],
  });
  const fixture = TestBed.createComponent(DashboardFilterComponent);
  const inputs = { parameter: { id: 'p1', name: 'deal_stage', name_ar: null, page_id: null, parameter_type: 'text', default_value: null, lookup_entity: null, ...part }, value, narrows: field ? { entity: 'deal', field } : null };
  for (const [name, given] of Object.entries(inputs)) fixture.componentRef.setInput(name, given);
  const changed: string[] = [];
  fixture.componentInstance.changed.subscribe(text => changed.push(text));
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const put = (selector: string, text: string) => {
    const node = host.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    node.value = text;
    node.dispatchEvent(new Event('change'));
  };
  return { host, changed, put, offered: () => [...host.querySelectorAll('option')].map(option => option.textContent?.trim()) };
}

describe('DashboardFilterComponent', () => {
  // regression: a choice had to be typed as its code, and a record as its id.
  it('offers the choices of the field it narrows', () => {
    const { host, offered, put, changed } = render({}, 'status', 'open');

    expect(host.querySelector('label')?.textContent).toContain('Deal stage');
    expect(offered()).toEqual(['dashboard.viewer.filterAllPlaceholder', 'Open', 'Closed won']);
    expect(host.querySelector('select')?.value).toBe('open');
    put('select', 'closed_won');
    put('select', '');
    expect(changed).toEqual(['closed_won', '']);
  });

  it('keeps a choice an address names although it is no longer there', () => {
    expect(render({}, 'status', 'on_hold').offered().at(-1)).toBe('On hold');
  });

  it('offers yes and no', () => {
    expect(render({}, 'is_new').offered().slice(1)).toEqual(['ui.yes', 'ui.no']);
  });

  it('finds a record by its name, by what it narrows or by its own setting', () => {
    expect(render({}, 'account_ref').host.querySelector('xrm-record-picker')).not.toBeNull();
    TestBed.resetTestingModule();
    expect(render({ parameter_type: 'entity_lookup', lookup_entity: 'account' }).host.querySelector('xrm-record-picker')).not.toBeNull();
  });

  it('takes a number or a text where nothing can be offered', () => {
    expect(render({ parameter_type: 'number' }, 'status').host.querySelector('input')?.type).toBe('number');
    TestBed.resetTestingModule();
    const { host, put, changed } = render({}, 'city');
    expect(host.querySelector('input')?.type).toBe('text');
    put('input', 'Riyadh');
    expect(changed).toEqual(['Riyadh']);
  });

  it('takes two days, and names each for those who hear the page', () => {
    const { host, put, changed } = render({ name: 'Closed', parameter_type: 'date_range' }, undefined, '2026-04-01..2026-04-30');

    expect([...host.querySelectorAll('input')].map(input => [input.value, input.getAttribute('aria-label')])).toEqual([
      ['2026-04-01', 'dashboard.viewer.from Closed'], ['2026-04-30', 'dashboard.viewer.to Closed'],
    ]);
    put('[data-edge="to"]', '2026-05-15');
    put('[data-edge="from"]', '2026-05-20');
    expect(changed).toEqual(['2026-04-01..2026-05-15', '2026-05-20..2026-05-20']);
  });
});
