import { TestBed } from '@angular/core/testing';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { EntityService } from '@attome/xrm/core/entity/data';
import { MetricService, ScorecardItem, SpreadBody } from '@attome/xrm/dashboard/data';
import { testChoice, testLink } from '../../testing/list';
import { pageProviders } from '../../testing/page-providers';
import { TargetSpreadDialogComponent, part, sharesBody } from './target-spread-dialog.component';

describe('the shares of a target', () => {
  it('are fractions of one, and only when they add up', () => {
    expect(sharesBody([{ member: ' north ', percent: 60 }, { member: 'south', percent: 40 }, { member: 'east', percent: null }])).toEqual({ north: 0.6, south: 0.4 });
    // regression: three times 33.3% was refused here, and taken by the server.
    expect(sharesBody([{ member: 'north', percent: 33.3 }, { member: 'south', percent: 33.3 }, { member: 'east', percent: 33.3 }])).not.toBeNull();
    // regression: 99.6% passed here and was refused by the server.
    expect(sharesBody([{ member: 'north', percent: 59.6 }, { member: 'south', percent: 40 }])).toBeNull();
    // regression: the second row for a part replaced the first, and its share was lost.
    expect(sharesBody([{ member: 'north', percent: 25 }, { member: 'south', percent: 50 }, { member: 'north', percent: 25 }])).toEqual({ north: 0.5, south: 0.5 });
    expect(sharesBody([{ member: '', percent: 100 }])).toBeNull();
    expect(sharesBody([{ member: 'north', percent: 120 }, { member: 'south', percent: -20 }])).toBeNull();
    expect(sharesBody([])).toBeNull();
  });

  it('come to an amount each', () => {
    expect(part(50_000, { member: 'north', percent: 33.3 })).toBe(16_650);
    expect(part(null, { member: 'north', percent: 10 })).toBeNull();
    expect(part(100, { member: 'north', percent: null })).toBeNull();
  });
});

function render(dimensions = 'region,account_ref', answer: () => Observable<object> = () => of({ children: 2 })) {
  const spreadTarget = vi.fn((_id: string, _body: SpreadBody) => answer());
  TestBed.configureTestingModule({
    imports: [TargetSpreadDialogComponent],
    providers: [
      ...pageProviders({}), { provide: MetricService, useValue: { spreadTarget } },
      { provide: EntityService, useValue: {
        get: () => of({ id: 'm1', data: { dimension_attributes: dimensions, entity_logicalname: 'deal' } }), lookupSearch: () => NEVER,
        getSchema: () => of({ id: 'e1', name: 'Deal', plural_name: 'Deals', fields: [testChoice('region', ['north', 'south']), testLink('account_ref', 'account')], relationships: [] }),
      } },
    ],
  });
  const fixture = TestBed.createComponent(TargetSpreadDialogComponent);
  fixture.componentRef.setInput('item', { metric_id: 'm1', name: 'Revenue', unit: 'SAR', period: 'month', period_start: '2026-09-01T00:00:00Z', target: 50_000 } as unknown as ScorecardItem);
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const all = <T extends HTMLElement>(selector: string) => [...host.querySelectorAll<T>(selector)];
  return {
    fixture, host, spreadTarget, closed, all,
    save: () => { host.querySelector('form')!.dispatchEvent(new Event('submit')); fixture.detectChanges(); },
    saveButton: () => host.querySelector<HTMLButtonElement>('[data-testid="spread-save"]')!,
    percents: (...given: number[]) => {
      all<HTMLInputElement>('td input[type="number"]').forEach((input, at) => { input.valueAsNumber = given[at]; input.dispatchEvent(new Event('input')); });
      fixture.detectChanges();
    },
  };
}

describe('TargetSpreadDialogComponent', () => {
  it('begins with the target there is, and a row for each choice of the field', () => {
    const { host, all } = render();

    expect(host.querySelector<HTMLInputElement>('[data-testid="spread-total"]')?.value).toBe('50000');
    expect(all('[data-testid="spread-dimension"] option').map(one => one.textContent)).toEqual(['region', 'account_ref']);
    expect(all<HTMLSelectElement>('[data-testid="spread-row"] select').map(select => select.selectedOptions[0].textContent)).toEqual(['North', 'South']);
  });

  it('divides the target, and shows what each part comes to', () => {
    const { percents, all, save, saveButton, spreadTarget, closed } = render();
    expect(saveButton().disabled).toBe(true);
    percents(60, 40);

    expect(all('[data-testid="spread-row"] td:nth-child(3)').map(cell => cell.textContent?.replace(/\u00a0/g, ' '))).toEqual(['SAR 30,000', 'SAR 20,000']);
    expect(saveButton().disabled).toBe(false);
    save();
    expect(spreadTarget).toHaveBeenCalledWith('m1', { period_start: '2026-09-01T00:00:00Z', total: 50_000, method: 'share', dimension_attribute: 'region', shares: { north: 0.6, south: 0.4 } });
    expect(closed).toHaveBeenCalledWith({ children: 2 });
  });

  // negative: nothing is sent that the server would refuse.
  it('sends nothing while the shares do not add up', () => {
    const { percents, save, spreadTarget, host } = render();
    percents(60, 30);
    save();

    expect(spreadTarget).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="spread-sum"]')?.classList).toContain('field-error');
  });

  it('divides as last year went without asking for shares', () => {
    const { fixture, host, save, spreadTarget } = render();
    host.querySelector('input[type="radio"][value="last_year"]')!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="spread-row"]')).toBeNull();
    save();

    expect(spreadTarget.mock.calls[0][1]).toEqual({ period_start: '2026-09-01T00:00:00Z', total: 50_000, method: 'last_year', dimension_attribute: 'region' });
  });

  it('finds the records of a link by name, and begins again for another field', () => {
    const { fixture, host, all } = render();
    const field = host.querySelector<HTMLSelectElement>('[data-testid="spread-dimension"]')!;
    field.value = 'account_ref';
    field.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(all('[data-testid="spread-row"] xrm-record-picker')).toHaveLength(1);
    host.querySelector<HTMLElement>('[data-testid="spread-add"]')!.click();
    fixture.detectChanges();
    expect(all('[data-testid="spread-row"]')).toHaveLength(2);
  });

  it('stays open and says why when it could not be saved', () => {
    const { percents, save, closed, host, saveButton } = render(undefined, () => throwError(() => ({ status: 409 })));
    percents(50, 50);
    save();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    expect(closed).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
  });

  it('says so when the metric is not broken down by anything', () => {
    expect(render('').host.textContent).toContain('metricViews.spread.noFields');
  });
});
