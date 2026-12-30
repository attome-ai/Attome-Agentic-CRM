import { Component, ElementRef, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { DiscardQuestion } from './discard-question';

@Component({ selector: 'xrm-test-box', template: '' })
class BoxComponent {
  readonly typed = signal(false);
  readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  constructor() { inject(UnsavedWork).watch(() => this.typed()); }
}

function setUp(agrees = true) {
  const confirm = vi.fn().mockResolvedValue(agrees);
  TestBed.configureTestingModule({ providers: [...pageProviders({}), { provide: DialogService, useValue: { confirm } }] });
  const [box, other] = [TestBed.createComponent(BoxComponent).componentInstance, TestBed.createComponent(BoxComponent).componentInstance];
  return { confirm, box, other, question: TestBed.inject(DiscardQuestion), next: vi.fn() };
}

describe('DiscardQuestion', () => {
  it('asks nothing when nothing would be lost there', () => {
    const { confirm, box, other, question, next } = setUp();
    other.typed.set(true);
    question.before(box.host, next);
    question.before(undefined, next);
    expect([next.mock.calls.length, confirm.mock.calls.length]).toEqual([2, 0]);
  });

  it('goes on only when the writer agrees', async () => {
    const { confirm, box, question, next } = setUp(false);
    box.typed.set(true);
    question.before(box.host, next);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'xrmForm.discardAsk', confirmText: 'xrmForm.discard' })));
    expect(next).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    question.before(box.host, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
  });
});
