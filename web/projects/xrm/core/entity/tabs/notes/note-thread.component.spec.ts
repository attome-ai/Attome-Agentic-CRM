import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { NoteThreadComponent, ThreadItem, parseReactions, toggleReaction } from './note-thread.component';

describe('reactions', () => {
  it('are read from what is stored; anything else is ignored', () => {
    expect(parseReactions('{"👍":["u1","u2"],"x":"bad"}')).toEqual({ '👍': ['u1', 'u2'] });
    expect(parseReactions('not json')).toEqual({});
    expect(parseReactions(null)).toEqual({});
  });

  it('are given and taken back per person', () => {
    const once = toggleReaction({}, '👍', 'u1');
    expect(once).toEqual({ '👍': ['u1'] });
    expect(toggleReaction(once, '👍', 'u2')).toEqual({ '👍': ['u1', 'u2'] });
    expect(toggleReaction(once, '👍', 'u1')).toEqual({});
  });
});

describe('NoteThreadComponent', () => {
  const entities = { update: vi.fn(), get: vi.fn(), fieldHistory: vi.fn() };
  const note: ThreadItem = { entity: 'note', id: 'n1', reactions: '{"👍":["u2"]}', rowVersion: 4, resolved: false };

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      imports: [NoteThreadComponent],
      providers: [...pageProviders({}, 'u1'), { provide: EntityService, useValue: entities }],
    });
  });

  function render(item: ThreadItem = note) {
    const fixture = TestBed.createComponent(NoteThreadComponent);
    fixture.componentRef.setInput('item', item);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    return { fixture, thread: fixture.componentInstance, given: () => el.querySelector<HTMLButtonElement>('[data-testid="note-reaction"]')!, el };
  }

  it('adds the person\'s reaction at the item\'s row version', () => {
    entities.update.mockReturnValue(of({ id: 'n1', row_version: 5, data: { reactions: '{"👍":["u2","u1"]}' } }));
    const { fixture, thread, given } = render();
    const changed = vi.fn();
    thread.changed.subscribe(changed);
    expect(given().textContent).toContain('1');
    given().click();
    fixture.detectChanges();
    expect(entities.update).toHaveBeenCalledWith('note', 'n1', { reactions: '{"👍":["u2","u1"]}' }, 4);
    expect(given().textContent).toContain('2');
    expect(given().getAttribute('aria-pressed')).toBe('true');
    expect(changed).toHaveBeenCalled();
  });

  it('reads the note again and tries once more when somebody else changed it', () => {
    entities.update
      .mockReturnValueOnce(throwError(() => ({ kind: 'version_conflict', status: 409, message: '' })))
      .mockReturnValueOnce(of({ id: 'n1', row_version: 7, data: { reactions: '{"👍":["u2","u3","u1"]}' } }));
    entities.get.mockReturnValue(of({ id: 'n1', row_version: 6, data: { reactions: '{"👍":["u2","u3"]}' } }));
    const { thread, given } = render();
    given().click();
    expect(entities.update).toHaveBeenLastCalledWith('note', 'n1', { reactions: '{"👍":["u2","u3","u1"]}' }, 6);
    expect(thread.reactions()).toEqual({ '👍': ['u2', 'u3', 'u1'] });
  });

  it('resolves the note and opens it again', () => {
    entities.update.mockReturnValueOnce(of({ id: 'n1', row_version: 5, data: { is_resolved: true } }));
    const { thread } = render();
    thread.toggleResolved();
    expect(entities.update).toHaveBeenCalledWith('note', 'n1', expect.objectContaining({ is_resolved: true, resolved_by: 'u1' }), 4);
    expect(thread.resolved()).toBe(true);
    entities.update.mockReturnValueOnce(of({ id: 'n1', row_version: 6, data: { is_resolved: false } }));
    thread.toggleResolved();
    expect(entities.update).toHaveBeenLastCalledWith('note', 'n1', { is_resolved: false, resolved_at: null, resolved_by: null }, 5);
    expect(thread.resolved()).toBe(false);
  });

  it('shows earlier texts with who changed them', () => {
    entities.fieldHistory.mockReturnValue(of({ items: [{
      audit_id: 'a1', changed_on: '2026-10-20T10:00:00Z', user_display_name: 'Ana Smith',
      fields: [{ field_name: 'note_text', masked: false, old_value: 'first draft' }],
    }] }));
    const { fixture, thread, el } = render({ entity: 'note_reply', id: 'r1', rowVersion: 1 });
    thread.toggleHistory();
    fixture.detectChanges();
    expect(entities.fieldHistory).toHaveBeenCalledWith('note_reply', 'r1', 'note_text');
    const earlier = el.querySelector('[data-testid="note-history"]')?.textContent;
    expect(earlier).toContain('first draft');
    expect(earlier).toContain('Ana Smith');
  });

  it('says why a change did not work', () => {
    entities.update.mockReturnValue(throwError(() => ({ kind: 'forbidden', status: 403, message: '' })));
    const { fixture, el, given } = render();
    given().click();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });
});
