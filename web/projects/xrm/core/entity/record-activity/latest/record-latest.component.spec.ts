import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { RecordTimelineService, TimelineEntry } from '../timeline/record-timeline.service';
import { RecordLatestComponent } from './record-latest.component';

function note(id: number): TimelineEntry {
  return {
    kind: 'note', occurred_at: `2026-12-0${id}T10:00:00Z`, source_entity: 'note', source_id: `n${id}`, summary: '', detail: { title: `Note ${id}` }, actor: 'u1',
    actor_kind: 'person', run_id: null, source_record: { entity: 'account', id: 'a1' }, pinned: false,
  };
}

function open(answer: () => Observable<unknown>) {
  const timeline = vi.fn(answer);
  TestBed.configureTestingModule({ imports: [RecordLatestComponent], providers: [...pageProviders({}), { provide: RecordTimelineService, useValue: { timeline } }] });
  const fixture = TestBed.createComponent(RecordLatestComponent);
  fixture.componentRef.setInput('entityName', 'account');
  fixture.componentRef.setInput('recordId', 'a1');
  fixture.detectChanges();
  return { fixture, timeline, page: fixture.nativeElement as HTMLElement };
}

describe('RecordLatestComponent', () => {
  it('shows the last five things, each with who and when', () => {
    const { page, timeline } = open(() => of({ items: [7, 6, 5, 4, 3, 2].map(note) }));
    expect(timeline).toHaveBeenCalledWith('account', 'a1', { pageSize: 10 });
    const rows = [...page.querySelectorAll('xrm-happening')].map(row => row.textContent);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain('Note 7');
    expect(rows[0]).toContain('name of u1');
  });

  it('asks again when the record has another version, and passes on the wish to see it all', () => {
    const { fixture, page, timeline } = open(() => of({ items: [note(1)] }));
    fixture.componentRef.setInput('version', 2);
    fixture.detectChanges();
    expect(timeline).toHaveBeenCalledTimes(2);
    const all = vi.fn();
    fixture.componentInstance.all.subscribe(all);
    page.querySelector<HTMLButtonElement>('.section-header button')!.click();
    expect(all).toHaveBeenCalledOnce();
  });

  it('says so when nothing has happened, and offers another try when it failed', () => {
    expect(open(() => of({ items: [] })).page.textContent).toContain('recordTimeline.empty');
    TestBed.resetTestingModule();
    const { fixture, page, timeline } = open(() => throwError(() => ({ status: 500 })));
    page.querySelector<HTMLButtonElement>('[data-testid="try-again"]')!.click();
    fixture.detectChanges();
    expect(timeline).toHaveBeenCalledTimes(2);
  });
});
