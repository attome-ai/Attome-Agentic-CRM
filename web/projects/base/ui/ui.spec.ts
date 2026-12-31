import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { ATTOME_CONFIG, provideAttomeI18n } from '@attome/base';
import {
  CellDirective, ComboComponent, DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective, statusTone,
} from './public-api';

interface Invoice { id: string; number: string; customer: string; total: number | null; due: string; state: string }

const INVOICES: Invoice[] = [
  { id: 'a', number: 'INV-10', customer: 'Najd Cooling', total: 900, due: '2027-04-01', state: 'paid' },
  { id: 'b', number: 'INV-9', customer: 'Café Riyadh', total: 1200, due: '2027-01-20', state: 'overdue' },
  { id: 'c', number: 'INV-11', customer: 'Al Faisaliah', total: null, due: '2027-02-11', state: 'sent' },
];

@Component({
  imports: [CellDirective, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective],
  template: `
    <base-page-header heading="Invoices" lead="What customers owe." crumb="Finance" crumbLink="/finance"><button type="button">New</button></base-page-header>
    <base-data-table label="Invoices" [columns]="columns" [rows]="rows()" [error]="error()" [searchFrom]="0" [pageSize]="2" sort="number"
                     emptyHeading="No invoices yet" testId="invoices" (retry)="retried()">
      <button emptyAction type="button" class="btn-primary">New invoice</button>
      <ng-template [baseCell]="rows()" column="customer" let-row><b class="who">{{ row.customer }}</b></ng-template>
      <ng-template [baseRowActions]="rows()" let-row>
        <base-menu label="More" [iconOnly]="true" icon="las la-ellipsis-v">
          <button type="button" role="menuitem" class="first" (click)="picked(row.number)">Open</button>
          <button type="button" role="menuitem" class="second">Delete</button>
        </base-menu>
      </ng-template>
    </base-data-table>
    <base-modal heading="Record a payment" [open]="open()" (closed)="open.set(false)"><label class="inside">Amount <input class="amount" /></label><button modalActions type="button">Save</button></base-modal>
  `,
})
class HostComponent {
  readonly rows = signal<Invoice[] | null>(INVOICES);
  readonly error = signal('');
  readonly open = signal(false);
  readonly retried = vi.fn();
  readonly picked = vi.fn();
  readonly columns: DataColumn<Invoice>[] = [
    { key: 'number', label: 'Number', link: row => ['/invoice', row.id] },
    { key: 'customer', label: 'Customer' },
    { key: 'total', label: 'Total', kind: 'number' },
    { key: 'due', label: 'Due', kind: 'day' },
    { key: 'state', label: 'State', kind: 'status' },
  ];
}

describe('@attome/base/ui', () => {
  function setUp() {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [provideRouter([]), provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }],
    });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const numbers = () => [...el.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent.trim());
    const click = (selector: string) => { (el.querySelector(selector) as HTMLElement).click(); fixture.detectChanges(); };
    const search = (text: string) => {
      const box = el.querySelector('[data-testid="table-search"]') as HTMLInputElement;
      box.value = text;
      box.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { fixture, host: fixture.componentInstance, el, numbers, click, search };
  }

  it('gives a page one title, its one line and where it is', () => {
    const { el } = setUp();
    expect(el.querySelectorAll('h1')).toHaveLength(1);
    expect(el.querySelector('h1')?.textContent).toBe('Invoices');
    expect(el.querySelector('.page-crumb a')?.getAttribute('href')).toBe('/finance');
  });

  it('sorts numbers inside text as numbers, and turns round on a second click', () => {
    const { el, numbers, click } = setUp();
    expect(numbers()).toEqual(['INV-9', 'INV-10']);
    expect(el.querySelector('th')?.getAttribute('aria-sort')).toBe('ascending');
    click('th .sort');
    expect(numbers()).toEqual(['INV-11', 'INV-10']);
  });

  it('keeps a row with no value last when sorted by it', () => {
    const { el, numbers, fixture } = setUp();
    const sort = () => { (el.querySelectorAll('th .sort')[2] as HTMLElement).click(); fixture.detectChanges(); };
    sort();
    expect(numbers()).toEqual(['INV-10', 'INV-9']);
    // The largest first is no reason to begin with nothing.
    sort();
    expect(numbers()).toEqual(['INV-9', 'INV-10']);
  });

  it('shows one page of rows and moves to the next', () => {
    const { el, numbers, click } = setUp();
    expect(el.querySelector('[data-testid="pager-range"]')?.textContent).toContain('1–2 of 3');
    click('[data-testid="pager-next"]');
    expect(numbers()).toEqual(['INV-11']);
    expect((el.querySelector('[data-testid="pager-next"]') as HTMLButtonElement).disabled).toBe(true);
  });

  // regression: when the last row of the last page was deleted, the table stood there without rows and without a way back.
  it('shows the page before when the last one runs out of rows', () => {
    const { fixture, host, numbers, click } = setUp();
    click('[data-testid="pager-next"]');
    expect(numbers()).toEqual(['INV-11']);
    host.rows.set(INVOICES.filter(one => one.id !== 'c'));
    fixture.detectChanges();
    expect(numbers()).toEqual(['INV-9', 'INV-10']);
  });

  // regression: a list the server cuts into pages said "There is nothing here" then, with fifty rows on the page before.
  it('asks for the page before when the server has none left for this one', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }] });
    const fixture = TestBed.createComponent(DataTableComponent<Invoice>);
    const turned = vi.fn();
    fixture.componentInstance.turned.subscribe(turned);
    const give = (all: Record<string, unknown>) => { for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value); fixture.detectChanges(); };
    const says = (what: string) => (fixture.nativeElement as HTMLElement).querySelector(`[data-testid="message-${what}"]`) !== null;
    give({ label: 'Invoices', columns: [{ key: 'number', label: 'Number' }], rows: [], total: 5, at: 4, pageSize: 2 });
    expect(turned).toHaveBeenCalledExactlyOnceWith(3);
    // Until its rows come there is nothing to say about them.
    give({ at: 3 });
    expect([says('loading'), says('empty')]).toEqual([true, false]);
    give({ rows: [INVOICES[2]] });
    expect(fixture.nativeElement.textContent).toContain('INV-11');
    give({ rows: [], total: 0, at: 1 });
    expect([says('loading'), says('empty')]).toEqual([false, true]);
    expect(turned).toHaveBeenCalledOnce();
  });

  it('finds a word without its accents, and offers a way back when nothing matches', () => {
    const { el, numbers, search, click } = setUp();
    search('cafe');
    expect(numbers()).toEqual(['INV-9']);
    search('nobody');
    expect(el.querySelector('[data-testid="message-empty"]')).not.toBeNull();
    click('[data-testid="message-empty"] button');
    expect(numbers()).toHaveLength(2);
  });

  it('writes days and states the way every screen does, and lets the page draw a cell', () => {
    const { el } = setUp();
    const first = el.querySelector('tbody tr') as HTMLElement;
    expect(first.textContent).toContain('20 Jan 2027');
    expect(first.querySelector('.chip')?.getAttribute('data-tone')).toBe('danger');
    expect(first.querySelector('.who')?.textContent).toBe('Café Riyadh');
  });

  /** A table by itself, with the words typed into its search. */
  function tableOf<T extends object>(columns: DataColumn<T>[], rows: T[]) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideAttomeI18n(), { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }] });
    const fixture = TestBed.createComponent(DataTableComponent<T>);
    for (const [name, value] of Object.entries({ label: 'Rows', columns, rows, searchFrom: 0 })) fixture.componentRef.setInput(name, value);
    const table = fixture.nativeElement as HTMLElement;
    const all = (selector: string) => { fixture.detectChanges(); return [...table.querySelectorAll<HTMLElement>(selector)]; };
    const search = (words: string) => {
      const [box] = all('input[type="search"]') as HTMLInputElement[];
      box.value = words;
      box.dispatchEvent(new Event('input'));
    };
    return { all, search };
  }

  it('shows the name something has in code as code, and finds it by that name too', () => {
    const { all, search } = tableOf([{ key: 'name', label: 'Record type', codeName: row => row.logicalname }], [{ name: 'Deal', logicalname: 'opportunity' }, { name: 'Company', logicalname: 'account' }]);
    expect(all('tbody code').map(code => code.textContent)).toEqual(['opportunity', 'account']);
    search('oppor');
    expect(all('tbody tr').map(row => row.textContent?.trim())).toEqual(['Dealopportunity']);
  });

  it('sets rows in under the one they belong to, as long as they stand in that order', () => {
    const { all, search } = tableOf([{ key: 'name', label: 'Account', indent: line => line.depth }], [{ name: 'Revenue', depth: 0 }, { name: 'Services', depth: 1 }, { name: 'Repairs', depth: 2 }]);
    const setIn = () => all('tbody .cell-body').map(cell => cell.style.paddingInlineStart);
    expect(setIn()).toEqual(['', '1.25rem', '2.5rem']);
    search('r');
    expect(setIn().every(padding => padding === '')).toBe(true);
    search('');
    all('thead button')[0].click();
    expect(setIn()).toEqual(['', '', '']);
  });

  it('never shows an error as an empty list: it says so and tries again', () => {
    const { fixture, host, el, click } = setUp();
    host.error.set('The server is busy.');
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="message-empty"]')).toBeNull();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('The server is busy.');
    click('[data-testid="try-again"]');
    expect(host.retried).toHaveBeenCalledOnce();
  });

  it('tells loading and empty apart, and offers the button that fills an empty list', () => {
    const { fixture, host, el } = setUp();
    host.rows.set(null);
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="message-loading"]')).not.toBeNull();
    host.rows.set([]);
    fixture.detectChanges();
    const empty = el.querySelector('[data-testid="message-empty"]') as HTMLElement;
    expect(empty.textContent).toContain('No invoices yet');
    expect(empty.querySelector('.btn-primary')?.textContent).toBe('New invoice');
  });

  it('opens a menu from the keyboard, walks it and closes it after a pick', () => {
    const { fixture, host, el } = setUp();
    document.body.appendChild(el);
    const trigger = el.querySelector('tbody base-menu button') as HTMLButtonElement;
    expect(trigger.getAttribute('aria-label')).toBe('More');
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = el.querySelector('tbody [role="menu"]') as HTMLElement;
    expect(document.activeElement).toBe(menu.querySelector('.first'));
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(menu.querySelector('.second'));
    (menu.querySelector('.first') as HTMLElement).click();
    fixture.detectChanges();
    expect(host.picked).toHaveBeenCalledWith('INV-9');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    el.remove();
  });

  it('draws the first hundred choices of a long list, and says there are more', () => {
    TestBed.configureTestingModule({ providers: [{ provide: ATTOME_CONFIG, useValue: { apiUrl: '' } }, provideAttomeI18n()] });
    const fixture = TestBed.createComponent(ComboComponent);
    const all = Array.from({ length: 250 }, (_, i) => ({ value: `v${i}`, label: `Choice ${i}` }));
    fixture.componentRef.setInput('options', all);
    fixture.componentRef.setInput('value', 'v120');
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const drawn = () => host.querySelectorAll('[role="option"]').length;
    host.querySelector('input')!.click();
    fixture.detectChanges();
    // The chosen one is always among them.
    expect(drawn()).toBe(121);
    expect(host.querySelector('[data-more]')).not.toBeNull();
    fixture.componentInstance.onTyped('choice 24');
    fixture.detectChanges();
    expect(drawn()).toBe(11);
    expect(host.querySelector('[data-more]')).toBeNull();
  });

  it('opens a dialog named by its title with the cursor in its first field, and asks to close on Escape', () => {
    const { fixture, host, el } = setUp();
    const dialog = el.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.querySelector('.inside')).toBeNull();
    host.open.set(true);
    fixture.detectChanges();
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(el.querySelector(`#${dialog.getAttribute('aria-labelledby')}`)?.textContent).toBe('Record a payment');
    expect(document.activeElement).toBe(dialog.querySelector('.amount'));
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(host.open()).toBe(false);
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('knows the usual tone of a state from its word', () => {
    expect(statusTone('Active')).toBe('good');
    expect(statusTone('past due')).toBe('danger');
    expect(statusTone('in-progress')).toBe('info');
    expect(statusTone('something else')).toBe('neutral');
  });
});
