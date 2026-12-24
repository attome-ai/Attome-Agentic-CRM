import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TestList, listProviders, openedList, testColumn, testField, testView } from '../../../../testing/list';
import { TIMELINE_DAYS, TimelineViewComponent } from './timeline-view.component';

describe('TimelineViewComponent', () => {
  function create(rows: TestList['rows']) {
    const { asked, providers } = listProviders({
      views: [testView({ kind: 'timeline', view_metadata: { start_field: 'start_date', end_field: 'end_date' } })],
      fields: [testField('start_date', 'date'), testField('end_date', 'date')], columns: [testColumn('name')], rows,
    });
    TestBed.configureTestingModule({ imports: [TimelineViewComponent], providers });
    const query = openedList();
    const fixture = TestBed.createComponent(TimelineViewComponent);
    fixture.componentRef.setInput('query', query);
    fixture.componentInstance.from.set('2026-08-02');
    fixture.detectChanges();
    return { fixture, timeline: fixture.componentInstance, query, asked, el: fixture.nativeElement as HTMLElement };
  }

  it('draws each record from its first day to its last, cut at the edges', () => {
    const { timeline } = create([
      { id: 'r1', name: 'Design', start_date: '2026-08-03', end_date: '2026-08-05' },
      { id: 'r2', name: 'Build', start_date: '2026-07-01', end_date: '2026-08-02' },
    ]);
    const [build, design] = timeline.rows();
    expect(design.offset).toBeCloseTo(100 / TIMELINE_DAYS, 1);
    expect(design.width).toBeCloseTo(300 / TIMELINE_DAYS, 1);
    expect(design.when).toBe('3 Aug \u2013 5 Aug');
    expect([build.record.id, build.offset]).toEqual(['r2', 0]);
  });

  it('goes on by a week and asks for those three weeks', () => {
    const { fixture, timeline, asked } = create([]);
    timeline.move(1);
    fixture.detectChanges();
    expect(timeline.from()).toBe('2026-08-09');
    expect(asked.mock.lastCall?.[2]).toEqual([{ field: 'end_date', op: 'gte', value: '2026-08-09' }, { field: 'start_date', op: 'lt', value: '2026-08-30' }]);
  });

  it('says that nothing goes on, or that a filter hides it', () => {
    const { fixture, el, query } = create([]);
    expect(el.querySelector('[data-testid="timeline-empty"]')).not.toBeNull();
    query.search('zzz');
    fixture.detectChanges();
    expect(el.querySelector('[data-empty-action="clear"]')).not.toBeNull();
  });
});
