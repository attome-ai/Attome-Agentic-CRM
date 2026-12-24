import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LangService, UserPreferencesService } from '@attome/base';
import { describe, expect, it } from 'vitest';
import { MonthComponent, addMonths, monthDays, type MonthEntry } from './month.component';

describe('month helpers', () => {
  it('fills whole weeks from Sunday on', () => {
    const march = monthDays('2026-03');
    expect([march[0], march.at(-1), march.length]).toEqual(['2026-03-01', '2026-04-04', 35]);
    const may = monthDays('2026-05');
    expect([may[0], may.at(-1), may.length]).toEqual(['2026-04-26', '2026-06-06', 42]);
    expect(monthDays('2026-02').length).toBe(28);
  });

  it('moves over the turn of a year', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
  });
});

@Component({
  standalone: true,
  imports: [MonthComponent],
  template: `<base-month [(month)]="month" [entries]="entries()" emptyText="Nothing planned" (opened)="opened.set($event.id)" />`,
})
class HostComponent {
  readonly month = signal('2026-03');
  readonly entries = signal<MonthEntry[]>([]);
  readonly opened = signal('');
}

describe('MonthComponent', () => {
  function render(entries: MonthEntry[]) {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [
        provideRouter([]),
        { provide: LangService, useValue: { translate: (k: string, p?: object) => p ? `${k} ${Object.values(p).join(' ')}` : k, current: signal('en'), intlLocale: () => 'en-GB' } },
        { provide: UserPreferencesService, useValue: { timezone: () => 'UTC', calendar: () => null, digits: () => null } },
      ],
    });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.entries.set(entries);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('is a calendar also when nothing happens', () => {
    const { el } = render([]);
    expect(el.querySelectorAll('th').length).toBe(7);
    expect(el.querySelector('[data-testid="period-name"]')?.textContent).toBe('March 2026');
    expect(el.querySelector('[data-testid="month-empty"]')?.textContent).toBe('Nothing planned');
  });

  it('shows three entries a day and the rest on asking', () => {
    const { fixture, el } = render([1, 2, 3, 4, 5].map(n => ({ id: `e${n}`, day: '2026-03-10', label: `Event ${n}` })));
    const cell = el.querySelector<HTMLElement>('[data-day="2026-03-10"]')!;
    expect(cell.querySelectorAll('[data-entry]').length).toBe(3);
    const more = cell.querySelector<HTMLButtonElement>('.month-more')!;
    expect(more.textContent).toContain('ui.more 2');
    more.click();
    fixture.detectChanges();
    expect(cell.querySelectorAll('[data-entry]').length).toBe(5);
  });

  it('leads to a record, or tells the page which entry was opened', () => {
    const { fixture, el } = render([
      { id: 'a', day: '2026-03-02', label: 'Launch', link: '/campaign', params: { id: 'a' } },
      { id: 'b', day: '2026-03-03', label: 'Call' },
    ]);
    expect(el.querySelector('a[data-entry="a"]')?.getAttribute('href')).toBe('/campaign?id=a');
    el.querySelector<HTMLButtonElement>('button[data-entry="b"]')!.click();
    expect(fixture.componentInstance.opened()).toBe('b');
  });
});
