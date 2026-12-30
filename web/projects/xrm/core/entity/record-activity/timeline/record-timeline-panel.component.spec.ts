import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveChannel, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { pageProviders } from '../../../../testing/page-providers';
import { RECORD_PAGE } from '@attome/xrm/core/entity/data';
import { ActivityFormComponent } from '../activities/activity-form.component';
import { EmailFormComponent } from '../messages/email-form.component';
import { RecordTimelinePanelComponent, TIMELINE_PAGE_SIZE, contactGaps } from './record-timeline-panel.component';
import { RecordTimelineService, TimelineEntry, timelineSummary } from './record-timeline.service';

function entry(id: string, kind: TimelineEntry['kind'], summary: string): TimelineEntry {
  return {
    kind,
    occurred_at: '2026-09-23T10:00:00Z',
    source_entity: kind === 'note' ? 'note' : 'audit_header',
    source_id: id,
    summary,
    detail: kind === 'audit_event' ? { operation: 'updated', changed_fields: ['name'] } : { title: summary, subject: summary },
    actor: null,
    actor_kind: 'person',
    run_id: null,
    source_record: { entity: 'contact', id: 'c1' },
  } as TimelineEntry;
}

/** An entry at `at`, of `kind`. */
function at(id: string, kind: TimelineEntry['kind'], when: string, pinned = false): TimelineEntry {
  return { ...entry(id, kind, id), occurred_at: when, pinned } as TimelineEntry;
}

describe('RecordTimelinePanelComponent', () => {
  let timeline: ReturnType<typeof vi.fn>;
  let summary: ReturnType<typeof vi.fn>;
  let pinned: ReturnType<typeof vi.fn>;
  let pin: ReturnType<typeof vi.fn>;
  let unpin: ReturnType<typeof vi.fn>;
  let addNote: ReturnType<typeof vi.fn>;
  let confirm: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    timeline = vi.fn();
    summary = vi.fn().mockReturnValue(of(null));
    pinned = vi.fn().mockReturnValue(of({ items: [] }));
    pin = vi.fn().mockReturnValue(of(undefined));
    unpin = vi.fn().mockReturnValue(of(undefined));
    addNote = vi.fn().mockReturnValue(of({}));
    confirm = vi.fn().mockResolvedValue(false);
    TestBed.configureTestingModule({
      imports: [RecordTimelinePanelComponent],
      providers: [
        ...pageProviders({}),
        { provide: RecordTimelineService, useValue: { timeline, summary, pinned, pin, unpin, addNote } },
        { provide: RECORD_PAGE, useValue: () => ({ viewOnly: () => false }) },
        { provide: DialogService, useValue: { confirm } },
      ],
    });
  });

  afterEach(() => { vi.useRealTimers(); });

  function mount() {
    const fixture = TestBed.createComponent(RecordTimelinePanelComponent);
    fixture.componentRef.setInput('entityName', 'contact');
    fixture.componentRef.setInput('recordId', 'rec-1');
    fixture.detectChanges();
    return fixture;
  }

  it('loads the first page for the record and renders each entry', () => {
    timeline.mockReturnValue(of({ items: [entry('a', 'audit_event', 'updated by Ann'), entry('b', 'note', 'Note: hi')] }));
    const fixture = mount();
    expect(timeline).toHaveBeenCalledWith('contact', 'rec-1', { cursor: null, pageSize: TIMELINE_PAGE_SIZE, kinds: [] });
    const el: HTMLElement = fixture.nativeElement;
    const items = el.querySelectorAll('[data-testid="timeline-entry"]');
    expect(items.length).toBe(2);
    expect(items[0].textContent).toContain('recordTimeline.changed Name');
    expect(items[1].textContent).toContain('Note: hi');
    expect(el.querySelector('[data-testid="timeline-load-more"]')).toBeNull();
  });

  it('appends the next page with the returned cursor on "load more"', () => {
    timeline.mockReturnValueOnce(of({ items: [entry('a', 'note', 'first')], next_cursor: 'CUR' }));
    timeline.mockReturnValueOnce(of({ items: [entry('b', 'note', 'second')] }));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-load-more"]')!.click();
    fixture.detectChanges();
    expect(timeline).toHaveBeenLastCalledWith('contact', 'rec-1', { cursor: 'CUR', pageSize: TIMELINE_PAGE_SIZE, kinds: [] });
    expect(el.querySelectorAll('[data-testid="timeline-entry"]').length).toBe(2);
    expect(el.querySelector('[data-testid="timeline-load-more"]')).toBeNull();
  });

  it('refetches from the first page, filtered, when a kind chip is toggled', () => {
    timeline.mockReturnValueOnce(of({ items: [entry('a', 'note', 'first')], next_cursor: 'CUR' }));
    timeline.mockReturnValueOnce(of({ items: [entry('c', 'note', 'only notes')] }));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-chip-note"]')!.click();
    fixture.detectChanges();
    expect(timeline).toHaveBeenLastCalledWith('contact', 'rec-1', { cursor: null, pageSize: TIMELINE_PAGE_SIZE, kinds: ['note'] });
    const items = el.querySelectorAll('[data-testid="timeline-entry"]');
    expect(items.length).toBe(1);
    expect(items[0].textContent).toContain('only notes');
    expect(el.querySelector('[data-testid="timeline-chip-note"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('offers to look only at approvals once the record has one, and keeps offering it while it filters', () => {
    timeline.mockReturnValueOnce(of({ items: [entry('a', 'note', 'first'), entry('b', 'approval', 'Discount')] }));
    timeline.mockReturnValueOnce(of({ items: [entry('a', 'note', 'first')] }));
    const fixture = mount();
    const chip = (kind: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(`[data-testid="timeline-chip-${kind}"]`);
    expect([!!chip('approval'), !!chip('web_visit')]).toEqual([true, false]);
    chip('note')!.click();
    fixture.detectChanges();
    expect(chip('approval')).not.toBeNull();
    fixture.componentRef.setInput('recordId', 'rec-2');
    timeline.mockReturnValue(of({ items: [] }));
    fixture.detectChanges();
    expect(chip('approval')).toBeNull();
  });

  it('shows an error and no entries when the request fails', () => {
    timeline.mockReturnValue(throwError(() => new Error('boom')));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('recordTimeline.error');
    expect(el.querySelector('[data-testid="timeline-empty"]')).toBeNull();
  });

  it('says so when the record has no entries', () => {
    timeline.mockReturnValue(of({ items: [] }));
    const fixture = mount();
    expect(fixture.nativeElement.querySelector('[data-testid="timeline-empty"]')).not.toBeNull();
  });

  it('shows the summary on open with its cited events, and a citation marks its entry', () => {
    timeline.mockReturnValue(of({ items: [entry('a', 'note', 'Note: discount approved'), entry('b', 'note', 'Note: hi')] }));
    summary.mockReturnValue(of({
      answer: 'The discount was approved.',
      citations: [{ evidence: 'E1', kind: 'note', source_id: 'a', occurred_at: '2026-09-23T10:00:00Z' }],
    }));
    const fixture = mount();
    expect(summary).toHaveBeenCalledWith('contact', 'rec-1');
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[data-testid="timeline-summary"]')?.textContent).toContain('The discount was approved.');
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-cite-a"]')!.click();
    fixture.detectChanges();
    expect(el.querySelector('#tl-a')?.getAttribute('aria-current')).toBe('true');
    expect(el.querySelector('#tl-b')?.hasAttribute('aria-current')).toBe(false);
  });

  it('shows no summary when there is none or AI is unavailable', () => {
    timeline.mockReturnValue(of({ items: [entry('a', 'note', 'Note: hi')] }));
    summary.mockReturnValue(throwError(() => new Error('ai off')));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[data-testid="timeline-summary"]')).toBeNull();
    expect(el.querySelector('[data-testid="message-loading"]')).toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it('reads the summary only from a completed outcome with an answer', () => {
    expect(timelineSummary({ status: 'completed', result: { answer: 'x', citations: [] } }))
      .toEqual({ answer: 'x', citations: [] });
    expect(timelineSummary({ status: 'completed', result: { answer: null } })).toBeNull();
    expect(timelineSummary({ status: 'pending_confirmation' })).toBeNull();
    expect(timelineSummary(null)).toBeNull();
  });

  it('shows the pinned entries on top and pins an entry from the list', () => {
    timeline.mockReturnValue(of({ items: [at('a', 'note', '2026-09-23T10:00:00Z')] }));
    pinned.mockReturnValueOnce(of({ items: [at('p', 'note', '2026-09-01T10:00:00Z', true)] }));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    expect(pinned).toHaveBeenCalledWith('contact', 'rec-1');
    expect(el.querySelectorAll('[data-testid="timeline-pinned-entry"]').length).toBe(1);
    const button = el.querySelector<HTMLButtonElement>('[data-testid="timeline-pin-a"]')!;
    expect(button.getAttribute('aria-pressed')).toBe('false');
    button.click();
    fixture.detectChanges();
    expect(pin).toHaveBeenCalledWith('contact', 'rec-1', expect.objectContaining({ source_id: 'a' }));
    expect(el.querySelector('[data-testid="timeline-pin-a"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(pinned).toHaveBeenCalledTimes(2);
  });

  it('marks a long gap between contacts', () => {
    timeline.mockReturnValue(of({ items: [
      at('c2', 'communication', '2026-09-30T10:00:00Z'),
      at('n1', 'note', '2026-09-20T10:00:00Z'),
      at('c1', 'communication', '2026-09-01T10:00:00Z'),
    ] }));
    const fixture = mount();
    const gaps = fixture.nativeElement.querySelectorAll('[data-testid="timeline-gap"]');
    expect(gaps.length).toBe(1);
    const gap = contactGaps([
      at('c2', 'communication', '2026-09-30T10:00:00Z'),
      at('c1', 'communication', '2026-09-01T10:00:00Z'),
    ], 14);
    expect([...gap.entries()]).toEqual([[1, 29]]);
    expect(contactGaps([at('c1', 'communication', '2026-09-01T10:00:00Z')], 14).size).toBe(0);
    expect(contactGaps([
      at('c2', 'communication', '2026-09-05T10:00:00Z'),
      at('c1', 'communication', '2026-09-01T10:00:00Z'),
    ], 14).size).toBe(0);
  });

  it('adds a note inline and shows the timeline again', () => {
    timeline.mockReturnValue(of({ items: [] }));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-add-note"]')!.click();
    fixture.detectChanges();
    fixture.componentInstance.note.set('Called back, wants a quote');
    fixture.detectChanges();
    fixture.componentInstance.saveNote();
    fixture.detectChanges();
    expect(addNote).toHaveBeenCalledWith('contact', 'rec-1', 'Called back, wants a quote');
    expect(el.querySelector('[data-testid="timeline-form"]')).toBeNull();
    expect(timeline).toHaveBeenCalledTimes(2);
  });

  it('plans something and writes a call down with the form of the Activities tab, then asks again', () => {
    timeline.mockReturnValue(of({ items: [] }));
    const fixture = mount();
    const form = () => fixture.debugElement.query(By.directive(ActivityFormComponent))?.componentInstance as ActivityFormComponent | undefined;
    fixture.nativeElement.querySelector('[data-testid="timeline-plan"]').click();
    fixture.detectChanges();
    expect([form()!.made(), form()!.entity(), form()!.recordId()]).toEqual([false, 'contact', 'rec-1']);
    fixture.nativeElement.querySelector('[data-testid="timeline-log-call"]').click();
    fixture.detectChanges();
    expect(form()!.made()).toBe(true);
    form()!.saved.emit('The call is written down.');
    fixture.detectChanges();
    expect(form()).toBeUndefined();
    expect(timeline).toHaveBeenCalledTimes(2);
  });

  // regression: every note written anywhere in the company counted as new on every open record.
  it('says how many entries came since, and shows them', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const known = at('n1', 'note', '2026-09-01T10:00:00Z');
    timeline.mockReturnValue(of({ items: [known] }));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    const happens = (...changes: { entity: string; id: string; op: 'create' | 'update' }[]) => {
      TestBed.inject(LiveChannel).records.next({ changes });
      vi.advanceTimersByTime(2000);
      fixture.detectChanges();
    };
    happens({ entity: 'contact', id: 'other', op: 'update' }, { entity: 'note', id: 'n9', op: 'update' });
    expect(timeline).toHaveBeenCalledTimes(1);
    // A note that turns out to be another record's.
    happens({ entity: 'note', id: 'n9', op: 'create' });
    expect(timeline).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[data-testid="timeline-fresh"]')).toBeNull();
    // An older entry is not news either: the first page has room for it once another one is gone.
    timeline.mockReturnValue(of({ items: [at('n3', 'note', '2026-09-02T09:00:00Z'), at('n2', 'note', '2026-09-02T08:00:00Z'), known, at('n0', 'note', '2026-08-01T10:00:00Z')] }));
    happens({ entity: 'contact', id: 'rec-1', op: 'update' }, { entity: 'note', id: 'n3', op: 'create' });
    expect([timeline.mock.calls.length, fixture.componentInstance.fresh()]).toEqual([3, 2]);
    el.querySelector<HTMLButtonElement>('[data-testid="timeline-fresh"]')!.click();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="timeline-fresh"]')).toBeNull();
    expect(el.querySelectorAll('[data-testid="timeline-entry"]')).toHaveLength(4);
  });

  it('answers an email where it stands, on the record the email is kept on, and reads the timeline again', () => {
    const mail = (id: string, detail: object) => ({ ...at(id, 'communication', '2026-09-01T10:00:00Z'), detail, source_record: { entity: 'account', id: 'a1' } }) as TimelineEntry;
    timeline.mockReturnValue(of({ items: [
      mail('c1', { subject: 'Prices', channel: 'email' }), mail('c2', { subject: 'Draft', channel: 'email', status: 'draft' }), mail('c3', { subject: 'Hi', channel: 'sms' }),
      at('n1', 'note', '2026-09-01T09:00:00Z'),
    ] }));
    const fixture = mount();
    const el: HTMLElement = fixture.nativeElement;
    const answers = () => el.querySelectorAll<HTMLButtonElement>('[data-testid="timeline-reply"]');
    expect(answers()).toHaveLength(1);
    answers()[0].click();
    fixture.detectChanges();
    const form = fixture.debugElement.query(By.directive(EmailFormComponent)).componentInstance as EmailFormComponent;
    expect([form.answers(), form.entity(), form.recordId()]).toEqual(['c1', 'account', 'a1']);
    form.sent.emit('sent');
    fixture.detectChanges();
    expect(el.querySelector('xrm-email-form')).toBeNull();
    expect(timeline).toHaveBeenCalledTimes(2);
  });

  // regression: the text went without a word when another form was opened or the list was read anew.
  it('asks before something half-written goes', async () => {
    timeline.mockReturnValue(of({ items: [{ ...at('c1', 'communication', '2026-09-01T10:00:00Z'), detail: { channel: 'email', subject: 'Prices' } }] }));
    const fixture = mount();
    const { note, form, answering } = fixture.componentInstance;
    const press = async (id: string) => {
      fixture.nativeElement.querySelector(`[data-testid="${id}"]`).click();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await press('timeline-add-note');
    note.set('Wants a quote');
    await press('timeline-reply');
    expect([note(), form(), answering(), confirm.mock.calls.length]).toEqual(['Wants a quote', 'note', null, 1]);
    // The note stands above the list, so reading that anew takes nothing away.
    await press('timeline-chip-communication');
    expect([note(), confirm.mock.calls.length]).toEqual(['Wants a quote', 1]);
    confirm.mockResolvedValue(true);
    await press('timeline-reply');
    expect([note(), form(), answering()]).toEqual(['', null, 'c1']);
    // The answer stands in it.
    const email = fixture.debugElement.query(By.directive(EmailFormComponent));
    vi.spyOn(TestBed.inject(UnsavedWork), 'any').mockImplementation(part => !part || part === email.nativeElement);
    confirm.mockResolvedValue(false);
    await press('timeline-chip-all');
    expect([answering(), confirm.mock.calls.length, timeline.mock.calls.length]).toEqual(['c1', 3, 2]);
    confirm.mockResolvedValue(true);
    await press('timeline-chip-all');
    expect([answering(), timeline.mock.calls.length]).toEqual([null, 3]);
  });

  it('leaves the answer out for a person who may not change the record', () => {
    TestBed.overrideProvider(RECORD_PAGE, { useValue: () => ({ viewOnly: () => true }) });
    timeline.mockReturnValue(of({ items: [{ ...at('c1', 'communication', '2026-09-01T10:00:00Z'), detail: { channel: 'email' } }] }));
    expect(mount().nativeElement.querySelector('[data-testid="timeline-reply"]')).toBeNull();
  });
});
