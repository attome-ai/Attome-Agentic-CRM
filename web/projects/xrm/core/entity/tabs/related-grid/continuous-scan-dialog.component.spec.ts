import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { ScanService } from '@attome/base/scan';
import type { SaveStep, StepsAnswer } from '@attome/xrm/core/entity/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { NEVER, Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContinuousScanDialogComponent, SCAN_BATCH } from './continuous-scan-dialog.component';

describe('ContinuousScanDialogComponent (B16-T10)', () => {
  const saveEach = vi.fn<(steps: readonly SaveStep[], key: string) => Observable<StepsAnswer>>();
  const startCamera = vi.fn();
  const stored = (steps: readonly SaveStep[]) => of<StepsAnswer>({ results: steps.map(({ ref }) => ({ ref, status: 201 })) });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-24T10:00:00Z'));
    saveEach.mockReset().mockImplementation(stored);
    startCamera.mockReset().mockReturnValue(NEVER);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [ContinuousScanDialogComponent],
      providers: [
        { provide: EntityService, useValue: { saveEach } },
        { provide: ScanService, useValue: { startCamera } },
        { provide: LangService, useValue: { translate: (key: string) => key, errorText: ({ message }: { message?: string }) => message || 'failed' } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  function render(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(ContinuousScanDialogComponent);
    for (const [name, value] of Object.entries({ entityName: 'order_line', valueField: 'sku', links: [{ field: 'order_ref', value: 'o1' }], ...inputs })) {
      fixture.componentRef.setInput(name, value);
    }
    const closed = vi.fn();
    const dialog = fixture.componentInstance;
    dialog.closed.subscribe(closed);
    fixture.detectChanges();
    const part = (testId: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const press = (testId: string) => { part(testId)?.click(); fixture.detectChanges(); };
    const scan = (...codes: string[]) => { for (const code of codes) dialog.onScan(code); fixture.detectChanges(); };
    return { fixture, dialog, closed, part, press, scan };
  }
  /** What was sent, one list of values per request. */
  const sent = (field = 'sku') => saveEach.mock.calls.map(([steps]) => steps.map(({ body }) => body?.[field]));

  it('takes a code once while the camera keeps seeing it, and asks when it comes again', () => {
    const { dialog, part, press, scan } = render();
    scan('A');
    vi.advanceTimersByTime(500);
    scan('A');
    expect([dialog.accepted(), part('scan-duplicate')]).toEqual([1, null]);
    vi.advanceTimersByTime(2000);
    scan('B', 'A');
    expect(part('scan-duplicate')?.textContent).toContain('relatedGrid.scan.duplicate');
    press('scan-add-again');
    expect(dialog.lines()).toEqual([{ value: 'A', count: 2 }, { value: 'B', count: 1 }]);
    expect(part('scan-duplicate')).toBeNull();
  });

  it('stores twenty lines at a time, and the rest before it closes', () => {
    const { dialog, closed, press, scan } = render();
    scan(...Array.from({ length: SCAN_BATCH + 3 }, (_, i) => `code-${i}`));
    expect(saveEach).toHaveBeenCalledTimes(1);
    expect(saveEach.mock.calls[0][0][0]).toEqual({ ref: 'l0', method: 'create', entity: 'order_line', body: { order_ref: 'o1', sku: 'code-0' } });
    expect([dialog.written(), dialog.pendingCount()]).toEqual([SCAN_BATCH, 3]);
    press('scan-close');
    expect(sent().map(part => part.length)).toEqual([SCAN_BATCH, 3]);
    expect(closed).toHaveBeenCalledWith(SCAN_BATCH + 3);
  });

  // regression: the dialog closed at once, called lines saved that were refused, and nobody heard of them.
  it('waits for the answer, and stays open to say what was refused', () => {
    const answer = new Subject<StepsAnswer>();
    saveEach.mockReturnValue(answer);
    const { fixture, dialog, closed, part, press, scan } = render();
    scan('A', 'B', 'C');
    press('scan-close');
    expect([closed.mock.calls.length, part('scan-close')?.hasAttribute('disabled')]).toEqual([0, true]);
    answer.next({ results: [
      { ref: 'l0', status: 201 }, { ref: 'l1', status: 422, error: { error: 'validation', message: 'Nothing is sold under this number.' } }, { ref: 'l2', status: 201 },
    ] });
    fixture.detectChanges();
    expect(part('scan-refused')?.querySelector('li')?.textContent).toBe('B: Nothing is sold under this number.');
    expect([closed.mock.calls.length, dialog.written(), dialog.lines().map(line => line.value)]).toEqual([0, 2, ['A', 'C']]);
    press('scan-close');
    expect(closed).toHaveBeenCalledWith(2);
    expect(saveEach).toHaveBeenCalledTimes(1);
  });

  // regression: after a failure the next twenty codes sent the lines again, and lines whose answer was lost were stored twice.
  it('sends the same lines under the same key after a failure, when somebody says so', () => {
    saveEach.mockReturnValueOnce(throwError(() => ({ status: 0, message: 'No connection' })));
    const { dialog, closed, part, press, scan } = render();
    scan(...Array.from({ length: SCAN_BATCH + 1 }, (_, i) => `code-${i}`));
    expect(part('scan-error')?.textContent).toContain('No connection');
    expect([saveEach.mock.calls.length, dialog.pendingCount(), part('scan-close')?.textContent?.trim()]).toEqual([1, SCAN_BATCH + 1, 'ui.tryAgain']);
    press('scan-close');
    expect(saveEach.mock.calls[1]).toEqual(saveEach.mock.calls[0]);
    expect(saveEach.mock.calls[2][1]).not.toBe(saveEach.mock.calls[0][1]);
    expect(sent()[2]).toEqual([`code-${SCAN_BATCH}`]);
    expect(closed).toHaveBeenCalledWith(SCAN_BATCH + 1);
  });

  it('closes without the others when somebody gives up after a failure', () => {
    saveEach.mockReturnValue(throwError(() => ({ status: 503, message: 'Not now' })));
    const { closed, part, press, scan } = render();
    expect(part('scan-leave')).toBeNull();
    scan('A');
    press('scan-close');
    expect(closed).not.toHaveBeenCalled();
    press('scan-leave');
    expect(closed).toHaveBeenCalledWith(0);
  });

  it('takes along what still stands in the box, and asks first when it is there already', () => {
    const { fixture, closed, part, press, scan } = render();
    const box = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    scan('A');
    vi.advanceTimersByTime(2000);
    box.value = 'A';
    press('scan-close');
    expect([part('scan-duplicate') !== null, closed.mock.calls.length]).toEqual([true, 0]);
    box.value = 'B';
    press('scan-close');
    expect(sent()).toEqual([['A', 'B']]);
    expect(closed).toHaveBeenCalledWith(2);
  });

  // regression: a number field was sent a text, and every line was refused.
  it('sends a number for a number field, and says what is none', () => {
    const { part, press, scan } = render({ valueField: 'barcode', numeric: true });
    scan('6281000000017', 'BOX-7');
    expect(part('scan-refused')?.textContent).toContain('fieldInput.scan.notANumber');
    press('scan-close');
    expect(sent('barcode')).toEqual([[6281000000017]]);
  });

  it('works without a camera, and says so', () => {
    startCamera.mockReturnValue(throwError(() => new Error('NotAllowedError')));
    const { fixture, closed, part, press, scan } = render();
    fixture.detectChanges();
    expect(part('scan-camera-off')?.textContent).toContain('relatedGrid.scan.cameraDenied');
    scan('A');
    expect(part('scan-close')?.textContent?.trim()).toBe('relatedGrid.scan.done');
    press('scan-close');
    expect(closed).toHaveBeenCalledWith(1);
  });
});
