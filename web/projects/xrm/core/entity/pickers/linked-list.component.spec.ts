import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { LinkedListComponent, LinkedRecord } from './linked-list.component';
import { RecordSearch } from './record-search';

@Component({
  imports: [LinkedListComponent],
  template: `
    <xrm-linked-list entity="role" [links]="links()" addLabel="Add roles" emptyText="No roles" [editable]="editable()" [problem]="problem()"
                     [(adding)]="adding" (add)="added($event)" (remove)="removed($event)" />
  `,
})
class HostComponent {
  readonly links = signal<LinkedRecord[] | null>([{ id: 'r1', name: 'Sales' }, { id: 'r2', name: 'Support' }]);
  readonly editable = signal(true);
  readonly problem = signal('');
  readonly adding = signal(false);
  readonly added = vi.fn();
  readonly removed = vi.fn();
}

describe('LinkedListComponent', () => {
  const find = vi.fn((..._: unknown[]) => of([{ value: 'r1', label: 'Sales' }, { value: 'r3', label: 'Finance', note: 'Reads invoices' }]));

  beforeEach(() => {
    find.mockClear();
    TestBed.configureTestingModule({ imports: [HostComponent], providers: [...pageProviders({}), { provide: RecordSearch, useValue: { find } }] });
  });

  function render() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const names = () => [...root.querySelectorAll('[data-linked]')].map(row => row.getAttribute('data-linked'));
    return { fixture, root, host: fixture.componentInstance, names };
  }

  it('names what is linked and takes one out', () => {
    const { root, host } = render();
    expect(root.querySelector('[data-linked="r1"]')?.textContent).toContain('Sales');
    (root.querySelector('[data-linked="r2"] button') as HTMLButtonElement).click();
    expect(host.removed).toHaveBeenCalledWith({ id: 'r2', name: 'Support' });
  });

  it('offers only what is not there yet and adds the ticked ones', () => {
    const { root, host, fixture } = render();
    (root.querySelector('[data-testid="linked-add"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const boxes = [...root.querySelectorAll<HTMLInputElement>('[data-testid="choose-list"] input')];
    expect(boxes.map(box => box.value)).toEqual(['r3']);
    const add = root.querySelector('[data-testid="choose-add"]') as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    boxes[0].click();
    fixture.detectChanges();
    add.click();
    expect(host.added).toHaveBeenCalledWith(['r3']);
  });

  it('is only a list for whoever may not change it, and says when it is empty', () => {
    const { root, host, fixture } = render();
    host.editable.set(false);
    host.links.set([]);
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="linked-add"]')).toBeNull();
    expect(root.textContent).toContain('No roles');
  });

  it('shows a long list in part and finds in all of it', () => {
    const { root, host, fixture, names } = render();
    host.links.set(Array.from({ length: 45 }, (_, i) => ({ id: `r${i}`, name: `Role ${i}` })));
    fixture.detectChanges();
    expect(names()).toHaveLength(20);
    const search = root.querySelector('input.search') as HTMLInputElement;
    search.value = 'role 44';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(names()).toEqual(['r44']);
  });

  it('says why a change was refused', () => {
    const { root, host, fixture } = render();
    host.problem.set('Not allowed');
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Not allowed');
  });
});
