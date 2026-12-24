import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService, GroupsSpec } from '@attome/xrm/core/query/data';
import { WorkItem, WorkService } from '@attome/xrm/shell/my-work';
import { Observable, of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { menuProviders } from '../../../testing/menu';
import { FavouritesService } from '../../favourites/favourites.service';
import { HomeStartComponent } from './home-start.component';

const work = (record_id: string, more: Partial<WorkItem> = {}): WorkItem =>
  ({ provider: 'activities', source_entity: 'activity', record_id, title: record_id, state: 'open', actions: [], ...more });
const LATER = new Date(Date.now() + 5 * 86_400_000).toISOString();

describe('HomeStartComponent', () => {
  function create({ name = 'Huda', items = [] as WorkItem[], groups = (_: GroupsSpec): Observable<unknown> => of([]) } = {}) {
    TestBed.configureTestingModule({
      imports: [HomeStartComponent],
      providers: [
        ...menuProviders(),
        { provide: AuthService, useValue: { userId: () => 'u-9', isLoggedIn: () => false, profile: () => ({ user_name: name }) } },
        { provide: QueryService, useValue: { groups } },
        { provide: EntityService, useValue: { getSchema: () => of({ fields: [{ name: 'stage', options: { choices: ['qualification', 'proposal'] } }] }) } },
        { provide: WorkService, useValue: { overview: () => of({ items, counts: { approvals: items.filter(i => i.provider === 'approvals').length, activities: 1 } }) } },
        { provide: FavouritesService, useValue: { recent: signal([
          { entity: 'account', record_id: 'a1', label: null, deleted: false }, { entity: 'account', record_id: 'a2', label: 'Gone', deleted: true },
        ]) } },
      ],
    });
    const fixture = TestBed.createComponent(HomeStartComponent);
    TestBed.tick();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, home: fixture.componentInstance, figure: (id: string) => el.querySelector(`[data-figure="${id}"]`)?.textContent?.replace(/\s+/g, ' ').trim() };
  }

  it('greets by name, but not by an email address', () => {
    expect(create().el.querySelector('h1')?.textContent).toMatch(/^home\.\w+Name Huda$/);
    TestBed.resetTestingModule();
    expect(create({ name: 'huda@najd.example' }).el.querySelector('h1')?.textContent).toMatch(/^home\.(morning|afternoon|evening)$/);
  });

  it('shows what waits today, and what comes when there is room', () => {
    const { el } = create({ items: [work('late', { due_date: '2020-01-01T08:00:00Z' }), work('later', { due_date: LATER })] });
    expect(el.querySelector('[data-testid="home-today-list"]')?.textContent).toContain('late');
    expect(el.querySelector('[data-testid="home-today-list"]')?.textContent).not.toContain('later');
    expect(el.textContent).toContain('home.comingUp');
  });

  it('leaves out a figure the person may not see, and says when one could not be read', () => {
    const groups = (spec: GroupsSpec) => throwError(() => ({ kind: spec.entity === 'service_ticket' ? 'forbidden' : 'internal' }));
    const { figure } = create({ groups });
    expect(figure('tickets')).toBeUndefined();
    expect(figure('deals')).toContain('home.figureFailed');
    expect(figure('approvals')).toContain('home.noApprovals');
  });

  it('draws the open deals by stage, in the order of the stages', () => {
    const stages = [{ keys: { stage: 'proposal', currency: 'SAR' }, values: { total: 50, n: 1 } }, { keys: { stage: 'qualification', currency: 'SAR' }, values: { total: 100, n: 2 } }];
    const { el } = create({ groups: spec => of(spec.group_by?.[0].field === 'stage' ? stages : []) });
    expect([...el.querySelectorAll('.bars dt')].map(name => name.textContent)).toEqual(['Qualification', 'Proposal']);
  });

  it('lists what was opened last, without what is gone', () => {
    const links = [...create().el.querySelectorAll('.recent a')];
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Accounts', '/xrm/entity/account/form?id=a1']]);
  });
});
