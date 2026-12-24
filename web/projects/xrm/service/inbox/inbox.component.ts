import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AgoPipe, ApiError, SdkService, AuthService, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity';
import { NotesPanelComponent } from '@attome/xrm/core/entity/tabs';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { PresenceComponent, RecordViewersComponent } from '@attome/xrm/service/workspace';
import { catchError, forkJoin, map, of, switchMap } from 'rxjs';

/** One shared mailbox (`GET /api/v1/service/inbox/mailboxes`). */
export interface InboxMailbox {
  id: string;
  name: string;
}

/** One routed conversation (`GET /api/v1/service/inbox`). */
export interface InboxConversation {
  entity_name: string;
  record_id: string;
  messages: number;
  last_message_at: string;
}

interface Page<T> {
  items: T[];
  total: number;
}

/** A conversation with its record, as the inbox shows it. */
export interface InboxRow {
  entity: string;
  id: string;
  title: string;
  status: string | null;
  assignee: string | null;
  messages: number;
  last: string;
  rowVersion: number;
}

/** The ticket statuses an agent sets from the inbox. */
export const TICKET_STATUSES = ['new', 'open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'] as const;
const DONE = new Set(['resolved', 'closed']);
/** Where a mailbox is connected. */
const MAILBOXES = '/xrm/entity/integration_system/list';

export type InboxFilter = 'open' | 'mine' | 'all';

/** The rows `filter` keeps for `me`. Pure. */
export function filterRows(rows: readonly InboxRow[], filter: InboxFilter, me: string | null): InboxRow[] {
  switch (filter) {
    case 'open': return rows.filter(r => r.entity !== 'service_ticket' || !DONE.has(r.status ?? ''));
    case 'mine': return rows.filter(r => !!me && r.assignee === me);
    default: return [...rows];
  }
}

/** A row from a conversation and its record's data. Pure. */
export function toRow(c: InboxConversation, data: Record<string, unknown>, rowVersion: number): InboxRow {
  const text = (k: string) => (typeof data[k] === 'string' && data[k] ? data[k] as string : null);
  return {
    entity: c.entity_name,
    id: c.record_id,
    title: text('title') ?? text('name') ?? text('full_name') ?? text('email') ?? '',
    status: text('status'),
    assignee: text('assignee_id'),
    messages: c.messages,
    last: c.last_message_at,
    rowVersion,
  };
}

/**
 * The shared inbox (roadmap C8-T1): a mailbox's conversations (the tickets,
 * leads and contact logs its mail was routed to), latest first, with open,
 * mine and all filters. For the one in hand: who else is viewing it (G5-T3
 * presence, the collision warning), the ticket's status and assignee, the
 * record's internal notes, and turning a lead or contact conversation into
 * a ticket. Records the agent may not read are left out.
 */
@Component({
  selector: 'xrm-service-inbox',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AgoPipe, MessageComponent, NotesPanelComponent, PageHeaderComponent, PresenceComponent, RecordNameComponent, RecordViewersComponent, RouterLink, StatusComponent, TranslatePipe,
  ],
  templateUrl: './inbox.component.html',
  styles: `
    .inbox-line { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; }
    .inbox-title { font-weight: 600; overflow-wrap: anywhere; }
    .inbox-detail { display: grid; align-content: start; gap: 1rem; padding: 1rem; }
    .inbox-back { display: none; }
    @media (max-width: 720px) { .inbox-back { display: inline-grid; } }
  `,
})
export class InboxComponent {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);
  private readonly menu = inject(MenuService);

  readonly filters: readonly InboxFilter[] = ['open', 'mine', 'all'];
  readonly statuses = TICKET_STATUSES;
  readonly mailboxes = signal<InboxMailbox[]>([]);
  readonly mailbox = signal<string | null>(null);
  readonly rows = signal<InboxRow[]>([]);
  readonly filter = signal<InboxFilter>('open');
  readonly selected = signal<InboxRow | null>(null);
  readonly busy = signal(false);
  readonly loaded = signal(false);
  /** Why the conversations could not be loaded. */
  readonly listError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly me = computed(() => this.auth.userId());
  readonly shown = computed(() => filterRows(this.rows(), this.filter(), this.me()));
  /** Whether this person may set a mailbox up: the connections are in their menu. */
  readonly canSetUp = computed(() => this.menu.pages().some(page => page.route === MAILBOXES));
  readonly setUpPage = MAILBOXES;

  constructor() {
    this.start();
  }

  /** The mailboxes, then the first one's conversations. */
  start(): void {
    this.listError.set(null);
    this.loaded.set(false);
    this.sdk.get<Page<InboxMailbox>>('/api/v1/service/inbox/mailboxes').subscribe({
      next: page => {
        this.mailboxes.set(page.items);
        const open = page.items.find(m => m.id === this.mailbox()) ?? page.items[0];
        if (open) this.selectMailbox(open.id);
        else this.loaded.set(true);
      },
      error: (e: ApiError) => { this.listError.set(this.lang.errorText(e)); this.loaded.set(true); },
    });
  }

  value(event: Event): string {
    return (event.target as HTMLSelectElement).value;
  }

  selectMailbox(id: string): void {
    this.mailbox.set(id);
    this.selected.set(null);
    this.load();
  }

  select(row: InboxRow | null): void {
    this.selected.set(row);
    this.notice.set(null);
    this.error.set(null);
  }

  setStatus(row: InboxRow, status: string): void {
    this.save(row, { status });
  }

  assignToMe(row: InboxRow): void {
    const me = this.me();
    if (me) this.save(row, { assignee_id: me });
  }

  /** A lead or contact conversation becomes a ticket the agent requests. */
  convert(row: InboxRow): void {
    const me = this.me();
    if (!me) return;
    this.busy.set(true);
    this.entities.create('service_ticket', {
      title: row.title,
      channel: 'email',
      status: 'new',
      requester_id: me,
    }).subscribe({
      next: () => {
        this.busy.set(false);
        this.notice.set('serviceInbox.converted');
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private save(row: InboxRow, patch: Record<string, unknown>): void {
    this.busy.set(true);
    this.error.set(null);
    this.entities.update(row.entity, row.id, patch, row.rowVersion).subscribe({
      next: r => {
        const next = toRow(
          { entity_name: row.entity, record_id: row.id, messages: row.messages, last_message_at: row.last },
          r.data as Record<string, unknown>,
          r.row_version,
        );
        this.rows.update(rows => rows.map(x => (x.entity === row.entity && x.id === row.id ? next : x)));
        this.selected.set(next);
        this.busy.set(false);
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private load(): void {
    const mailbox = this.mailbox();
    if (!mailbox) return;
    this.loaded.set(false);
    this.sdk.get<Page<InboxConversation>>('/api/v1/service/inbox', { query: { mailbox, page_size: '50' } }).pipe(
      // Each record through the generic API: one the agent may not read is left out.
      switchMap(page => page.items.length ? forkJoin(page.items.map(c => this.entities.get(c.entity_name, c.record_id).pipe(
        map(r => toRow(c, r.data as Record<string, unknown>, r.row_version)),
        catchError(() => of(null)),
      ))) : of([])),
    ).subscribe({
      next: rows => { this.rows.set(rows.filter((r): r is InboxRow => r !== null)); this.loaded.set(true); },
      error: (e: ApiError) => { this.listError.set(this.lang.errorText(e)); this.loaded.set(true); },
    });
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    this.error.set(this.lang.errorText(e));
  }
}
