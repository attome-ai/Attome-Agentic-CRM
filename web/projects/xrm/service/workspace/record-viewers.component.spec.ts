import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecordViewersComponent } from './record-viewers.component';
import { pageProviders } from '../../testing/page-providers';

describe('RecordViewersComponent (G5-T3)', () => {
  const api = { post: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    api.post.mockReturnValue(of({ viewers: [{ user_id: 'u2', name: 'Sara' }, { user_id: 'u3', name: 'Omar' }], heartbeat_secs: 30 }));
    TestBed.configureTestingModule({ imports: [RecordViewersComponent], providers: pageProviders(api) });
  });

  afterEach(() => vi.useRealTimers());

  function render() {
    const fixture = TestBed.createComponent(RecordViewersComponent);
    fixture.componentRef.setInput('entity', 'service_ticket');
    fixture.componentRef.setInput('recordId', 't1');
    fixture.detectChanges();
    const line = () => (fixture.nativeElement as HTMLElement).querySelector('[data-testid="record-viewers"]');
    return { fixture, line };
  }

  it('names the colleagues who have the record open, and keeps saying it is open here', () => {
    const { fixture, line } = render();
    expect(api.post).toHaveBeenCalledWith('/api/v1/service/viewing', { entity: 'service_ticket', record_id: 't1' });
    expect(line()?.textContent).toContain('Sara and Omar');
    vi.advanceTimersByTime(30_000);
    expect(api.post).toHaveBeenCalledTimes(2);
    fixture.componentRef.setInput('recordId', 't2');
    fixture.detectChanges();
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/service/viewing', { entity: 'service_ticket', record_id: 't2' });
    fixture.destroy();
    vi.advanceTimersByTime(60_000);
    expect(api.post).toHaveBeenCalledTimes(3);
  });

  it('says nothing while nobody else has it open, or when that cannot be read', () => {
    api.post.mockReturnValue(of({ viewers: [] }));
    expect(render().line()).toBeNull();
    api.post.mockReturnValue(throwError(() => new Error('down')));
    expect(render().line()).toBeNull();
  });
});
