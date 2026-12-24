import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AdminService } from '@attome/xrm/core/admin/data';
import { ModelService } from '@attome/xrm/model';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { FormListComponent } from './form-list.component';

const row = (id: string, name: string, more: object = {}) => ({ id, name, entity: 'account', owner_layer: 'product', version_no: 1, state: 'published', published: true, content_hash: 'h', app: '', changed_at: '2026-12-01T10:00:00Z', ...more });

describe('FormListComponent (A12-T3)', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [FormListComponent], providers: [
    ...pageProviders({}),
    { provide: ModelService, useValue: { all: () => of([row('f1', 'account'), row('f2', 'Short account', { state: 'draft' })]) } },
    { provide: AdminService, useValue: { listEntities: () => of([{ id: 'e1', logicalname: 'account', name: 'Account' }, { id: 'e2', logicalname: 'visit', name: 'Visit' }]) } },
  ] }));

  function render() {
    const fixture = TestBed.createComponent(FormListComponent);
    const draw = () => { fixture.detectChanges(); TestBed.tick(); fixture.detectChanges(); };
    draw();
    const root: HTMLElement = fixture.nativeElement;
    const press = (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); draw(); };
    const went = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    return { root, draw, press, went };
  }
  const start = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('[data-testid="new-form-start"]')!;

  it('calls a type\'s own form after the type, and others by their name', () => {
    const { root } = render();
    expect([...root.querySelectorAll('tbody a[href$="/design"].cell-link, tbody td:first-child a')].map(one => one.textContent?.trim())).toEqual(['formDesigner.formOf account', 'Short account']);
    expect(root.textContent).toContain('formDesigner.list.waits');
  });

  it('starts the first form of a record type without asking more', () => {
    const { root, press, went } = render();
    press('[data-testid="new-form"]');
    expect(start(root).disabled).toBe(true);
    press('[data-testid="new-form-type"]');
    press('[role="option"][data-value="e2"]');
    expect(root.querySelector('[data-testid="new-form-name"]')).toBeNull();
    start(root).click();
    expect(went).toHaveBeenCalledWith(['/xrm/admin/forms/new/design'], { queryParams: { entity: 'e2' } });
  });

  // regression: a second form of a type took the name of the first, and could not be saved.
  it('asks for a name where the type has a form already', () => {
    const { root, press, went, draw } = render();
    press('[data-testid="new-form"]');
    press('[data-testid="new-form-type"]');
    press('[role="option"][data-value="e1"]');
    const name = root.querySelector<HTMLInputElement>('[data-testid="new-form-name"]')!;
    const write = (value: string) => { name.value = value; name.dispatchEvent(new Event('input')); draw(); };
    expect(start(root).disabled).toBe(true);
    write('Short account');
    expect(root.textContent).toContain('canvas.nameTaken');
    expect(start(root).disabled).toBe(true);
    write(' Quick account ');
    start(root).click();
    expect(went).toHaveBeenCalledWith(['/xrm/admin/forms/new/design'], { queryParams: { entity: 'e1', called: 'Quick account' } });
  });
});
