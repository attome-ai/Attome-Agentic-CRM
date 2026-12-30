import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { UnsavedWork } from './unsaved-work';

@Component({ selector: 'base-test-editor', template: '' })
class EditorComponent {
  readonly typed = signal(false);
  constructor() { inject(UnsavedWork).watch(() => this.typed()); }
}

const closes = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return !event.defaultPrevented;
};

describe('UnsavedWork', () => {
  it('asks before the tab closes only while something is not saved', () => {
    const editor = TestBed.createComponent(EditorComponent);
    const other = TestBed.createComponent(EditorComponent);
    expect(closes()).toBe(true);

    editor.componentInstance.typed.set(true);
    expect(closes()).toBe(false);

    other.componentInstance.typed.set(true);
    editor.componentInstance.typed.set(false);
    expect(closes()).toBe(false);
  });

  it('tells where on the page it stands', () => {
    const [editor, other] = [TestBed.createComponent(EditorComponent), TestBed.createComponent(EditorComponent)];
    editor.componentInstance.typed.set(true);
    const unsaved = TestBed.inject(UnsavedWork);
    const inside = (part: typeof editor) => unsaved.any(part.nativeElement);
    expect([unsaved.any(), inside(editor), inside(other)]).toEqual([true, true, false]);
  });

  it('forgets a part of the page that is gone', () => {
    const editor = TestBed.createComponent(EditorComponent);
    editor.componentInstance.typed.set(true);
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);

    editor.destroy();
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
    expect(closes()).toBe(true);
  });
});
