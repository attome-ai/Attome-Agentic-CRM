import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ListCondition } from '@attome/xrm/core/entity/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { testChoice, testField } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { ConditionsComponent } from './conditions.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConditionsComponent],
  template: '<xrm-conditions [fields]="fields" [(conditions)]="conditions" />',
})
class HostComponent {
  readonly fields = [testField('name'), testChoice('stage', ['new', 'won']), testField('amount', 'number'), testField('signed', 'bool')];
  readonly conditions = signal<readonly ListCondition[]>([{ field: 'name', operator: 'contains', value: 'a' }]);
}

describe('ConditionsComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [HostComponent], providers: pageProviders({}) }));

  function open() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const rows = () => [...el.querySelectorAll<HTMLElement>('[data-testid="filter-condition"]')];
    const conditions = () => fixture.componentInstance.conditions();
    const box = () => fixture.debugElement.children[0].componentInstance as ConditionsComponent;
    return { fixture, el, rows, conditions, box };
  }

  it('keeps the box a person types in', () => {
    const { fixture, rows, conditions } = open();
    const typed = rows()[0].querySelector<HTMLInputElement>('[data-value]')!;
    typed.value = 'abc';
    typed.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(conditions()).toMatchObject([{ field: 'name', value: 'abc' }]);
    expect(rows()[0].querySelector('[data-value]')).toBe(typed);
  });

  it('adds a condition, chooses values and takes one away', () => {
    const { fixture, rows, conditions, box } = open();
    box().add({ value: 'stage', label: 'stage' });
    fixture.detectChanges();
    expect(rows().map(row => row.dataset['field'])).toEqual(['name', 'stage']);
    rows()[1].querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click();
    fixture.detectChanges();
    expect(conditions()[1]).toMatchObject({ field: 'stage', value: ['won'] });
    rows()[0].querySelector<HTMLButtonElement>('[data-remove]')!.click();
    fixture.detectChanges();
    expect(conditions().map(each => each.field)).toEqual(['stage']);
  });

  it('shows what the page around it sets', () => {
    const { fixture, rows } = open();
    fixture.componentInstance.conditions.set([{ field: 'signed', value: true }, { field: 'amount', operator: 'gt', value: '5' }]);
    fixture.detectChanges();
    expect(rows().map(row => row.dataset['field'])).toEqual(['signed', 'amount']);
    expect(rows()[0].querySelector('[aria-pressed="true"]')!.textContent).toContain('ui.yes');
  });
});
