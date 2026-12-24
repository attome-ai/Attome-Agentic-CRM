import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { MassConfirmDialogComponent, MassEstimate } from './mass-confirm-dialog.component';

describe('MassConfirmDialogComponent (AA10-T8)', () => {
  const LARGE: MassEstimate = { exact_upto: 5001, exceeds: true, estimated_rows: 120000, estimated_seconds: 240, path: 'background' };
  const SMALL: MassEstimate = { exact_upto: 3, exceeds: false, estimated_rows: 3, estimated_seconds: 1, path: 'inline' };
  const FILTER = { kind: 'compare', field: 'id', op: 'in', value: ['a', 'b', 'c'] };

  function create(estimate: MassEstimate) {
    const post = vi.fn((url: string, _body: unknown) => of(
      url.endsWith('/estimate') ? estimate : { operation: { id: 'op-1', status: 'queued', estimated_rows: estimate.estimated_rows, rows_done: 0 } },
    ) as unknown);
    TestBed.configureTestingModule({ imports: [MassConfirmDialogComponent], providers: pageProviders({ post }) });
    const fixture = TestBed.createComponent(MassConfirmDialogComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordIds', ['a', 'b', 'c']);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, dialog: fixture.componentInstance, el, post, rows: () => el.querySelector('[data-estimate-rows]')?.textContent?.trim() };
  }

  it('says how many are meant, and that some are left out', () => {
    const { rows } = create(SMALL);
    expect(rows()).toBe('massConfirm.rowsExact 3 3 3');
    TestBed.resetTestingModule();
    expect(create({ ...SMALL, estimated_rows: 2 }).rows()).toBe('massConfirm.rowsSome 2 2 3');
    TestBed.resetTestingModule();
    expect(create(LARGE).rows()).toBe('massConfirm.rowsAbout 120000 120,000 3');
  });

  it('says that a large one runs on, and how long', () => {
    expect(create(SMALL).el.querySelector('[data-background-note]')).toBeNull();
    TestBed.resetTestingModule();
    expect(create(LARGE).el.querySelector('[data-background-note]')?.textContent).toContain('massConfirm.background 4 mins');
  });

  it('starts only with the number that was shown', () => {
    const { dialog, post } = create(LARGE);
    const started = vi.fn();
    dialog.started.subscribe(started);
    expect(post).toHaveBeenCalledWith('/api/v1/account/mass/estimate', { kind: 'delete', filter: FILTER, payload: {} });
    dialog.reason.set(' old data ');
    dialog.start();
    expect(post).toHaveBeenLastCalledWith('/api/v1/account/mass', {
      kind: 'delete', filter: FILTER, payload: {}, reason: 'old data', confirm_estimate_rows: 120000,
    });
    expect(started).toHaveBeenCalledOnce();
  });

  // negative: nothing starts before the size is known, or when there is nothing to change.
  it('does not start without a size', () => {
    const { dialog, post, fixture, el } = create({ ...SMALL, estimated_rows: 0 });
    dialog.start();
    expect(post).toHaveBeenCalledTimes(1);
    post.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden' })));
    fixture.componentRef.setInput('open', false);
    fixture.detectChanges();
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    expect(el.querySelector<HTMLButtonElement>('[data-confirm]')?.disabled).toBe(true);
  });
});
