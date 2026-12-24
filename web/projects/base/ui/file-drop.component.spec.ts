import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { FileDropComponent } from './file-drop.component';

const file = (name: string) => new File(['x'], name);

describe('base-file-drop', () => {
  function open(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(FileDropComponent);
    const files = vi.fn();
    fixture.componentInstance.files.subscribe(files);
    for (const [name, value] of Object.entries({ label: 'Drop the file here', ...inputs })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const zone = page.querySelector<HTMLElement>('.file-drop')!;
    const drag = (type: string, dropped: File[] = []): Event => {
      const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer: { files: dropped } });
      zone.dispatchEvent(event);
      fixture.detectChanges();
      return event;
    };
    return { page, zone, files, drag };
  }

  it('takes what is dropped on it, one file at a time unless it takes several', () => {
    const { zone, files, drag } = open();
    // Without this the browser would open the file itself.
    expect(drag('dragover').defaultPrevented).toBe(true);
    expect(zone.dataset['over']).toBe('true');
    expect(drag('drop', [file('a.csv'), file('b.csv')]).defaultPrevented).toBe(true);
    expect(zone.dataset['over']).toBeUndefined();
    expect(files.mock.calls[0][0].map((one: File) => one.name)).toEqual(['a.csv']);
    const several = open({ multiple: true });
    several.drag('drop', [file('a.csv'), file('b.csv')]);
    expect(several.files.mock.calls[0][0]).toHaveLength(2);
  });

  it('has a field of its own for the keyboard, named by its words', () => {
    const { page, zone } = open({ accept: '.csv', testId: 'import-file' });
    const field = page.querySelector<HTMLInputElement>('[data-testid="import-file"]')!;
    expect([field.type, field.accept, zone.getAttribute('for')]).toEqual(['file', '.csv', field.id]);
  });

  it('takes nothing while it is off', () => {
    const { zone, files, drag } = open({ disabled: true });
    drag('dragover');
    drag('drop', [file('a.csv')]);
    expect(zone.dataset['over']).toBeUndefined();
    expect(files).not.toHaveBeenCalled();
  });
});
