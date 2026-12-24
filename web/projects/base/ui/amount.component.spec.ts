import { TestBed } from '@angular/core/testing';
import { LocalFormat } from '@attome/base';
import { describe, expect, it } from 'vitest';
import { AmountComponent, parseAmount } from './amount.component';

describe('parseAmount', () => {
  it('reads an amount however it is written', () => {
    expect(parseAmount('25,000.50')).toBe(25000.5);
    expect(parseAmount('٢٥٬٠٠٠٫٥')).toBe(25000.5);
    expect(parseAmount('SAR 1 200')).toBe(1200);
    expect(parseAmount('-3.25')).toBe(-3.25);
  });

  it('tells nothing from something that is no number', () => {
    expect(parseAmount('  ')).toBeNull();
    expect(parseAmount('12 apples')).toBeUndefined();
    expect(parseAmount('1.2.3')).toBeUndefined();
  });
});

describe('AmountComponent', () => {
  function render(value: number | null, decimals = 2) {
    TestBed.configureTestingModule({
      providers: [{ provide: LocalFormat, useValue: {
        number: (n: number | null, o: Intl.NumberFormatOptions) => n === null ? '' : new Intl.NumberFormat('en-GB', o).format(n),
      } }],
    });
    const fixture = TestBed.createComponent(AmountComponent);
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('decimals', decimals);
    fixture.detectChanges();
    const field = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    return { fixture, field };
  }

  it('shows an amount grouped, with its currency’s decimals', () => {
    expect(render(25000).field.value).toBe('25,000.00');
    TestBed.resetTestingModule();
    expect(render(1.5, 3).field.value).toBe('1.500');
  });

  it('is the plain number while somebody types, and grouped again after', () => {
    const { fixture, field } = render(25000);
    field.dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    expect(field.value).toBe('25000');
    field.value = '30000.5';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe(30000.5);
    expect(field.value).toBe('30,000.50');
  });

  it('keeps what is not a number, marks it, and leaves the amount alone', () => {
    const { fixture, field } = render(10);
    field.dispatchEvent(new Event('focus'));
    field.value = '10x';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe(10);
    expect(field.value).toBe('10x');
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });
});
