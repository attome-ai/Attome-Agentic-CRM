import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { Outcome } from '@attome/xrm/core/entity/kit';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { REMINDER_ENTITY, RemindMeComponent } from './remind-me.component';

describe('RemindMeComponent', () => {
  const RECORD = '01900000-0000-7000-8000-0000000000b1';
  let create: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    create = vi.fn(() => of({ data: { id: 'r1' } }));
    TestBed.configureTestingModule({
      imports: [RemindMeComponent],
      providers: [...pageProviders({}, 'u-1'), { provide: EntityService, useValue: { create } }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(RemindMeComponent);
    fixture.componentRef.setInput('entity', 'service_ticket');
    fixture.componentRef.setInput('recordId', RECORD);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    const closed: (Outcome | null)[] = [];
    fixture.componentInstance.closed.subscribe(outcome => closed.push(outcome));
    const q = <T extends HTMLElement = HTMLElement>(testId: string) =>
      (fixture.nativeElement as HTMLElement).querySelector<T>(`[data-testid="${testId}"]`);
    const type = (testId: string, value: string) => {
      const box = q<HTMLInputElement>(testId)!;
      box.value = value;
      box.dispatchEvent(new Event('input'));
    };
    const save = () => {
      fixture.componentInstance.save();
      fixture.detectChanges();
    };
    return { q, type, save, closed };
  }

  it('proposes an hour from now and keeps the reminder for the signed-in person', () => {
    const { q, type, save, closed } = render();
    expect(q<HTMLInputElement>('remind-me-when')!.value).not.toBe('');
    type('remind-me-note', '  Call the customer back  ');
    save();
    const [entity, body] = create.mock.calls[0];
    expect(entity).toBe(REMINDER_ENTITY);
    expect(body).toMatchObject({
      user_ref: 'u-1', entity_name: 'service_ticket', record_id: RECORD, note: 'Call the customer back', status: 'pending',
    });
    expect(new Date(body.remind_at as string).getTime()).toBeGreaterThan(Date.now());
    expect(closed).toEqual([{ tone: 'good', text: 'reminders.saved' }]);
  });

  it('refuses a time in the past without calling the server', () => {
    const { q, type, save, closed } = render();
    type('remind-me-when', '2001-01-01T09:00');
    save();
    expect(create).not.toHaveBeenCalled();
    expect(q('remind-me-error')?.textContent).toContain('reminders.error.past');
    expect(closed).toEqual([]);
  });

  it('stays open and says why when the server refuses', () => {
    create.mockReturnValue(throwError(() => ({ kind: 'forbidden', status: 403, message: 'Forbidden' })));
    const { q, save, closed } = render();
    save();
    expect(q('remind-me-error')?.getAttribute('role')).toBe('alert');
    expect(q('remind-me-error')?.textContent).toContain('reminders.error.forbidden');
    expect(closed).toEqual([]);
  });
});
