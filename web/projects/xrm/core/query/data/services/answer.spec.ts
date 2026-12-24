import { Injector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { Observable, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerTo } from './answer';

describe('answerTo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [{ provide: LangService, useValue: { errorText: () => 'words for the error' } }] });
  });
  afterEach(() => vi.useRealTimers());

  const start = <Q, T>(question: () => Q | null, ask: (question: Q) => Observable<T>) => {
    const answer = runInInjectionContext(TestBed.inject(Injector), () => answerTo(question, ask));
    TestBed.tick();
    return answer;
  };

  it('keeps the last answer until the next one is there, and drops one that comes late', () => {
    const question = signal('first');
    const sent = new Map<string, Subject<string>>();
    const answer = start(question, q => { const s = new Subject<string>(); sent.set(q, s); return s; });
    sent.get('first')!.next('one');
    expect(answer.value()).toBe('one');

    question.set('second');
    TestBed.tick();
    expect(answer.loading()).toBe(true);
    question.set('third');
    TestBed.tick();
    sent.get('second')!.next('two');
    expect(answer.value()).toBe('one');
    sent.get('third')!.next('three');
    expect(answer.value()).toBe('three');
    expect(answer.loading()).toBe(false);
  });

  it('says a wait only when it is long', () => {
    const sent = new Subject<string>();
    const answer = start(() => 'q', () => sent);
    vi.advanceTimersByTime(200);
    expect(answer.slow()).toBe(false);
    vi.advanceTimersByTime(200);
    expect(answer.slow()).toBe(true);
    sent.next('done');
    expect(answer.slow()).toBe(false);
  });

  it('says what went wrong in words', () => {
    const answer = start(() => 'q', () => throwError(() => new Error('500')));
    expect(answer.error()).toBe('words for the error');
    expect(answer.loading()).toBe(false);
  });

  it('has no answer without a question', () => {
    const question = signal<string | null>('q');
    const sent = new Subject<string>();
    const answer = start(question, () => sent);
    sent.next('one');
    question.set(null);
    TestBed.tick();
    expect(answer.value()).toBeNull();
    expect(answer.loading()).toBe(false);
  });
});
