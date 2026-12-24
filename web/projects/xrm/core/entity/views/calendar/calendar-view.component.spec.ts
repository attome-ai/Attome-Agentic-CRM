import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TestList, listProviders, openedList, testColumn, testField, testView } from '../../../../testing/list';
import { CalendarViewComponent } from './calendar-view.component';

describe('CalendarViewComponent', () => {
  function create(list: TestList) {
    const { asked, providers } = listProviders(list);
    TestBed.configureTestingModule({ imports: [CalendarViewComponent], providers });
    const query = openedList();
    const fixture = TestBed.createComponent(CalendarViewComponent);
    fixture.componentRef.setInput('query', query);
    fixture.componentInstance.month.set('2026-08');
    fixture.detectChanges();
    return { fixture, calendar: fixture.componentInstance, asked, el: fixture.nativeElement as HTMLElement };
  }
  const VIEW = testView({ kind: 'calendar', view_metadata: { start_field: 'start_date', end_field: 'end_date', color_field: 'priority' } });
  const LIST: TestList = {
    views: [VIEW], fields: [testField('start_date', 'date'), testField('end_date', 'date')], columns: [testColumn('name')],
    rows: [
      { id: 'r1', name: 'Kickoff', start_date: '2026-08-15', end_date: '2026-08-15' },
      { id: 'r2', name: 'Fair', start_date: '2026-07-01', end_date: '2026-08-20' },
    ],
  };

  it('asks only for what goes on in the weeks it shows', () => {
    const { fixture, calendar, asked } = create(LIST);
    expect(asked.mock.lastCall?.slice(1)).toEqual([500, [{ field: 'end_date', op: 'gte', value: '2026-07-26' }, { field: 'start_date', op: 'lt', value: '2026-09-06' }]]);
    calendar.month.set('2026-09');
    fixture.detectChanges();
    expect(asked.mock.lastCall?.[2]?.[0]).toEqual({ field: 'end_date', op: 'gte', value: '2026-08-30' });
  });

  // regression: what had begun before the month stood nowhere on it.
  it('shows each record once, with how long it goes on', () => {
    const { calendar, el } = create(LIST);
    expect(calendar.entries().map(({ id, day, note }) => [id, day, note])).toEqual([
      ['r2', '2026-07-26', 'recordList.calendar.until 20 Aug'], ['r1', '2026-08-15', undefined],
    ]);
    expect([...el.querySelectorAll('a')].some(link => link.getAttribute('href') === '/xrm/entity/deal/form?id=r1')).toBe(true);
  });

  it('says so when its view is not finished', () => {
    const { el, asked } = create({ ...LIST, views: [testView({ kind: 'calendar', view_metadata: {} })] });
    expect(el.textContent).toContain('recordList.calendar.unfinished');
    expect(asked).not.toHaveBeenCalled();
  });
});
