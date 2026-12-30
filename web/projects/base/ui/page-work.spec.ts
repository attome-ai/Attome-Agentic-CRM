import { TestBed } from '@angular/core/testing';
import type { ApiError, LangService } from '@attome/base';
import { EMPTY, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OutcomeComponent, PageWork } from './page-work';

const lang = { errorText: ({ code, kind }: ApiError) => `words for ${code ?? kind}` } as unknown as LangService;
const refuse = (kind: string, code?: string) => throwError(() => ({ kind, code }) as ApiError);

describe('PageWork', () => {
  it('does one thing at a time, and has the page read again after each, a failed one included', async () => {
    const then = vi.fn();
    const work = new PageWork(lang, then);
    const saving = new Subject<string>();
    const first = work.run(saving, name => `${name} is saved.`);
    expect(work.busy()).toBe(true);
    expect(await work.run(of('another'), 'Never said.')).toBeNull();
    expect(then).not.toHaveBeenCalled();
    saving.next('The invoice');
    expect(await first).toEqual({ answer: 'The invoice' });
    expect([work.busy(), work.done(), work.failed()]).toEqual([false, 'The invoice is saved.', null]);
    expect(then).toHaveBeenCalledTimes(1);

    expect(await work.run(refuse('internal'), 'Saved.')).toBeNull();
    expect([work.busy(), work.done(), work.failed()]).toEqual([false, null, 'words for internal']);
    expect(then).toHaveBeenCalledTimes(2);
  });

  it('ends also when the server answers with nothing', async () => {
    const work = new PageWork(lang, () => undefined);
    expect(await work.run(EMPTY, 'Removed.')).toEqual({ answer: undefined });
    expect(work.done()).toBe('Removed.');
  });

  it('gives a plain "not now" the page’s own words, and leaves a refusal that has a reason alone', async () => {
    const said = async (kind: string, code?: string, taken?: string) => {
      const work = new PageWork(lang, () => undefined);
      await work.run(refuse(kind, code), undefined, taken);
      return work.failed();
    };
    expect(await said('conflict', undefined, 'This name is taken.')).toBe('This name is taken.');
    expect(await said('conflict', 'conflict', 'This name is taken.')).toBe('This name is taken.');
    expect(await said('conflict', 'has_open_orders', 'This name is taken.')).toBe('words for has_open_orders');
    expect(await said('version_conflict', undefined, 'This name is taken.')).toBe('words for version_conflict');
    expect(await said('conflict')).toBe('words for conflict');
  });

  it('shows how the last piece ended, a failure at once to whoever listens', async () => {
    const work = new PageWork(lang, () => undefined);
    const fixture = TestBed.createComponent(OutcomeComponent);
    fixture.componentRef.setInput('work', work);
    const shown = () => {
      fixture.detectChanges();
      return [...(fixture.nativeElement as HTMLElement).querySelectorAll('p')].map(p => `${p.getAttribute('role')}: ${p.textContent}`);
    };
    expect(shown()).toEqual([]);
    await work.run(of(1), 'Saved.');
    expect(shown()).toEqual(['status: Saved.']);
    await work.run(refuse('internal'));
    expect(shown()).toEqual(['alert: words for internal']);
    work.clear();
    expect(shown()).toEqual([]);
  });
});
