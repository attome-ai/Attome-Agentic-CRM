import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { AdminService, LineageService } from '@attome/xrm/core/admin/data';
import type { EntityDetail, EntityMeta, ImpactReport, RelationshipDef } from '@attome/xrm/core/admin/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { DataModelDiagramComponent } from './data-model-diagram.component';
import { layoutDiagram } from './layout';

const entity = (id: string, logicalname: string, extendsId: string | null = null) =>
  ({ id, logicalname, name: logicalname, extends_entity_id: extendsId, is_active: true }) as unknown as EntityMeta;

const PARTY = entity('p', 'party');
const CONTACT = entity('c', 'contact', 'p');
const ACCOUNT = entity('a', 'account');
const LEAD = entity('l', 'lead', 'c');
const ALL = [ACCOUNT, CONTACT, LEAD, PARTY];

const DETAIL = {
  id: 'c', logicalname: 'contact', name: 'contact', extends_entity_id: 'p', storage_mode: 'standard',
  attributes: [
    { id: 'f1', logicalname: 'account_ref', name: 'Account', field_type: 'lookup', lookup_entity_name: 'account',
      is_active: true, sensitivity: 'internal', data_classification: 'general' },
    { id: 'f2', logicalname: 'email', name: 'Email', field_type: 'email', lookup_entity_name: null,
      is_active: true, sensitivity: 'personal', data_classification: 'personal' },
  ],
  referenced_by: [{ entity_id: 't', entity: 'ticket', entity_name: 'Ticket', attribute_id: 'f9', attribute: 'contact_ref', attribute_name: 'Reporter' }],
} as unknown as EntityDetail;

const RELATIONSHIPS = [
  { id: 'r1', name: 'contact_tag', entity_a: 'contact', entity_b: 'tag', is_active: true },
] as unknown as RelationshipDef[];

const IMPACT: ImpactReport = {
  affected: [{ from_kind: 'form', from_ref: 'f', from_label: 'Contact form', depth: 1, edge_kind: 'reads',
    confidence: 'exact', attribute_level: true, change: 1 }],
  breaking: [{ from_kind: 'workflow', from_ref: 'w', from_label: 'Welcome email', edge_kind: 'reads' }],
  hidden: 0,
};

function setup(rtl = false) {
  const admin = {
    listEntities: vi.fn().mockReturnValue(of(ALL)),
    listRelationships: vi.fn().mockReturnValue(of(RELATIONSHIPS)),
    getEntity: vi.fn().mockReturnValue(of(DETAIL)),
  };
  const lineage = { impact: vi.fn().mockReturnValue(of(IMPACT)) };
  TestBed.configureTestingModule({
    imports: [DataModelDiagramComponent],
    providers: [
      ...pageProviders({}),
      { provide: AdminService, useValue: admin },
      { provide: LineageService, useValue: lineage },
    ],
  });
  if (rtl) vi.spyOn(TestBed.inject(LangService), 'isRtl').mockReturnValue(true);
  const fixture = TestBed.createComponent(DataModelDiagramComponent);
  fixture.componentRef.setInput('type', 'contact');
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const press = (selector: string) => { (root.querySelector(selector) as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })); fixture.detectChanges(); };
  return { admin, lineage, fixture, root, press };
}

const nodeX = (root: HTMLElement, name: string) =>
  Number(root.querySelector(`[data-testid="dm-node"][data-name="${name}"]`)?.getAttribute('data-x'));

describe('DataModelDiagramComponent (A1-T14)', () => {
  it('puts what is looked up, what looks here, links and inheritance around the record type', () => {
    const d = layoutDiagram(CONTACT, DETAIL, ALL, RELATIONSHIPS, false);
    const role = (n: string) => d.nodes.find(x => x.logicalname === n)?.role;
    expect(role('contact')).toBe('center');
    expect(role('account')).toBe('lookup');
    expect(role('ticket')).toBe('child');
    expect(role('party')).toBe('base');
    expect(role('lead')).toBe('derived');
    expect(role('tag')).toBe('related');
    expect(d.edges.filter(e => e.kind === 'extends').length).toBe(2);
    expect(d.edges.find(e => e.kind === 'lookup' && e.to === 'account')?.label).toBe('Account');
  });

  // regression: a record type with many neighbours was cut at the top of the drawing.
  it('keeps every box inside the drawing, and folds a long side into "n more"', () => {
    const many = { ...DETAIL, referenced_by: Array.from({ length: 12 }, (_, i) => ({ entity_id: `${i}`, entity: `type_${i}`, entity_name: `Type ${i}`, attribute_id: `${i}`, attribute: 'contact_ref', attribute_name: 'Contact' })) } as unknown as EntityDetail;
    const short = layoutDiagram(CONTACT, many, ALL, [], false);
    expect(short.nodes.find(n => n.more)?.more).toBe(6);
    const whole = layoutDiagram(CONTACT, many, ALL, [], false, true);
    expect(whole.nodes.some(n => n.more)).toBe(false);
    expect(whole.nodes.filter(n => n.role === 'child').length).toBe(12);
    for (const d of [short, whole]) {
      expect(Math.min(...d.nodes.map(n => n.y))).toBeGreaterThanOrEqual(18);
      expect(Math.max(...d.nodes.map(n => n.y))).toBeLessThanOrEqual(d.height - 18);
    }
  });

  it('is mirrored in a language written from right to left', () => {
    const ltr = setup(false).root;
    expect(nodeX(ltr, 'account')).toBeGreaterThan(nodeX(ltr, 'contact'));
    expect(nodeX(ltr, 'tag')).toBeLessThan(nodeX(ltr, 'contact'));
    TestBed.resetTestingModule();
    const rtl = setup(true).root;
    expect(nodeX(rtl, 'account')).toBeLessThan(nodeX(rtl, 'contact'));
    expect(nodeX(rtl, 'tag')).toBeGreaterThan(nodeX(rtl, 'contact'));
  });

  it('lists the fields and the links, and shows another record type when it is chosen', () => {
    const { fixture, root, press, admin } = setup();
    expect(root.querySelector('[data-testid="dm-fields"]')?.textContent).toContain('dataModel.linkTo account');
    expect(root.querySelector('[data-testid="dm-fields"]')?.textContent).toContain('entitySettings.label.personal');
    press('[data-tab="links"]');
    const links = root.querySelector('[data-testid="dm-links"]')?.textContent ?? '';
    for (const how of ['base', 'derived', 'lookup', 'child', 'related']) expect(links).toContain(`dataModel.how.${how}`);
    press('[data-testid="dm-node"][data-name="account"]');
    expect(fixture.componentInstance.centerName()).toBe('account');
    expect(admin.getEntity).toHaveBeenLastCalledWith('a');
  });

  it('shows what uses a field before it is deleted', () => {
    const { lineage, root, press } = setup();
    press('[data-testid="dm-uses-delete"]');
    expect(lineage.impact).toHaveBeenCalledWith('contact', 'account_ref', 'delete');
    const uses = root.querySelector('dialog[data-testid="dm-uses"]') as HTMLElement;
    expect(uses.querySelector('[data-impact-breaking]')?.textContent).toContain('Welcome email');
    expect(uses.querySelector('[data-impact-affected]')?.textContent).toContain('Contact form');
  });
});
