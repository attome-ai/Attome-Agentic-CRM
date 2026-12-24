import { TestBed } from '@angular/core/testing';
import { Component, input } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ATTOME_CONFIG, SdkService } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService, XrmBaseFormComponent, RecordTabPanelsComponent } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import type { EntitySchema } from '@attome/xrm';
import { pageProviders } from '../../../testing/page-providers';
import { CERTIFY_PRIVILEGE, DashboardMetricDefinitionFormComponent } from './dashboard-metric-definition-form.component';

@Component({ selector: 'xrm-record-tab-panels', standalone: true, template: '' })
class RecordTabPanelsStubComponent {
  readonly entityName = input.required<string>();
  readonly recordId   = input<string | null>(null);
  readonly tabs       = input.required<XrmFormTabDef[]>();
  readonly activeTab  = input.required<string>();
  readonly idPrefix   = input('entity');
}

const SCHEMA = {
  id: 'e1', name: 'Metric', logical_name: 'dashboard_metric_definition',
  fields: [
    { id: 'f1', entity_id: 'e1', name: 'name', display_name: 'Name', field_type: 'text', options: null, sort_order: 0, is_required: false },
    { id: 'f2', entity_id: 'e1', name: 'aggregate', display_name: 'Aggregate', field_type: 'text', options: null, sort_order: 1, is_required: false },
    { id: 'f3', entity_id: 'e1', name: 'review_due', display_name: 'Review due', field_type: 'text', options: null, sort_order: 2, is_required: false },
  ],
} as unknown as EntitySchema;

/** The form with its real services (other parts of the form use them); only the right to certify is chosen. */
function setUp(privileged: boolean): void {
  TestBed.configureTestingModule({
    imports: [DashboardMetricDefinitionFormComponent],
    providers: [
      ...pageProviders({}),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
      {
        provide: EntityService,
        useValue: {
          getSchema: () => of(SCHEMA),
          get: () => of({ id: 'm1', row_version: 1, data: { name: 'Win rate', certified: false } }),
        },
      },
    ],
  });
  TestBed.overrideComponent(XrmBaseFormComponent, {
    remove: { imports: [RecordTabPanelsComponent] },
    add: { imports: [RecordTabPanelsStubComponent] },
  });
  vi.spyOn(TestBed.inject(AccessService), 'hasPrivilege')
    .mockImplementation((key: string) => privileged && key === CERTIFY_PRIVILEGE);
}

function create() {
  const fixture = TestBed.createComponent(DashboardMetricDefinitionFormComponent);
  fixture.componentRef.setInput('name', 'dashboard_metric_definition');
  fixture.componentRef.setInput('id', 'm1');
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

describe('The form of a metric', () => {
  it('shows its sections', () => {
    setUp(false);
    const { el } = create();
    const titles = Array.from(el.querySelectorAll('.xf-section-title')).map(h => h.textContent?.trim());
    expect(titles).toEqual(['metricForm.sections.details', 'metricForm.sections.builder', 'metricForm.sections.governance', 'metricForm.sections.certification']);
    expect(el.querySelector('[data-testid="certification"]')?.textContent).toContain('metricForm.notCertified');
  });

  it('hides certification from a caller without the certify privilege', () => {
    setUp(false);
    const { el } = create();
    expect(el.querySelector('[data-testid="certify-button"]')).toBeNull();
  });

  it('offers certification to a holder of the certify privilege', () => {
    setUp(true);
    const post = vi.spyOn(TestBed.inject(SdkService), 'post').mockReturnValue(
      of({ metric_id: 'm1', certified: true, certified_at: '2026-10-29T00:00:00Z' }) as never,
    );
    const { el } = create();
    const button = el.querySelector<HTMLButtonElement>('[data-testid="certify-button"]');
    expect(button).not.toBeNull();
    button?.click();
    expect(post).toHaveBeenCalledWith('/api/v1/metrics/m1/certify', { body: { certified: true } });
  });
});
