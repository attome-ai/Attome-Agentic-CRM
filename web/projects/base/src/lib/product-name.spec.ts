import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { ProductName } from './product-name';

describe('ProductName', () => {
  it('puts the company\'s name in place of ours only where it asked for that', () => {
    const product = TestBed.inject(ProductName);
    expect([product.name(), product.in('A new version of Attome is ready.')]).toEqual(['Attome', 'A new version of Attome is ready.']);
    product.instead.set('Najd Desk');
    expect([product.name(), product.in('Attome is locked. Open Attome.')]).toEqual(['Najd Desk', 'Najd Desk is locked. Open Najd Desk.']);
  });
});
