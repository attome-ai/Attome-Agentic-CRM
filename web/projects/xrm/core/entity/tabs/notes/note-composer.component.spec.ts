import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { NoteComposerComponent, NoteDraft } from './note-composer.component';

const pdf = () => new File(['hello'], 'contract.pdf', { type: 'application/pdf' });

describe('NoteComposerComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [NoteComposerComponent],
      providers: [...pageProviders({}), { provide: EntityService, useValue: {} }],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  function render(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(NoteComposerComponent);
    for (const [name, value] of Object.entries({ label: 'Write a note', action: 'Save note', ...inputs })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const saved: NoteDraft[] = [];
    fixture.componentInstance.saved.subscribe(draft => saved.push(draft));
    const cancelled = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);
    const box = el.querySelector('textarea')!;
    const type = (text: string) => {
      box.value = text;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    const key = (init: KeyboardEventInit) => {
      box.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
      fixture.detectChanges();
    };
    const q = <T extends HTMLElement = HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
    return { fixture, box: fixture.componentInstance, el, field: box, saved, cancelled, type, key, q };
  }

  it('is one line until somebody writes in it', () => {
    const { fixture, field, q } = render();
    expect(q('note-save')).toBeNull();
    field.dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    expect(q<HTMLButtonElement>('note-save')!.disabled).toBe(true);
  });

  it('saves what was written with Ctrl and Enter, and keeps it until told to clear', () => {
    const { fixture, box, field, saved, type, key } = render();
    type('  Spoke with the site manager  ');
    key({ key: 'Enter', ctrlKey: true });
    expect(saved).toEqual([{ text: 'Spoke with the site manager', files: [], kept: [] }]);
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    box.clear();
    fixture.detectChanges();
    expect(field.value).toBe('');
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('closes on Escape only while nothing was changed', () => {
    const { cancelled, type, key } = render({ cancels: true, text: 'Old text' });
    type('New text');
    key({ key: 'Escape' });
    expect(cancelled).not.toHaveBeenCalled();
    type('Old text');
    key({ key: 'Escape' });
    expect(cancelled).toHaveBeenCalled();
  });

  // regression: a note being changed showed "@[user:…]" where a name stands
  it('opens a saved text by its names and saves their ids', () => {
    const { field, saved, key, type } = render({ cancels: true, text: 'Ask @[user:u1]' });
    expect(field.value).toBe('Ask @name of u1');
    type('Please ask @name of u1');
    key({ key: 'Enter', metaKey: true });
    expect(saved[0].text).toBe('Please ask @[user:u1]');
  });

  it('keeps what was typed when the saved text changes under it', () => {
    const { fixture, field, type } = render({ cancels: true, text: 'One' });
    type('One and mine');
    fixture.componentRef.setInput('text', 'Theirs');
    fixture.detectChanges();
    expect(field.value).toBe('One and mine');
  });

  it('puts a mark around the selection', () => {
    const { fixture, el, field, type } = render();
    type('make this bold');
    field.dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    field.setSelectionRange(5, 9);
    el.querySelector<HTMLButtonElement>('[role="toolbar"] button')!.click();
    fixture.detectChanges();
    expect(field.value).toBe('make **this** bold');
  });

  it('takes files, lets one go again, and refuses what the server would', () => {
    const { fixture, box, saved, q } = render({ cancels: true, attached: [{ name: 'a.pdf', key: 'k1' }, { name: 'b.pdf', key: 'k2' }] });
    box.add([pdf(), new File(['MZ'], 'setup.exe', { type: 'application/x-msdownload' })]);
    fixture.detectChanges();
    expect(q('note-problem')?.textContent).toContain('setup.exe');
    q('note-file')!.querySelector('button')!.click();
    fixture.detectChanges();
    q('note-save')!.click();
    expect(saved[0].files.map(file => file.name)).toEqual(['contract.pdf']);
    expect(saved[0].kept.map(file => file.name)).toEqual(['b.pdf']);
  });

  it('attaches a voice note', async () => {
    class FakeRecorder extends EventTarget {
      static isTypeSupported = () => true;
      start = vi.fn();
      stop(): void {
        this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob(['voice'], { type: 'audio/webm' }) }));
        this.dispatchEvent(new Event('stop'));
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    const getUserMedia = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue({ getTracks: () => [] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const { fixture, box, q } = render({ cancels: true });
    // regression: a refused microphone said nothing
    await box.record();
    fixture.detectChanges();
    expect(q('note-problem')?.textContent).toContain('notes.microphone');
    await box.record();
    expect(box.recording()).toBe(true);
    await box.record();
    expect(box.recording()).toBe(false);
    expect(box.files()[0].type).toBe('audio/webm');
    expect(box.trouble()).toBeNull();
  });
});
