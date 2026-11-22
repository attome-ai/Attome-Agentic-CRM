import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ImpactReport, ModelService, QualityReport } from '../model.service';
import { ModelTestsPreviewComponent } from './model-tests-preview.component';

const QUALITY: QualityReport = {
  tests: [
    { id: 't1', name: 'Discount needs approval', blocking: true, passed: false, failures: ['deal d.status is open'] },
    { id: 't2', name: 'Lead gets an owner', blocking: false, passed: true, failures: [] },
  ],
  warnings: [],
  performance: ['/root (too_many_data_components): The page holds 14 components that load data.'],
  quality_gate: 'block',
};

const IMPACT: ImpactReport = {
  kind: 'page', id: 'p1', version_no: 3, has_draft: true,
  changes: [{ op: 'replace', path: '/name', value: 'Home' }, { op: 'add', path: '/blocks/0', value: {} }],
  issues: [{ path: '/blocks/0', code: 'unknown_entity', message: 'deal_x is not an entity' }],
  dependents: [{ kind: 'navigation', id: 'n1' }],
  dependents_total: 1,
  affected_entities: ['deal'],
  affected_flows: [],
  blocked: ['the eval suite has not passed'],
  warnings: [],
  security_change: true,
};

function mount(impact: ImpactReport) {
  const previewQuality = vi.fn(() => of(QUALITY));
  const impactFn = vi.fn(() => of(impact));
  TestBed.configureTestingModule({
    imports: [ModelTestsPreviewComponent],
    providers: [
      { provide: ModelService, useValue: { previewQuality, impact: impactFn } },
      { provide: LangService, useValue: { translate: (k: string) => k, intlLocale: () => 'en-US' } },
    ],
  });
  const fixture = TestBed.createComponent(ModelTestsPreviewComponent);
  fixture.componentRef.setInput('kind', 'page');
  fixture.componentRef.setInput('objectId', 'p1');
  fixture.componentRef.setInput('doc', { name: 'Home' });
  fixture.detectChanges();
  (fixture.nativeElement.querySelector('[data-testid="mtp-run"]') as HTMLButtonElement).click();
  fixture.detectChanges();
  return { fixture, previewQuality, impactFn };
}

describe('ModelTestsPreviewComponent (T7-T2, T1-T4)', () => {
  it('runs the affected tests and lists their results', () => {
    const { fixture, previewQuality } = mount(IMPACT);
    expect(previewQuality).toHaveBeenCalledWith('page', 'p1', { name: 'Home' });
    const items = fixture.nativeElement.querySelectorAll('[data-testid="mtp-results"] li');
    expect(items.length).toBe(2);
    expect(items[0].textContent).toContain('modelTests.failed');
    expect(items[0].textContent).toContain('deal d.status is open');
    expect(items[1].textContent).toContain('modelTests.passed');
    // T1-T4: the performance finding, and that it blocks here.
    expect((fixture.nativeElement.querySelector('[data-testid="mtp-perf"]') as HTMLElement).textContent).toContain('too_many_data_components');
    expect((fixture.nativeElement.querySelector('[data-testid="mtp-gate"]') as HTMLElement).textContent).toContain('modelTests.gateBlock');
    expect(fixture.nativeElement.querySelector('[data-testid="mtp-a11y"]')).toBeNull();
    expect(fixture.componentInstance.busy()).toBe(false);
  });
});

describe('ModelTestsPreviewComponent (AD8-T1)', () => {
  it('shows the publish impact report in the same run', () => {
    const { fixture, impactFn } = mount(IMPACT);
    expect(impactFn).toHaveBeenCalledWith('page', 'p1');
    const impact = fixture.nativeElement.querySelector('[data-testid="mtp-impact"]') as HTMLElement;
    expect(impact.textContent).toContain('modelTests.impactChanges');
    expect(impact.textContent).toContain('modelTests.impactDependents');
    expect(impact.textContent).toContain('deal');
    expect((fixture.nativeElement.querySelector('[data-testid="mtp-issues"]') as HTMLElement).textContent)
      .toContain('deal_x is not an entity');
    expect((fixture.nativeElement.querySelector('[data-testid="mtp-blocked"]') as HTMLElement).textContent)
      .toContain('the eval suite has not passed');
    expect(fixture.nativeElement.querySelector('[data-testid="mtp-security"]')).not.toBeNull();
  });

  it('says there is nothing to publish without a draft', () => {
    const { fixture } = mount({ ...IMPACT, has_draft: false });
    const impact = fixture.nativeElement.querySelector('[data-testid="mtp-impact"]') as HTMLElement;
    expect(impact.textContent).toContain('modelTests.impactNoDraft');
    expect(fixture.nativeElement.querySelector('[data-testid="mtp-issues"]')).toBeNull();
  });
});
