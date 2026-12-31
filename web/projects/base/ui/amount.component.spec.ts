import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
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

@Component({ imports: [AmountComponent, ReactiveFormsModule], template: '<base-amount [formControl]="price" />' })
class PriceFormComponent { readonly price = new FormControl<number | null>(10); }

describe('AmountComponent', () => {
  const inEnglish = () => TestBed.configureTestingModule({
    providers: [{ provide: LocalFormat, useValue: {
      number: (n: number | null, o: Intl.NumberFormatOptions) => n === null ? '' : new Intl.NumberFormat('en-GB', o).format(n),
    } }],
  });
  function render(value: number | null, decimals = 2) {
    inEnglish();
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

  // regression: the selection was gone once the plain number was drawn, so "3" typed into 25,000.00 made it 250003.
  it('is selected when somebody goes into it, so that typing replaces it', async () => {
    const { fixture, field } = render(25000);
    field.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    fixture.detectChanges();
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(['25000', 0, 5]);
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

  // regression: a form with "10x" as its price was saved with the old price, and said so to nobody.
  it('holds up the form it stands in until there is a number again', () => {
    inEnglish();
    const fixture = TestBed.createComponent(PriceFormComponent);
    fixture.detectChanges();
    const { price } = fixture.componentInstance;
    const field = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const type = (text: string) => { field.value = text; field.dispatchEvent(new Event('input')); };
    type('10x');
    expect([price.value, price.dirty, price.errors]).toEqual([10, true, { number: true }]);
    type('10');
    expect([price.value, price.valid]).toEqual([10, true]);
    type('x');
    price.reset(12);
    expect([price.value, price.valid]).toEqual([12, true]);
  });
});
