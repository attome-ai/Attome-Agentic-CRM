import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, UserPreferencesService, provideAttomeI18n } from '@attome/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DueDayComponent } from './due-day.component';

describe('base-due-day', () => {
  // Late in the evening in London: the 25th has begun in Riyadh.
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T22:30:00Z') }));
  afterEach(() => vi.useRealTimers());

  function open(at: string | null, done = false, timezone = 'UTC'): string {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [
      provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } },
      { provide: UserPreferencesService, useValue: { timezone: () => timezone, calendar: () => null, digits: () => null } },
    ] });
    const fixture = TestBed.createComponent(DueDayComponent);
    fixture.componentRef.setInput('at', at);
    fixture.componentRef.setInput('done', done);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ').trim();
  }

  // regression: what was due today was called overdue all day long.
  it('calls a day overdue once it has passed where the reader is, not before', () => {
    expect(open('2026-12-24')).toBe('24 Dec 2026');
    expect(open('2026-12-23')).toBe('23 Dec 2026 Overdue');
    expect(open('2026-12-24', false, 'Asia/Riyadh')).toBe('24 Dec 2026 Overdue');
  });

  it('calls a moment overdue as soon as it has passed, and nothing that is done', () => {
    expect(open('2026-12-24T22:00:00Z')).toBe('24 Dec 2026 Overdue');
    expect(open('2026-12-24T23:00:00Z')).toBe('24 Dec 2026');
    expect(open('2026-12-01', true)).toBe('1 Dec 2026');
    expect(open(null)).toBe('—');
  });
});
