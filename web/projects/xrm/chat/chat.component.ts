import {
  ChangeDetectionStrategy, Component, ElementRef, Injector, OnInit, afterNextRender, computed, inject, signal, viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AgoPipe, ApiError, AuthService, LangService, MomentPipe, SdkService, TranslatePipe, inRow,
} from '@attome/base';
import { MentionPickerComponent, MessageComponent, ModalComponent, PageHeaderComponent, WrittenMentions, mentionParts } from '@attome/base/ui';
import { MentionNames, PeoplePickerComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';

/** A channel as its member sees it (`GET /api/v1/chat/channels`). */
export interface ChatChannel {
  id: string;
  kind: 'direct' | 'group' | 'record';
  name: string | null;
  entity_name: string | null;
  record_id: string | null;
  retention_days: number | null;
  role: 'owner' | 'member';
  members: string[];
  last_message_at: string | null;
  unread: number;
}

/** One message (`GET /api/v1/chat/channels/{id}/messages`). */
export interface ChatMessage {
  id: string;
  channel_id: string;
  thread_root_id: string | null;
  author_id: string;
  body: string;
  file_id: string | null;
  created_at: string;
  deleted: boolean;
  reply_count: number;
}

interface Page<T> { items: T[]; next_cursor?: string | null }

const MAX_BODY = 8000;

/**
 * C9-T2: internal chat in two panes: the person's conversations, and the one
 * in hand with its messages, mentions and record cards. In a conversation
 * about a record a message can be kept as a note on that record. Membership
 * is the server's: a conversation the person is not in never appears.
 */
@Component({
  selector: 'xrm-chat',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AgoPipe, MentionPickerComponent, MessageComponent, ModalComponent, MomentPipe, PageHeaderComponent, PeoplePickerComponent, RecordNameComponent,
    RecordPickerComponent, RouterLink, TranslatePipe,
  ],
  templateUrl: './chat.component.html',
  styles: `
    .chat-line { display: flex; align-items: center; justify-content: space-between; gap: .5rem; font-weight: 600; }
    .chat-messages { display: grid; align-content: start; gap: 1rem; margin: 0; padding: 1rem; list-style: none; }
    .chat-messages > li { display: grid; gap: .25rem; }
    .chat-meta { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .75rem; }
    .chat-body { margin-inline-start: 2.5rem; white-space: pre-line; overflow-wrap: anywhere; }
    .chat-body .chip { vertical-align: middle; }
    .chat-more { display: flex; flex-wrap: wrap; gap: .25rem .75rem; margin-inline-start: 2.5rem; }
    .chat-compose { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: .5rem; }
    .chat-back { display: none; }
    @media (max-width: 720px) { .chat-back { display: inline-grid; } }
  `,
})
export class ChatComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  protected readonly search = inject(MentionNames).search;
  private readonly injector = inject(Injector);
  readonly me = inject(AuthService).userId();

  readonly maxBody = MAX_BODY;
  readonly channels = signal<ChatChannel[]>([]);
  readonly loaded = signal(false);
  /** Why the conversations could not be loaded. */
  readonly listError = signal<string | null>(null);
  readonly selectedId = signal<string | null>(null);
  readonly selected = computed(() => this.channels().find(c => c.id === this.selectedId()) ?? null);
  /** The open conversation, oldest message first; null while it is fetched. */
  readonly messages = signal<ChatMessage[] | null>(null);
  readonly draft = signal('');
  readonly sending = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  /** Starting a conversation: with one person, or a named group. */
  readonly starting = signal(false);
  readonly group = signal(false);
  readonly person = signal<string | null>(null);
  readonly newName = signal('');
  readonly newMembers = signal<readonly string[]>([]);
  readonly startError = signal<string | null>(null);
  readonly canStart = computed(() => this.group() ? !!this.newName().trim() : !!this.person());

  /** The people in the open conversation, while they are shown. */
  readonly showPeople = signal(false);
  readonly adding = signal<string | null>(null);

  protected readonly parts = mentionParts;
  protected readonly colleague = PERSON;
  /** The names in the message being written, which is sent with their ids. */
  protected readonly written = new WrittenMentions();

  ngOnInit(): void {
    this.loadChannels();
  }

  /** Its own name, else who is in it, else the record it is about. */
  channelName(c: ChatChannel): string {
    if (c.name) return c.name;
    if (c.kind === 'record') return this.names.record(c.entity_name, c.record_id) || this.lang.translate('chat.untitled');
    const others = c.members.filter(id => id !== this.me).flatMap(id => this.names.record(PERSON, id) || []);
    return inRow(others, this.lang) || this.lang.translate('chat.untitled');
  }

  open(c: ChatChannel): void {
    this.selectedId.set(c.id);
    this.notice.set(null);
    this.error.set(null);
    this.messages.set(null);
    this.draft.set('');
    this.sdk.get<Page<ChatMessage>>(`/api/v1/chat/channels/${c.id}/messages`, { query: { page_size: '50' } }).subscribe({
      // Newest first from the server; oldest first on screen.
      next: page => { this.messages.set([...page.items].reverse()); this.toEnd(); },
      error: (e: ApiError) => { this.messages.set([]); this.error.set(this.lang.errorText(e)); },
    });
    if (c.unread > 0) {
      this.sdk.post<void>(`/api/v1/chat/channels/${c.id}/read`, { body: {} }).subscribe({
        next: () => this.channels.update(list => list.map(x => (x.id === c.id ? { ...x, unread: 0 } : x))),
        error: () => undefined,
      });
    }
  }

  close(): void { this.selectedId.set(null); }

  onEnter(event: KeyboardEvent, box: HTMLTextAreaElement): void {
    // Shift+Enter is a new line; an open mention list takes Enter itself.
    if (event.shiftKey || box.getAttribute('aria-expanded') === 'true') return;
    this.send(event);
  }

  send(event: Event): void {
    event.preventDefault();
    const channel = this.selected();
    const body = this.written.toIds(this.draft()).trim().slice(0, MAX_BODY);
    if (!channel || !body || this.sending()) return;
    this.sending.set(true);
    this.error.set(null);
    this.sdk.post<ChatMessage>(`/api/v1/chat/channels/${channel.id}/messages`, { body: { body } }).subscribe({
      next: message => {
        this.sending.set(false);
        this.draft.set('');
        this.messages.update(list => [...(list ?? []), message]);
        this.toEnd();
      },
      error: (e: ApiError) => {
        this.sending.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** Keeps a message as a note on the channel's record. */
  saveToRecord(channel: ChatChannel, message: ChatMessage): void {
    if (channel.kind !== 'record' || !channel.entity_name || !channel.record_id) return;
    this.sdk.post<unknown>(
      '/api/v1/note',
      { body: {
      entity_name: channel.entity_name,
      record_id: channel.record_id,
      title: this.lang.translate('chat.noteTitle'),
      note_text: message.body,
    } },
    ).subscribe({
      next: () => this.notice.set(this.lang.translate('chat.saved')),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  askToStart(): void {
    this.person.set(null);
    this.newName.set('');
    this.newMembers.set([]);
    this.startError.set(null);
    this.starting.set(true);
  }

  /** With one person the server opens the pair's conversation, also when there already is one. */
  start(): void {
    if (!this.canStart()) return;
    const body = this.group()
      ? { kind: 'group', name: this.newName().trim(), members: this.newMembers() }
      : { kind: 'direct', members: [this.person()] };
    this.sdk.post<ChatChannel>('/api/v1/chat/channels', { body }).subscribe({
      next: channel => {
        this.starting.set(false);
        this.channels.update(list => [channel, ...list.filter(c => c.id !== channel.id)]);
        this.open(channel);
      },
      error: (e: ApiError) => this.startError.set(this.lang.errorText(e)),
    });
  }

  addMember(channel: ChatChannel, userId: string | undefined): void {
    if (!userId) return;
    this.sdk.post<void>(`/api/v1/chat/channels/${channel.id}/members`, { body: { user_id: userId } }).subscribe({
      next: () => { this.adding.set(null); this.setMembers(channel, [...channel.members.filter(id => id !== userId), userId]); },
      error: (e: ApiError) => this.startError.set(this.lang.errorText(e)),
    });
  }

  /** The owner takes out anybody; everybody else only themselves. */
  removeMember(channel: ChatChannel, userId: string): void {
    this.sdk.delete(`/api/v1/chat/channels/${channel.id}/members/${userId}`).subscribe({
      next: () => {
        if (userId !== this.me) {
          this.setMembers(channel, channel.members.filter(id => id !== userId));
          return;
        }
        this.showPeople.set(false);
        this.close();
        this.channels.update(list => list.filter(c => c.id !== channel.id));
      },
      error: (e: ApiError) => this.startError.set(this.lang.errorText(e)),
    });
  }

  loadChannels(): void {
    this.listError.set(null);
    this.sdk.get<Page<ChatChannel>>('/api/v1/chat/channels', { query: { page_size: '100' } }).subscribe({
      next: page => { this.channels.set(page.items); this.loaded.set(true); },
      error: (e: ApiError) => { this.listError.set(this.lang.errorText(e)); this.loaded.set(true); },
    });
  }

  private setMembers(channel: ChatChannel, members: string[]): void {
    this.startError.set(null);
    this.channels.update(list => list.map(c => (c.id === channel.id ? { ...c, members } : c)));
  }

  /** The latest message is the one to read. */
  private toEnd(): void {
    afterNextRender(() => {
      const list = this.list()?.nativeElement;
      if (list) list.scrollTop = list.scrollHeight;
    }, { injector: this.injector });
  }
}
