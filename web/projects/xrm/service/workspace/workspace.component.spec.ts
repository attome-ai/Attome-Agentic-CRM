import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { WorkspaceComponent } from './workspace.component';
import { MAX_SESSIONS, SessionTab, WorkspaceService, openSession } from './workspace.service';

describe('openSession', () => {
  it('adds a new session, keeps an open one, and drops the oldest with nothing written past the limit', () => {
    let tabs: SessionTab[] = openSession([], 'service_ticket', 't1', 'Printer');
    tabs = [{ ...tabs[0], draft: { ...tabs[0].draft, body: 'half a reply' } }];
    tabs = openSession(tabs, 'service_ticket', 't1', 'Printer');
    expect(tabs).toHaveLength(1);
    expect(tabs[0].draft.body).toBe('half a reply');
    for (let i = 2; i <= MAX_SESSIONS + 1; i++) tabs = openSession(tabs, 'service_ticket', `t${i}`, `T${i}`);
    expect(tabs).toHaveLength(MAX_SESSIONS);
    expect(tabs.map(tab => tab.recordId).slice(0, 2)).toEqual(['t1', 't3']);
  });
});

describe('WorkspaceComponent', () => {
  const svc = { myWork: vi.fn(), queues: vi.fn(), conversations: vi.fn(), open: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    svc.myWork.mockReturnValue(of([
      { provider: 'service', source_entity: 'service_ticket', record_id: 't1', title: 'Printer down', state: 'open' },
      { provider: 'service', source_entity: 'service_ticket', record_id: 't2', title: 'VPN', state: 'new' },
    ]));
    svc.queues.mockReturnValue(of([{ id: 'q1', name: 'IT' }]));
    svc.conversations.mockReturnValue(of([{ id: 'w1', title: 'Chat', reference: 'REQ-1', created_at: null }]));
    svc.open.mockImplementation((_: string, id: string) => of({
      id, data: { title: `Record ${id}`, status: 'open', requester_id: 'u7' }, email: 'sara@example.com',
      fields: [{ name: 'requester_id', display_name: 'Requester', field_type: 'lookup', options: { target_entity_name: 'user_account' } }],
    }));
    TestBed.configureTestingModule({
      imports: [WorkspaceComponent],
      providers: [
        ...pageProviders({ get: () => of({ items: [] }), getBackground: () => of({ items: [] }), post: () => of({}) }),
        { provide: WorkspaceService, useValue: svc },
      ],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(WorkspaceComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const all = (id: string) => [...el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const click = (id: string, at = 0) => { all(id)[at].click(); fixture.detectChanges(); };
    return { fixture, el, all, click };
  }

  it('lists my work, the chats and the queues at home, and leads to pages that exist', () => {
    const { el, all } = render();
    expect(all('ws-work').length).toBe(2);
    expect(all('ws-conversation').length).toBe(1);
    const links = [...el.querySelectorAll('a')].map(a => a.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining([
      '/xrm/service/new-request', '/xrm/service/catalog', '/xrm/service/triage', '/xrm/service/queues?queue=q1',
    ]));
  });

  it('says which part could not be read, and reads it again', () => {
    svc.conversations.mockReturnValueOnce(throwError(() => ({ kind: 'internal', message: 'down' })));
    const { el, all, fixture } = render();
    expect(el.textContent).not.toContain('serviceWorkspace.noConversations');
    expect(el.querySelectorAll('[data-testid="message-error"]')).toHaveLength(1);
    el.querySelector<HTMLElement>('[data-testid="try-again"]')!.click();
    fixture.detectChanges();
    expect(all('ws-conversation')).toHaveLength(1);
  });

  it('opens each case in its own tab and keeps what was written there', () => {
    const { el, all, click, fixture } = render();
    click('ws-work');
    expect(el.querySelector('dl')?.textContent).toContain('name of u7');
    expect(el.querySelector<HTMLInputElement>('[data-testid="composer-to"]')?.value).toBe('sara@example.com');
    const body = () => el.querySelector('[data-testid="composer-body"]') as HTMLTextAreaElement;
    body().value = 'Restarted the spooler';
    body().dispatchEvent(new Event('input'));
    fixture.detectChanges();

    click('ws-home');
    click('ws-work', 1);
    expect(all('ws-tab').length).toBe(2);
    expect(body().value).toBe('');
    click('ws-tab');
    expect(body().value).toBe('Restarted the spooler');
    expect(svc.open).toHaveBeenCalledTimes(2);
  });

  it('leads to the full record, closes a tab and goes home', () => {
    const { el, all, click } = render();
    click('ws-work');
    expect([...el.querySelectorAll('a')].map(a => a.getAttribute('href'))).toContain('/xrm/entity/service_ticket/form?id=t1');
    click('ws-close');
    expect(all('ws-tab').length).toBe(0);
    expect(all('ws-home-panel').length).toBe(1);
  });

  it('says so when a case cannot be opened, and can be closed', () => {
    svc.open.mockReturnValue(throwError(() => ({ kind: 'not_found' })));
    const { el, all, click } = render();
    click('ws-work');
    expect(el.textContent).toContain('words for the error');
    click('ws-close');
    expect(all('ws-home-panel').length).toBe(1);
  });
});
