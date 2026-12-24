import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { Outcome } from '@attome/xrm/core/entity/kit';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { FOLLOW_ENTITY, FollowButtonComponent } from './follow-button.component';

describe('FollowButtonComponent', () => {
  const RECORD = '01900000-0000-7000-8000-0000000000b1';
  let entities: Record<'list' | 'create' | 'delete', ReturnType<typeof vi.fn>>;

  const page = (ids: string[]) => of({ data: ids.map(id => ({ id, data: {} })), meta: { total: ids.length } });

  beforeEach(() => {
    entities = { list: vi.fn(() => page([])), create: vi.fn(() => of({ id: 'f1' })), delete: vi.fn(() => of(undefined)) };
    TestBed.configureTestingModule({
      imports: [FollowButtonComponent],
      providers: [...pageProviders({}, 'u-1'), { provide: EntityService, useValue: entities }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(FollowButtonComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordId', RECORD);
    fixture.detectChanges();
    const said: Outcome[] = [];
    fixture.componentInstance.said.subscribe(outcome => said.push(outcome));
    const item = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-testid="follow-toggle"]');
    const press = () => {
      item()!.click();
      fixture.detectChanges();
    };
    return { item, press, said };
  }

  it('looks up whether this person follows the record', () => {
    const { item } = render();
    expect(entities.list).toHaveBeenCalledTimes(1);
    const [entity, params] = entities.list.mock.calls[0];
    expect(entity).toBe(FOLLOW_ENTITY);
    expect(params.filters).toEqual([
      { field: 'user_id', op: 'eq', value: 'u-1' },
      { field: 'entity_name', op: 'eq', value: 'account' },
      { field: 'record_id', op: 'eq', value: RECORD },
    ]);
    expect(item()?.getAttribute('role')).toBe('menuitem');
    expect(item()?.textContent).toContain('follow.follow');
  });

  it('follows, and stops following', () => {
    const { item, press, said } = render();
    press();
    expect(entities.create).toHaveBeenCalledWith(FOLLOW_ENTITY, { user_id: 'u-1', entity_name: 'account', record_id: RECORD });
    expect(item()?.textContent).toContain('follow.unfollow');
    press();
    expect(entities.delete).toHaveBeenCalledWith(FOLLOW_ENTITY, 'f1');
    expect(item()?.textContent).toContain('follow.follow');
    expect(said.map(outcome => outcome.text)).toEqual(['follow.started', 'follow.stopped']);
  });

  it('says so when the record cannot be followed', () => {
    entities.create.mockReturnValue(throwError(() => ({ kind: 'forbidden', message: 'no' })));
    const { item, press, said } = render();
    press();
    expect(said).toEqual([{ tone: 'danger', text: 'follow.error.notAllowed' }]);
    expect(item()?.textContent).toContain('follow.follow');
  });

  it('is not offered when follows cannot be read', () => {
    entities.list.mockReturnValue(throwError(() => ({ kind: 'forbidden' })));
    expect(render().item()).toBeNull();
  });
});
