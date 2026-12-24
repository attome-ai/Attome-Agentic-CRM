import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { NEVER, Observable, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testChoice, testField } from '../../testing/list';
import { pageProviders } from '../../testing/page-providers';
import { DependencyEditorComponent, withAllowed, withForgotten } from './dependency-editor.component';

const KIND = '/api/v1/admin/model/dependency';
const doc = { entity: 'branch', controlling: 'region', dependent: 'city', matrix: { central: ['riyadh'], north: ['tabuk'] } };
const kept = { id: 'd1', name: 'city_by_region', app: 'customer', owner_layer: 'customer', version_no: 1, state: 'published', published: true, content_hash: 'h1', entity: 'branch' };

function open(all: object[] = [kept], id?: string, misfits = 0, yes = true) {
  const get = vi.fn((path: string): Observable<unknown> => {
    if (path.endsWith('/impact')) return of({ count: misfits });
    return path === `${KIND}/d1` ? of({ ...kept, kind: 'dependency', kind_schema_version: 1, created_at: '', doc }) : NEVER;
  });
  const post = vi.fn((_path: string, _body: unknown): Observable<unknown> => of({ id: 'd1', version_no: 2, content_hash: 'h2', issues: [] }));
  const confirm = vi.fn(async (_options: object) => yes);
  const fields = [testChoice('region', ['central', 'western']), testChoice('city', ['riyadh', 'kharj', 'jeddah']), testField('notes')];
  TestBed.configureTestingModule({
    imports: [DependencyEditorComponent],
    providers: [
      ...pageProviders({ get, post, getAllPages: (path: string) => of(path === KIND ? all : [{ id: 'e1', logicalname: 'branch', name: 'Branch' }]) }),
      { provide: EntityService, useValue: { getSchema: () => of({ id: 'e1', name: 'Branch', plural_name: 'Branches', fields, relationships: [] }) } },
      { provide: DialogService, useValue: { confirm } },
    ],
  });
  vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(DependencyEditorComponent);
  if (id) fixture.componentRef.setInput('id', id);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const choose = (name: string, value: string) => {
    const menu = host.querySelector<HTMLSelectElement>(`[data-testid="${name}"]`)!;
    menu.value = value;
    menu.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };
  return {
    fixture, host, page: fixture.componentInstance, post, confirm, choose,
    row: (value: string) => host.querySelector<HTMLElement>(`[data-row="${value}"]`),
    /** Opens what a choice allows, and presses something in it. */
    press: (value: string, what: string) => {
      const button = host.querySelector<HTMLElement>(`[data-testid="choose-${value}"]`)!;
      if (button.getAttribute('aria-expanded') !== 'true') button.click();
      fixture.detectChanges();
      host.querySelector<HTMLElement>(`[data-row="${value}"] ${what}`)!.click();
      fixture.detectChanges();
    },
    save: async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await fixture.whenStable(); fixture.detectChanges(); },
  };
}

describe('DependencyEditorComponent', () => {
  it('shows what each choice allows, also one that its field no longer has', () => {
    const { host, row } = open();

    expect([...host.querySelectorAll('.facts dd')].map(dd => dd.textContent)).toEqual(['branch', 'region', 'city']);
    expect(row('central')?.querySelector('.chip-list')?.textContent?.trim()).toBe('Riyadh');
    expect(row('western')?.textContent).toContain('dependencies.any');
    expect(row('north')?.textContent).toContain('Tabuk');
  });

  it('connects two choice fields of a record type, and names the pair itself', async () => {
    const { fixture, host, page, choose, post, press, save } = open([], 'new');
    page.pickType('branch');
    fixture.detectChanges();
    expect([...host.querySelectorAll('[data-testid="dependency-controlling"] option')].map(option => option.textContent)).toEqual(['', 'region', 'city']);
    choose('dependency-controlling', 'region');
    choose('dependency-dependent', 'city');
    expect(page.name()).toBe('city_by_region');

    await save();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('dependencies.needRow');
    expect(post).not.toHaveBeenCalled();

    press('western', '[data-cell="western:jeddah"]');
    await save();
    expect(post.mock.calls[0][1]).toEqual({ base_hash: '', name: 'city_by_region', commands: [
      { op: 'set', path: '/entity', value: 'branch' }, { op: 'set', path: '/controlling', value: 'region' },
      { op: 'set', path: '/dependent', value: 'city' }, { op: 'set', path: '/matrix', value: { western: ['jeddah'] } },
    ] });
  });

  // regression: it went into use without a word about the records that no longer fit.
  it('asks first when some records would no longer fit, and leaves it for later on a no', async () => {
    const { page, confirm, post, press, save } = open([kept], undefined, 3, false);
    press('western', '[data-cell="western:jeddah"]');
    await save();

    expect(confirm.mock.lastCall![0]).toEqual(expect.objectContaining({ message: 'dependencies.askText 3 3' }));
    expect(post.mock.calls.map(([path]) => path)).toEqual([`${KIND}/d1/commands`]);
    expect(page.draft()).toBe(true);
    expect(page.done()).toBe(false);
  });

  it('is used at once when every record fits', async () => {
    const { page, confirm, post, press, save } = open();
    press('western', '[data-cell="western:jeddah"]');
    await save();

    expect(confirm).not.toHaveBeenCalled();
    expect(post.mock.calls.map(([path]) => path)).toEqual([`${KIND}/d1/commands`, `${KIND}/d1/publish`]);
    expect(page.done()).toBe(true);
  });

  it('ticks every choice at once, or takes the limit away', () => {
    const { page, press } = open();
    press('western', '[data-all]');
    expect(page.matrix()['western']).toEqual(['riyadh', 'kharj', 'jeddah', 'tabuk']);

    press('western', '[data-none]');
    expect(page.matrix()).toEqual(doc.matrix);
  });
});

describe('what a choice allows', () => {
  it('has no row when it allows everything', () => {
    expect(withAllowed({ central: ['riyadh'] }, 'western', ['jeddah'])).toEqual({ central: ['riyadh'], western: ['jeddah'] });
    expect(withAllowed({ central: ['riyadh'] }, 'central', [])).toEqual({});
  });

  it('still names a choice that is gone, once', () => {
    expect(withForgotten([{ value: 'a', label: 'A' }], ['a', 'b', 'b'], value => value.toUpperCase())).toEqual([{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]);
  });
});
