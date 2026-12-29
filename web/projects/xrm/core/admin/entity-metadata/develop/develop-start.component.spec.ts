import { TestBed } from '@angular/core/testing';
import { SdkService, WorkspaceState } from '@attome/base';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { type AppChecklist, openItems } from './checklist';
import { DevelopStartComponent, openWorkspaces } from './develop-start.component';

const ws = (id: string, status: string, used: string) => ({ id, name: id, status, last_used_at: used });

describe('openWorkspaces (T1-T1)', () => {
  it('keeps open workspaces, most recently used first', () => {
    const rows = [
      ws('a', 'open', '2026-11-01T10:00:00Z'),
      ws('b', 'published', '2026-11-03T10:00:00Z'),
      ws('c', 'open', '2026-11-02T10:00:00Z'),
    ];
    expect(openWorkspaces(rows).map(w => w.id)).toEqual(['c', 'a']);
  });
});

const item = (area: 'data' | 'rules' | 'tests', done: boolean, required = true) =>
  ({ area, done, required, detail: '', fix: '/xrm/admin/entities' });

const checklist: AppChecklist = {
  app: 'app1',
  ready: false,
  entities: [
    { entity: 'visit', ready: false, items: [item('data', true), item('rules', false, false), item('tests', false)] },
    { entity: 'clinic', ready: false, items: [item('data', false), item('tests', false)] },
  ],
};

describe('openItems (T1-T2)', () => {
  it('counts the required items not done', () => {
    expect(openItems(checklist)).toBe(3);
    expect(openItems({ ...checklist, entities: [] })).toBe(0);
  });
});

describe('DevelopStartComponent', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  function setup() {
    const get = vi.fn((path: string) => {
      if (path.endsWith('/workspaces')) return of({ items: [ws('w1', 'open', '2026-11-03T10:00:00Z')] });
      if (path.endsWith('/apps')) return of({ items: [{ id: 'app1', name: 'Sales' }] });
      if (path.endsWith('/checklist')) return of(checklist);
      return of({ items: [] });
    });
    const post = vi.fn((path: string, _opts?: unknown) =>
      path.includes('model.app.plan')
        ? of({ result: { written_plan: ['Create the entity visit.'], steps: [{}, {}, {}] } })
        : of({ id: 'w9', name: 'New app', status: 'open', last_used_at: '2026-11-03T11:00:00Z' }));
    TestBed.configureTestingModule({
      imports: [DevelopStartComponent],
      providers: [
        ...pageProviders({}),
        { provide: SdkService, useValue: { get, post } },
      ],
    });
    const fixture = TestBed.createComponent(DevelopStartComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const submit = (form: string) => { root.querySelector(`form[data-testid="${form}"]`)!.dispatchEvent(new Event('submit')); fixture.detectChanges(); };
    return { fixture, root, submit, get, post };
  }

  it('lists what is in progress and offers three ways to start', () => {
    const { root } = setup();
    expect(root.querySelectorAll('[data-testid="ds-recent"] tbody tr')).toHaveLength(1);
    expect(root.querySelector('[data-testid="ds-review"]')?.getAttribute('href')).toBe('/xrm/admin/develop/review/w1');
    for (const id of ['ds-blank', 'ds-describe', 'ds-templates']) expect(root.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
  });

  it('starts an empty app in a new workspace and enters it', () => {
    const { fixture, submit, post } = setup();
    submit('ds-blank');
    expect(post).not.toHaveBeenCalled();
    fixture.componentInstance.name.set('New app');
    submit('ds-blank');
    expect(post.mock.calls[0][1]).toEqual({ body: { name: 'New app', data: { mode: 'none' } } });
    expect(TestBed.inject(WorkspaceState).active()?.id).toBe('w9');
  });

  it('shows the plan AI wrote before any step', () => {
    const { fixture, root, submit } = setup();
    fixture.componentInstance.describe('A clinic');
    submit('ds-describe');
    expect(root.querySelector('[data-testid="ds-written"]')?.textContent).toContain('Create the entity visit.');
    expect(root.querySelector('[data-testid="ds-steps"]')).toBeNull();
    (root.querySelector('[data-testid="ds-confirm"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="ds-steps"]')?.textContent).toContain('dataModel.planSteps 3');
    fixture.componentInstance.describe('A school');
    expect(fixture.componentInstance.written()).toBeNull();
  });

  it('shows what an app still needs, each with the page that puts it right', () => {
    const { fixture, root, get } = setup();
    const app = root.querySelector('[data-testid="ds-app"]') as HTMLSelectElement;
    expect(app.textContent).toContain('Sales');
    app.value = 'app1';
    app.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(get).toHaveBeenCalledWith('/api/v1/admin/apps/app1/checklist');
    const result = root.querySelector('[data-testid="ds-checklist-result"]')!;
    expect(result.querySelectorAll('li[data-done="false"] a')).toHaveLength(4);
    expect(result.querySelector('[data-testid="checklist-sum"]')?.textContent).toContain('dataModel.checklistOpenItems 3');
  });
});
