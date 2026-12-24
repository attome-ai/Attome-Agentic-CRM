import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { ApproversComponent } from './approvers.component';

describe('ApproversComponent', () => {
  function create(tokens: string[] = []) {
    TestBed.configureTestingModule({ imports: [ApproversComponent], providers: pageProviders({}) });
    const fixture = TestBed.createComponent(ApproversComponent);
    fixture.componentRef.setInput('tokens', tokens);
    fixture.detectChanges();
    return fixture;
  }

  it('shows approvers by name, never by id', () => {
    const page = create(['user:u-1', 'role:r-1', 'role_name:Sales manager', 'position:manager_of_requester']).componentInstance;
    expect(page.tokens().map(token => page.name(token))).toEqual([
      'name of u-1', 'approvers.role name of r-1', 'approvers.role Sales manager', 'approvers.kind.manager',
    ]);
  });

  it('adds a place in the company at once and a person once picked', () => {
    const fixture = create();
    const page = fixture.componentInstance;
    const select: HTMLSelectElement = fixture.nativeElement.querySelector('select');
    select.value = 'owner';
    page.choose(select);
    expect(page.tokens()).toEqual(['owner']);
    select.value = 'person';
    page.choose(select);
    expect(page.source()).toBe('user_account');
    page.picked({ value: 'u-2', label: 'Huda' });
    page.picked({ value: 'u-2', label: 'Huda' });
    expect(page.tokens()).toEqual(['owner', 'user:u-2']);
    page.remove('owner');
    expect(page.tokens()).toEqual(['user:u-2']);
  });
});
