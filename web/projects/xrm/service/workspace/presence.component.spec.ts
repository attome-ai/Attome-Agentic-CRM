import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PresenceComponent, toPresence } from './presence.component';
import { pageProviders } from '../../testing/page-providers';

describe('toPresence', () => {
  it('reads busy and away, and treats anything else as available', () => {
    expect(toPresence('busy')).toBe('busy');
    expect(toPresence('away')).toBe('away');
    expect(toPresence('available')).toBe('available');
    expect(toPresence(null)).toBe('available');
    expect(toPresence('on the moon')).toBe('available');
  });
});

describe('PresenceComponent (G5-T3)', () => {
  const api = { get: vi.fn(), put: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    api.get.mockReturnValue(of({ items: [{ key: 'service.presence', value: 'busy' }] }));
    api.put.mockReturnValue(of({}));
    TestBed.configureTestingModule({ imports: [PresenceComponent], providers: pageProviders(api) });
  });

  function render() {
    const fixture = TestBed.createComponent(PresenceComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('shows my stored presence and saves a change as my own setting', () => {
    const fixture = render();
    const select = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="presence-select"]') as HTMLSelectElement;
    expect(select.value).toBe('busy');
    select.value = 'away';
    select.dispatchEvent(new Event('change'));
    expect(api.put).toHaveBeenCalledWith('/api/v1/settings/me/service.presence', { value: 'away' });
    expect(fixture.componentInstance.presence()).toBe('away');
  });

  it('puts the old presence back when saving fails', () => {
    api.put.mockReturnValue(throwError(() => new Error('down')));
    const fixture = render();
    fixture.componentInstance.setPresence('available');
    fixture.detectChanges();
    expect(fixture.componentInstance.presence()).toBe('busy');
    expect((fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')).not.toBeNull();
  });
});
