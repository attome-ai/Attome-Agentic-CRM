import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import type { EntityRecord } from '@attome/xrm';
import { describe, expect, it, vi } from 'vitest';
import { testListColumn } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { ListCardsComponent, MobileListOptions, SWIPE_DISTANCE, cardParts, mobileOptions, swipeSide } from './list-cards.component';

const record = (id: string, data: Record<string, unknown>): EntityRecord => ({ id, entity_id: 'e', data, created_at: '', updated_at: '', row_version: 1 });
const ROWS = [
  record('r1', { subject: 'Call Acme', due_date: '2026-10-20', owner_name: 'Sara', status: 'open', amount: 1500 }),
  record('r2', { subject: null, due_date: '2026-10-21', owner_name: 'Omar', status: 'open' }),
];
const COLUMNS = [
  testListColumn('subject'), testListColumn('due_date', 'date'), testListColumn('owner_name'), testListColumn('status', 'choice', { face: 'state' }),
  testListColumn('amount', 'currency'), testListColumn('photo', 'image', { face: 'picture' }),
];

describe('ListCardsComponent', () => {
  function render(options: MobileListOptions | null, rtl = false) {
    TestBed.configureTestingModule({ imports: [ListCardsComponent], providers: pageProviders({}) });
    vi.spyOn(TestBed.inject(LangService), 'isRtl').mockReturnValue(rtl);
    const fixture = TestBed.createComponent(ListCardsComponent);
    for (const [name, value] of Object.entries({ entity: 'activity', records: ROWS, columns: COLUMNS, options })) fixture.componentRef.setInput(name, value);
    const fired: { action: string; id: string }[] = [];
    fixture.componentInstance.swiped.subscribe(({ action, record: each }) => fired.push({ action, id: each.id }));
    fixture.detectChanges();
    const cards = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[data-testid="list-card"]')];
    // MouseEvent carries clientX everywhere; not every test DOM has PointerEvent.
    const swipe = (card: HTMLElement, dx: number) => {
      card.dispatchEvent(new MouseEvent('pointerdown', { clientX: 200 }));
      card.dispatchEvent(new MouseEvent('pointermove', { clientX: 200 + dx }));
      card.dispatchEvent(new MouseEvent('pointerup', { clientX: 200 + dx }));
      fixture.detectChanges();
    };
    return { cards, fired, swipe };
  }

  it('puts the name and an amount on top, and the state and a day at the foot', () => {
    const parts = cardParts(COLUMNS, COLUMNS, null);
    expect([parts.title?.name, parts.amount?.name, parts.lines.map(line => line.name), parts.foot.map(each => each.name)])
      .toEqual(['subject', 'amount', ['owner_name'], ['status', 'due_date']]);
    const { cards } = render(null);
    expect(cards[0].querySelector('.head')?.textContent).toContain('Call Acme');
    expect(cards[0].querySelector('.amount')?.textContent).toContain('1,500');
    expect(cards[0].querySelector('.foot')?.textContent).toContain('20 Oct 2026');
    expect(cards[0].querySelector('a')?.getAttribute('href')).toBe('/xrm/entity/activity/form?id=r1');
    expect(cards[1].querySelector('.head')?.textContent).toContain('names.unnamed');
  });

  it('shows what the view puts on the card', () => {
    const { cards } = render({ card_title: 'owner_name', card_lines: ['subject'] });
    expect(cards[0].querySelector('.head')?.textContent).toContain('Sara');
    expect(cards[0].textContent).toContain('Call Acme');
    expect(cards[0].textContent).not.toContain('1,500');
  });

  it('does what the view says when a card is swiped far enough', () => {
    const { cards, fired, swipe } = render({ swipe_start: 'call', swipe_end: 'complete' });
    swipe(cards[0], SWIPE_DISTANCE + 10);
    swipe(cards[1], -(SWIPE_DISTANCE + 10));
    swipe(cards[0], 10);
    expect(fired).toEqual([{ action: 'complete', id: 'r1' }, { action: 'call', id: 'r2' }]);
  });

  it('is mirrored in Arabic', () => {
    expect([swipeSide(100, false), swipeSide(100, true), swipeSide(-100, true), swipeSide(20, false)]).toEqual(['end', 'start', 'end', null]);
    const { cards, fired, swipe } = render({ swipe_start: 'call', swipe_end: 'complete' }, true);
    swipe(cards[0], -(SWIPE_DISTANCE + 10));
    expect(fired).toEqual([{ action: 'complete', id: 'r1' }]);
  });

  it('reads only valid phone settings from a view', () => {
    expect(mobileOptions({ mobile: { card_title: 'subject', swipe_end: 'delete' } }))
      .toEqual({ card_title: 'subject', card_lines: undefined, swipe_start: null, swipe_end: null });
    expect(mobileOptions({})).toBeNull();
    expect(mobileOptions(undefined)).toBeNull();
  });
});
