import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { AcceptanceScript, AcceptanceScriptsComponent } from './acceptance-scripts.component';

const SCRIPTS: AcceptanceScript[] = [
  { id: 's1', name: 'Convert a lead', description: null, steps: ['Open a lead', 'Convert it'], last_passed: null, last_run_at: null },
];

describe('AcceptanceScriptsComponent (T7-T4)', () => {
  it('opens a script at its own address, marks each step and records the run', () => {
    const getAllPages = vi.fn((_: string) => of(SCRIPTS));
    const post = vi.fn((_: string, _body: unknown) =>
      of({ run_id: 'r1', passed: false, failures: ['step 2: Convert it: no button'] }));
    TestBed.configureTestingModule({ imports: [AcceptanceScriptsComponent], providers: pageProviders({ getAllPages, post }) });
    const fixture = TestBed.createComponent(AcceptanceScriptsComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(getAllPages).toHaveBeenCalledWith('/api/v1/acceptance-scripts');

    expect(el.querySelector('[data-testid="as-list"] tbody a')?.getAttribute('href')).toContain('id=s1');
    fixture.componentRef.setInput('id', 's1');
    fixture.detectChanges();
    const record = el.querySelector('[data-testid="as-record"]') as HTMLButtonElement;
    expect(record.disabled).toBe(true);

    const component = fixture.componentInstance;
    component.mark(0, true);
    component.mark(1, false);
    component.note(1, 'no button');
    fixture.detectChanges();
    expect(record.disabled).toBe(false);
    record.click();
    fixture.detectChanges();

    expect(post).toHaveBeenCalledWith('/api/v1/acceptance-scripts/s1/runs', {
      steps: [{ passed: true, note: null }, { passed: false, note: 'no button' }],
    });
    expect((el.querySelector('[data-testid="as-result"]') as HTMLElement).textContent).toContain('acceptanceScripts.recordedFailed');
    expect(el.textContent).toContain('step 2: Convert it: no button');

    // regression: the way back to the list led nowhere, because the script had no address of its own.
    fixture.componentRef.setInput('id', undefined);
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="as-list"]')).not.toBeNull();
  });
});
