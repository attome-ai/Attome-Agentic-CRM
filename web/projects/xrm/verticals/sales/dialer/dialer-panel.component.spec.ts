import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { NativeService } from '@attome/base/native';
import { EntityService } from '@attome/xrm/core/entity';
import { Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { DialerPanelComponent, previewLines } from './dialer-panel.component';
import { DialerService } from './dialer.service';

describe('dialer helpers (D21-T11)', () => {
  it('previews a record by its name and role', () => {
    expect(previewLines({ full_name: 'Lina Haddad', job_title: 'CFO', company_name: 'Acme' }))
      .toEqual({ name: 'Lina Haddad', detail: 'CFO · Acme' });
    expect(previewLines({}).detail).toBeNull();
  });
});

describe('the call screen (D21-T11)', () => {
  const dialer = { claim: vi.fn(), dial: vi.fn(), outcome: vi.fn(), skip: vi.fn(), voicemail: vi.fn() };
  const entities = { get: vi.fn(), list: vi.fn() };
  const prompt = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    entities.get.mockImplementation((entity: string, id: string) => of(entity === 'call_list'
      ? { id, row_version: 1, data: { name: 'Renewals', countdown_seconds: 3, voicemail_enabled: false } }
      : { id, row_version: 1, data: { full_name: id === 'c1' ? 'Lina Haddad' : 'Omar Saleh' } }));
    dialer.claim
      .mockReturnValueOnce(of({ member: { member_id: 'm1', entity_name: 'contact', record_id: 'c1', phone: '+966500000001' }, skipped: [] }))
      .mockReturnValueOnce(of({ member: { member_id: 'm2', entity_name: 'contact', record_id: 'c2', phone: '+966500000002' }, skipped: [] }));
    dialer.dial.mockReturnValue(of({ call_id: 'call-1', activity_id: 'a1' }));
    dialer.outcome.mockReturnValue(of({ attempt_id: 't1', attempt_number: 1, member_status: 'done' }));
    dialer.skip.mockReturnValue(of({}));
    TestBed.configureTestingModule({
      imports: [DialerPanelComponent],
      providers: [
        ...pageProviders({ get: vi.fn(() => of({ items: [] })) }),
        { provide: DialerService, useValue: dialer }, { provide: EntityService, useValue: entities }, { provide: DialogService, useValue: { prompt } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  function render() {
    const fixture = TestBed.createComponent(DialerPanelComponent);
    fixture.componentRef.setInput('id', 'list-1');
    fixture.detectChanges();
    TestBed.flushEffects();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const press = (selector: string) => { el.querySelector<HTMLElement>(selector)!.click(); fixture.detectChanges(); };
    return { fixture, el, press };
  }

  it('shows the next person after an outcome', () => {
    const { fixture, el, press } = render();
    expect(el.querySelector('h1')?.textContent).toContain('Renewals');
    press('[data-testid="dp-start"]');
    expect(el.querySelector('[data-testid="dp-member"]')?.textContent).toContain('Lina Haddad');
    expect(el.querySelector('[data-testid="dp-countdown"]')?.textContent).toContain('3 seconds');
    // Nothing to say about a call that has not begun.
    expect(el.querySelector('[data-outcome]')).toBeNull();
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(dialer.dial).toHaveBeenCalledWith('list-1', { to: '+966500000001', entity_name: 'contact', record_id: 'c1' });
    press('[data-outcome="connected"]');
    expect(dialer.outcome).toHaveBeenCalledWith('m1', expect.objectContaining({ outcome: 'connected', activity_id: 'a1' }));
    expect(el.querySelector('[data-testid="dp-member"]')?.textContent).toContain('Omar Saleh');
  });

  it('asks why somebody is skipped, and calls nobody meanwhile', async () => {
    const { fixture, el, press } = render();
    let answer: (text: string | null) => void = () => undefined;
    prompt.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    press('[data-testid="dp-start"]');
    press('[data-testid="dp-skip"]');
    vi.advanceTimersByTime(10_000);
    expect(dialer.dial).not.toHaveBeenCalled();
    answer('On holiday');
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(dialer.skip).toHaveBeenCalledWith('m1', 'On holiday');
    expect(el.querySelector('[data-testid="dp-member"]')?.textContent).toContain('Omar Saleh');
  });

  it('lets the phone make the call in the phone app, and asks how it went afterwards', () => {
    // D21-T12: inside the phone app the phone's own dialer places the call.
    const resumed = new Subject<void>();
    const native = { isNative: () => true, openTel: vi.fn(), onResume: () => resumed.asObservable() };
    TestBed.overrideProvider(NativeService, { useValue: native });
    const { fixture, el, press } = render();
    press('[data-testid="dp-start"]');
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(native.openTel).toHaveBeenCalledWith('+966500000001');
    expect(dialer.dial).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="dp-ask-outcome"]')).toBeNull();
    vi.advanceTimersByTime(45_000);
    resumed.next();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="dp-ask-outcome"]')?.textContent).toContain('salesDialer.howDidItGo');
    press('[data-outcome="no_answer"]');
    expect(dialer.outcome).toHaveBeenCalledWith('m1', expect.objectContaining({ outcome: 'no_answer', activity_id: null, duration_seconds: 45 }));
    expect(el.querySelector('[data-testid="dp-ask-outcome"]')).toBeNull();
  });

  it('keeps phone numbers left to right', () => {
    const { el, press } = render();
    press('[data-testid="dp-start"]');
    expect(el.querySelector('.dp-phone')?.getAttribute('dir')).toBe('ltr');
  });
});
