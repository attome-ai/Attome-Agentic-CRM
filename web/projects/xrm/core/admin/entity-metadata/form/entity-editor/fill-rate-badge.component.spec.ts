import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { pageProviders } from '../../../../../testing/page-providers';
import { FillRateBadgeComponent } from './fill-rate-badge.component';

describe('FillRateBadgeComponent (L6-T7)', () => {
  function badge(rate: number | null) {
    TestBed.configureTestingModule({ imports: [FillRateBadgeComponent], providers: pageProviders({}) });
    const fixture = TestBed.createComponent(FillRateBadgeComponent);
    fixture.componentRef.setInput('rate', rate);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('[data-fill-rate]');
  }

  it('says how full a field is, and nothing for a field nobody measured', () => {
    expect(badge(95)?.textContent).toBe('95%');
    expect(badge(95)?.getAttribute('data-tone')).toBe('good');
    TestBed.resetTestingModule();
    expect(badge(20)?.getAttribute('data-tone')).toBe('danger');
    TestBed.resetTestingModule();
    expect(badge(null)).toBeNull();
  });
});
