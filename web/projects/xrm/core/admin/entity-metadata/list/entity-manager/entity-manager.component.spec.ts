import { TestBed } from '@angular/core/testing';
import { AdminService } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { menuProviders, TEST_MENU } from '../../../../../testing/menu';
import { EntityManagerComponent } from './entity-manager.component';

const type = (id: string, logicalname: string, name: string) =>
  ({ id, logicalname, name, attribute_count: 12, owner_layer: 'product', is_active: true });
const TYPES = [type('1', 'opportunity', 'Opportunity'), type('2', 'service_ticket', 'Ticket'), type('3', 'audit_detail', 'Audit detail')];

function setUp(over: Record<string, unknown> = {}) {
  const admin = {
    getSidebar: () => of(TEST_MENU),
    listEntities: vi.fn(() => of(TYPES)),
    devToolsAvailable: () => throwError(() => new Error('404')),
    scaffoldComponent: vi.fn(() => of({ files: ['a/form.component.ts'], registry_updated: true })),
    ...over,
  };
  TestBed.configureTestingModule({
    imports: [EntityManagerComponent],
    providers: [...menuProviders(), { provide: AdminService, useValue: admin }],
  });
  const fixture = TestBed.createComponent(EntityManagerComponent);
  TestBed.tick();
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const names = () => [...root.querySelectorAll('[data-testid="record-types"] tbody .cell-link')].map(a => a.textContent?.trim());
  return { fixture, root, admin, names };
}

describe('EntityManagerComponent', () => {
  it('lists every record type by name with the area of the menu it stands in', () => {
    const { root, names } = setUp();
    expect(names()).toEqual(['Audit detail', 'Opportunity', 'Ticket']);
    expect(root.querySelector('tbody .cell-link')?.getAttribute('href')).toBe('/xrm/admin/entity?id=3');
    expect(root.querySelectorAll('tbody tr')[1].textContent).toContain('Sales');
  });

  it('finds a type by its name, its API name or its area', () => {
    const { fixture, root, names } = setUp();
    fixture.componentInstance.query.set('service tic');
    fixture.detectChanges();
    expect(names()).toEqual(['Ticket']);
    fixture.componentInstance.clear();
    const area = root.querySelector('[data-testid="type-area"]') as HTMLSelectElement;
    area.value = '-';
    area.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(names()).toEqual(['Audit detail']);
  });

  it('offers to make components only on a developer\'s own server', () => {
    const hidden = setUp();
    expect(hidden.root.textContent).not.toContain('recordTypes.makeForm');
    TestBed.resetTestingModule();
    const { fixture, root, admin } = setUp({ devToolsAvailable: () => of({ available: true, suggested_dir: 'C:\\web\\forms', angular_root: 'C:\\web' }) });
    expect(root.textContent).toContain('recordTypes.makeForm');
    fixture.componentInstance.openMake(TYPES[1] as never, 'form');
    fixture.detectChanges();
    expect(fixture.componentInstance.folder()).toBe('C:\\web\\forms\\service-ticket');
    root.querySelector('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    expect(admin.scaffoldComponent).toHaveBeenCalledWith('2', 'form', 'C:\\web\\forms\\service-ticket');
    expect(root.textContent).toContain('a/form.component.ts');
  });

  it('says so when the list cannot be fetched, and tries again', () => {
    const listEntities = vi.fn().mockReturnValueOnce(throwError(() => new Error('x'))).mockReturnValue(of(TYPES));
    const { fixture, root, names } = setUp({ listEntities });
    (root.querySelector('[data-testid="try-again"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(names().length).toBe(3);
  });
});
