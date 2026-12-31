import { Component, OnInit, input, signal } from '@angular/core';
import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, UrlSegment } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { EntityRouteRegistry, RecordChangeNotifier } from '@attome/xrm/core/entity/data';
import { pageProviders } from '../../../testing/page-providers';

import { EntityRouterComponent } from './entity-router.component';
import { RuntimeFormSwitch } from './runtime-form-switch';

let created: string[] = [];

/** Stands in for the plan form: like it, it reads its entity once, on creation. */
@Component({ selector: 'xrm-stub-plan-form', standalone: true, template: '' })
class PlanFormStubComponent implements OnInit {
  readonly name = input.required<string>();
  readonly id = input<string | null>(null);
  readonly formId = input<string | null>(null);

  ngOnInit(): void {
    created.push(`${this.name()}:${this.id() ?? 'new'}:${this.formId() ?? 'default'}`);
  }
}

@Component({ selector: 'xrm-stub-own-form', standalone: true, template: 'own form' })
class OwnFormStubComponent {
  readonly name = input.required<string>();
  readonly id = input<string | null>(null);
}

describe('EntityRouterComponent form pages', () => {
  const url = new BehaviorSubject<UrlSegment[]>([]);
  const queryParams = new BehaviorSubject<Record<string, string>>({});
  let answers: Record<string, { formId: string; source: 'setting' | 'published' }>;

  beforeEach(() => {
    created = [];
    answers = {};
    TestBed.configureTestingModule({
      imports: [EntityRouterComponent],
      providers: [
        ...pageProviders({}),
        { provide: ActivatedRoute, useValue: { url, queryParams } },
        {
          provide: RuntimeFormSwitch,
          useValue: {
            formFor: (entity: string) => answers[entity] ?? null,
            loadRenderer: () => undefined,
            renderer: signal<Type<unknown> | null>(PlanFormStubComponent),
          },
        },
      ],
    });
  });

  function go(entity: string, id?: string): void {
    queryParams.next(id ? { id } : {});
    url.next(['entity', entity, 'form'].map(path => new UrlSegment(path, {})));
  }

  async function open(entity: string, id?: string) {
    go(entity, id);
    const fixture = TestBed.createComponent(EntityRouterComponent);
    await fixture.whenStable();
    return fixture;
  }

  it('opens the default form for an entity with no form of its own', async () => {
    await open('job', 'j1');
    expect(created).toEqual(['job:j1:default']);
  });

  it('opens the published form when there is one', async () => {
    answers['job'] = { formId: 'f1', source: 'published' };
    await open('job', 'j1');
    expect(created).toEqual(['job:j1:f1']);
  });

  it('keeps a form in code ahead of the default form', async () => {
    TestBed.inject(EntityRouteRegistry).register('account', { formComponent: OwnFormStubComponent });
    const fixture = await open('account', 'a1');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('own form');
    expect(created).toEqual([]);
  });

  // regression: `/xrm/entity/{type}/{id}` and addresses that name no records loaded for ever.
  it('opens a record by its id in the address, and says so when an address leads nowhere', async () => {
    const id = '01980000-0000-7000-8000-000000000001';
    url.next(['entity', 'job', id].map(path => new UrlSegment(path, {})));
    const fixture = TestBed.createComponent(EntityRouterComponent);
    await fixture.whenStable();
    expect(created).toEqual([`job:${id}:default`]);
    url.next(['somewhere', 'else'].map(path => new UrlSegment(path, {})));
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="page-not-found"]')).not.toBeNull();
  });

  it('starts a new form for another entity and for another record', async () => {
    const fixture = await open('job', 'j1');
    go('site', 's1');
    await fixture.whenStable();
    go('site', 's2');
    await fixture.whenStable();
    expect(created.at(-1)).toBe('site:s2:default');
    expect(created).toContain('job:j1:default');
  });

  it('keeps the form of a new record once it is saved, and starts afresh for the next one', async () => {
    const fixture = await open('job');
    TestBed.inject(RecordChangeNotifier).tellCreated('job', 'j9');
    queryParams.next({ id: 'j9' });
    await fixture.whenStable();
    expect(created).toEqual(['job:new:default']);
    queryParams.next({});
    await fixture.whenStable();
    expect(created).toEqual(['job:new:default', 'job:new:default']);
  });

  // regression: a record picked in the search while an empty form was open changed the address and nothing else.
  it('opens a record that is picked while an empty form is open, also the one that was made last', async () => {
    const fixture = await open('job');
    queryParams.next({ id: 'j1' });
    await fixture.whenStable();
    expect(created).toEqual(['job:new:default', 'job:j1:default']);
    queryParams.next({});
    await fixture.whenStable();
    TestBed.inject(RecordChangeNotifier).tellCreated('job', 'j9');
    for (const id of ['j9', null, 'j9']) {
      queryParams.next(id ? { id } : {});
      await fixture.whenStable();
    }
    expect(created.slice(2)).toEqual(['job:new:default', 'job:new:default', 'job:j9:default']);
  });
});
