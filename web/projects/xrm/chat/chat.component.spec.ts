import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../testing/page-providers';
import { ChatChannel, ChatComponent, ChatMessage } from './chat.component';

const ME = '01900000-0000-7000-8000-00000000000a';

const RECORD_CHANNEL: ChatChannel = {
  id: 'c1', kind: 'record', name: 'Acme renewal', entity_name: 'account', record_id: 'r1',
  retention_days: null, role: 'owner', members: [ME], last_message_at: null, unread: 2,
};

function message(over: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1', channel_id: 'c1', thread_root_id: null, author_id: ME, body: 'hi', file_id: null,
    created_at: '2026-10-19T09:00:00Z', deleted: false, reply_count: 0, ...over,
  };
}

describe('ChatComponent', () => {
  let api: Record<'get' | 'post' | 'delete', ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    api = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
    TestBed.configureTestingModule({ imports: [ChatComponent], providers: pageProviders(api, ME) });
  });

  function render() {
    const fixture = TestBed.createComponent(ChatComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const q = <T extends HTMLElement = HTMLElement>(id: string) =>
      el.querySelector<T>(`[data-testid="${id}"]`);
    const all = (id: string) => el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, el, q, all };
  }

  it('lists channels, opens one oldest-first and marks it read', () => {
    api.get.mockImplementation((path: string) => path === '/api/v1/chat/channels'
      ? of({ items: [RECORD_CHANNEL], total: 1, page: 1, page_size: 100 })
      : of({ items: [message({ id: 'm2', body: 'second' }), message({ id: 'm1', body: 'see @[record:account/r1]' })] }));
    api.post.mockReturnValue(of(undefined));
    const { fixture, q, all } = render();
    expect(all('chat-channel').length).toBe(1);
    q('chat-channel')!.click();
    fixture.detectChanges();
    const shown = all('chat-message');
    expect(shown.length).toBe(2);
    expect(shown[0].textContent).toContain(`name of ${ME}`);
    expect(q('chat-record-card')?.textContent).toContain('name of r1');
    expect(api.post).toHaveBeenCalledWith('/api/v1/chat/channels/c1/read', {});
  });

  it('sends a message and saves one to the channel\'s record', () => {
    api.get.mockImplementation((path: string) => path === '/api/v1/chat/channels'
      ? of({ items: [{ ...RECORD_CHANNEL, unread: 0 }] })
      : of({ items: [message({ body: 'decision: renew' })] }));
    api.post.mockImplementation((path: string) =>
      path.endsWith('/messages') ? of(message({ id: 'm3', body: 'ok' })) : of({ id: 'n1' }));
    const { fixture, q, all } = render();
    q('chat-channel')!.click();
    fixture.detectChanges();

    const draft = q<HTMLTextAreaElement>('chat-draft')!;
    draft.value = '  ok  ';
    draft.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    q('chat-send')!.click();
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledWith('/api/v1/chat/channels/c1/messages', { body: 'ok' });
    expect(all('chat-message').length).toBe(2);

    q('chat-save')!.click();
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledWith('/api/v1/note', {
      entity_name: 'account', record_id: 'r1', title: 'chat.noteTitle', note_text: 'decision: renew',
    });
    expect(q('chat-notice')?.textContent).toContain('chat.saved');
  });

  // regression: whoever wrote a message saw "@[user:0192…]" in it
  it('names people while a message is written and sends their ids', () => {
    vi.useFakeTimers();
    api.get.mockImplementation((path: string) => {
      if (path === '/api/v1/chat/channels') return of({ items: [{ ...RECORD_CHANNEL, unread: 0 }] });
      return of({ items: path === '/api/v1/people' ? [{ id: 'u2', name: 'Ana Smith', email: 'ana@example.test' }] : [] });
    });
    api.post.mockReturnValue(of(message({ body: 'Hi @[user:u2]' })));
    const { fixture, q, all } = render();
    q('chat-channel')!.click();
    fixture.detectChanges();
    const draft = q<HTMLTextAreaElement>('chat-draft')!;
    draft.value = 'Hi @an';
    draft.setSelectionRange(6, 6);
    draft.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
    q('mention-option')!.click();
    fixture.detectChanges();
    expect(draft.value).toBe('Hi @Ana Smith ');
    q('chat-send')!.click();
    fixture.detectChanges();
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/chat/channels/c1/messages', { body: 'Hi @[user:u2]' });
    expect(all('chat-message')[0].textContent).toMatch(/Hi\s+name of u2/);
    vi.useRealTimers();
  });

  it('names a conversation without a name after the people in it', () => {
    api.get.mockReturnValue(of({ items: [{ ...RECORD_CHANNEL, kind: 'direct', name: null, members: [ME, 'u2'], unread: 0 }] }));
    expect(render().q('chat-channel')?.textContent).toContain('name of u2');
  });

  it('starts a conversation with a person and opens it', () => {
    api.get.mockReturnValue(of({ items: [] }));
    api.post.mockReturnValue(of({ ...RECORD_CHANNEL, id: 'c2', kind: 'direct', name: null, members: [ME, 'u2'], unread: 0 }));
    const { fixture, q } = render();
    expect(q('chat-no-channels')).not.toBeNull();
    const page = fixture.componentInstance;
    page.askToStart();
    expect(page.canStart()).toBe(false);
    page.person.set('u2');
    page.start();
    expect(api.post).toHaveBeenCalledWith('/api/v1/chat/channels', { kind: 'direct', members: ['u2'] });
    expect(page.selectedId()).toBe('c2');
  });

  it('starts a named group with the people that were picked', () => {
    api.get.mockReturnValue(of({ items: [] }));
    api.post.mockReturnValue(of({ ...RECORD_CHANNEL, id: 'c3', kind: 'group', name: 'Launch', members: [ME, 'u2', 'u3'], unread: 0 }));
    const page = render().fixture.componentInstance;
    page.askToStart();
    page.group.set(true);
    page.newName.set(' Launch ');
    page.newMembers.set(['u2', 'u3']);
    page.start();
    expect(api.post).toHaveBeenCalledWith('/api/v1/chat/channels', { kind: 'group', name: 'Launch', members: ['u2', 'u3'] });
  });

  it('drops a conversation the person leaves', () => {
    api.get.mockReturnValue(of({ items: [{ ...RECORD_CHANNEL, unread: 0 }] }));
    api.delete.mockReturnValue(of(undefined));
    const page = render().fixture.componentInstance;
    page.removeMember(page.channels()[0], ME);
    expect(api.delete).toHaveBeenCalledWith(`/api/v1/chat/channels/c1/members/${ME}`);
    expect(page.channels()).toEqual([]);
  });

  it('says when the conversations cannot be loaded', () => {
    api.get.mockReturnValue(throwError(() => ({ kind: 'internal_error' })));
    expect(render().q('chat-list-error')?.textContent).toContain('words for the error');
  });
});
