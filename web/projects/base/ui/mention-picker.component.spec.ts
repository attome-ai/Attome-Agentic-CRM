import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MentionPickerComponent } from './mention-picker.component';
import { MentionCandidate, MentionSearch, WrittenMentions, activeMention, mentionParts, mentionToken } from './mentions';

const ANA: MentionCandidate = { kind: 'user', id: 'u1', label: 'Ana Smith', detail: 'ana@example.test' };
const OPS: MentionCandidate = { kind: 'team', id: 't1', label: 'Ops' };

describe('mentions in a text', () => {
  it('finds the @query being typed, and only that', () => {
    expect(activeMention('hi @an', 6)).toEqual({ start: 3, query: 'an' });
    expect(activeMention('@', 1)).toEqual({ start: 0, query: '' });
    expect(activeMention('mail a@b', 8)).toBeNull();
    expect(activeMention('hi @an now', 10)).toBeNull();
    expect(activeMention('@[user:u1] ', 11)).toBeNull();
  });

  it('are saved as ids and read back; anything malformed stays text', () => {
    expect(mentionToken(ANA)).toBe('@[user:u1]');
    expect(mentionToken({ kind: 'record', id: 'r1', entity: 'account' })).toBe('@[record:account/r1]');
    expect(mentionParts('Ask @[user:u1] about @[record:account/r1] now')).toEqual([
      'Ask ', { kind: 'user', id: 'u1' }, ' about ', { kind: 'record', entity: 'account', id: 'r1' }, ' now',
    ]);
    expect(mentionParts('@[record:r9] @[user:] @[role:x]')).toEqual(['@[record:r9] @[user:] @[role:x]']);
  });

  // regression: a text showed "@[user:0192…]" to whoever wrote it
  it('show names while they are written, and become ids when saved', () => {
    const written = new WrittenMentions();
    const text = `Ask ${written.write(ANA)} and ${written.write(OPS)}.`;
    expect(text).toBe('Ask @Ana Smith and @Ops.');
    expect(written.toIds(text)).toBe('Ask @[user:u1] and @[team:t1].');
    // A name typed over is no mention any more.
    expect(written.toIds('Ask @Ana Smit and @Opsen')).toBe('Ask @Ana Smit and @Opsen');
  });

  it('tell two people of the same name apart', () => {
    const written = new WrittenMentions();
    written.write(ANA);
    const other = written.write({ ...ANA, id: 'u2', detail: 'ana2@example.test' });
    expect(other).toBe('@Ana Smith (ana2@example.test)');
    expect(written.toIds(`${other}, @Ana Smith`)).toBe('@[user:u2], @[user:u1]');
  });

  it('open a saved text by its names; without a name the token stays', () => {
    const written = new WrittenMentions();
    const shown = written.toNames('Hi @[user:u1], see @[team:t9]', m => (m.id === 'u1' ? 'Ana Smith' : null));
    expect(shown).toBe('Hi @Ana Smith, see @[team:t9]');
    expect(written.toIds(shown)).toBe('Hi @[user:u1], see @[team:t9]');
  });
});

@Component({
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MentionPickerComponent],
  template: `
    <textarea #box></textarea>
    <base-mention-picker [target]="box" [search]="search" [written]="written" (mentioned)="chosen.push($event)" />
  `,
})
class HostComponent {
  readonly written = new WrittenMentions();
  readonly search: MentionSearch = vi.fn(() => of([ANA, OPS]));
  readonly chosen: MentionCandidate[] = [];
}

describe('MentionPickerComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [{ provide: LangService, useValue: { translate: (key: string) => key } }],
    });
  });

  afterEach(() => vi.useRealTimers());

  function render() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const box = el.querySelector('textarea')!;
    const type = (value: string) => {
      box.value = value;
      box.setSelectionRange(value.length, value.length);
      box.dispatchEvent(new Event('input'));
      vi.advanceTimersByTime(200);
      fixture.detectChanges();
    };
    const key = (k: string) => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: k, cancelable: true }));
      fixture.detectChanges();
    };
    return { fixture, el, box, type, key };
  }

  it('lists matches for the typed query and writes the chosen name with Enter', () => {
    const { fixture, el, box, type, key } = render();
    type('Ask @an');
    const host = fixture.componentInstance;
    expect(host.search).toHaveBeenCalledWith('an');
    expect(el.querySelectorAll('[data-testid="mention-option"]').length).toBe(2);
    expect(box.getAttribute('aria-expanded')).toBe('true');
    key('Enter');
    expect(box.value).toBe('Ask @Ana Smith ');
    expect(host.written.toIds(box.value)).toBe('Ask @[user:u1] ');
    expect(host.chosen).toEqual([ANA]);
    expect(el.querySelector('[data-testid="mention-list"]')).toBeNull();
  });

  it('moves with the arrow keys and closes on Escape', () => {
    const { el, box, type, key } = render();
    type('@o');
    key('ArrowDown');
    const options = el.querySelectorAll('[data-testid="mention-option"]');
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(box.getAttribute('aria-activedescendant')).toContain('-1');
    key('Escape');
    expect(el.querySelector('[data-testid="mention-list"]')).toBeNull();
    expect(box.value).toBe('@o');
  });

  it('says when nothing matches', () => {
    const { fixture, el, type } = render();
    vi.mocked(fixture.componentInstance.search).mockImplementation(() => of([]));
    type('@zz');
    expect(el.querySelector('[data-testid="mention-none"]')?.textContent).toContain('mentionPicker.none');
  });
});
