import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { RecordCodeComponent, recordLink } from './record-code.component';

const field = (name: string, field_type: 'text' | 'number' | 'date'): FieldSchema => ({
  id: name, entity_id: 'e', name, display_name: name, field_type, options: null, sort_order: 0, is_required: false,
});

describe('RecordCodeComponent (B16-T11)', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [RecordCodeComponent], providers: pageProviders({}) }));

  it('the link names only the entity and the id', () => {
    expect(recordLink('https://crm.example.com/', 'contact', 'abc')).toBe('https://crm.example.com/r/contact/abc');
  });

  it('draws the record link once it is open, and offers filled text and number values only', async () => {
    const fixture = TestBed.createComponent(RecordCodeComponent);
    const page = fixture.componentInstance;
    fixture.componentRef.setInput('entity', 'product');
    fixture.componentRef.setInput('recordId', 'p1');
    fixture.componentRef.setInput('fields', [field('sku', 'text'), field('weight', 'number'), field('made', 'date'), field('note', 'text')]);
    fixture.componentRef.setInput('values', { sku: '4006381333931', weight: 2, made: '2026-01-01', note: '' });
    fixture.detectChanges();
    expect(page.image()).toBeNull();
    expect(page.valueFields().map(f => f.name)).toEqual(['sku', 'weight']);

    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page.image()).toMatch(/^data:image\/svg\+xml/));
    const link = page.image();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="record-code-image"]')).not.toBeNull();

    page.source.set('sku');
    page.kind.set('ean13');
    fixture.detectChanges();
    await vi.waitFor(() => expect(page.image()).not.toBe(link));
    expect(page.failed()).toBe(false);
  });

  it('says so when a value cannot be drawn as that kind of code', async () => {
    const fixture = TestBed.createComponent(RecordCodeComponent);
    const page = fixture.componentInstance;
    fixture.componentRef.setInput('entity', 'product');
    fixture.componentRef.setInput('recordId', 'p1');
    fixture.componentRef.setInput('values', { sku: 'not a number' });
    page.source.set('sku');
    page.kind.set('ean13');
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page.failed()).toBe(true));
    expect(page.image()).toBeNull();
  });
});
