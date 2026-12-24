import { TestBed } from '@angular/core/testing';
import { EntityRouteRegistry } from '@attome/xrm/core/entity';
import { describe, expect, it } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { registerServiceEntityForms } from '../../provide-service-entity-forms';
import { SlaBadgeCellComponent } from './sla-badge-cell.component';

describe('SlaBadgeCellComponent', () => {
  function render(row: Record<string, unknown> | null) {
    TestBed.configureTestingModule({ imports: [SlaBadgeCellComponent], providers: pageProviders({}) });
    const fixture = TestBed.createComponent(SlaBadgeCellComponent);
    fixture.componentRef.setInput('row', row);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('[data-testid="sla-badge"]');
  }

  it('reads the mark from the row', () => {
    const later = new Date(Date.now() + 3 * 3_600_000).toISOString();
    expect(render({ sla_policy_id: 'p1', resolution_due_at: later, status: 'open', sla_breached: false, sla_warned: false })
      ?.getAttribute('data-kind')).toBe('due');
  });

  it('shows nothing for a ticket without a time target', () => {
    expect(render({ status: 'open' })).toBeNull();
  });

  it('is the ticket list\'s cell of the due time', () => {
    const registry = new EntityRouteRegistry();
    registerServiceEntityForms(registry);
    expect(registry.get('service_ticket')?.cellRenderers?.['resolution_due_at']).toBe(SlaBadgeCellComponent);
  });
});
