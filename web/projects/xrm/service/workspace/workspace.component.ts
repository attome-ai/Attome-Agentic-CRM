import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, DayPipe, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { FieldValueComponent } from '@attome/xrm/core/entity/fields';
import { answerTo } from '@attome/xrm/core/query/data';
import { SlaBadgeComponent } from '@attome/xrm/service';
import { ArticleSuggestComponent, caseQuery } from './article-suggest.component';
import { CaseSummaryComponent } from './case-summary.component';
import { ComposerComponent, Draft } from './composer/composer.component';
import { OfferToastComponent } from './offer-toast.component';
import { PresenceComponent } from './presence.component';
import { RecordViewersComponent } from './record-viewers.component';
import { CaseView, SessionTab, WorkItem, WorkspaceService, openSession, sessionKey } from './workspace.service';

const STORE = 'attome-service-workspace';

/** What an agent needs to know about a case beside its text, in this order. */
const FACTS = ['requester_id', 'customer_ref', 'priority', 'ticket_type', 'request_type', 'category', 'channel', 'work_queue_ref', 'assignee_id'];

/**
 * G5-T1: the service workspace. The home tab lists the agent's open cases,
 * the web chat conversations waiting and the queues; each case or
 * conversation opens in its own session tab, which keeps its state (the
 * loaded record and an unsent reply) while the agent moves between tabs and
 * across reloads of the page. Beside a case stand who else has it open, its
 * facts, its summary and the articles that fit it.
 */
@Component({
  selector: 'attome-service-workspace',
  standalone: true,
  imports: [
    ArticleSuggestComponent, CaseSummaryComponent, ComposerComponent, DayPipe, FieldValueComponent, MessageComponent, OfferToastComponent,
    PageHeaderComponent, PresenceComponent, RecordViewersComponent, RouterLink, SlaBadgeComponent, StatusComponent, TranslatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './workspace.component.css',
  templateUrl: './workspace.component.html',
})
export class WorkspaceComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(WorkspaceService);

  /** Null until they have been read. */
  readonly work = signal<WorkItem[] | null>(null);
  readonly workFailed = signal('');
  private readonly turn = signal(1);
  protected readonly talks = answerTo(() => this.turn(), () => this.svc.conversations());
  protected readonly lines = answerTo(() => this.turn(), () => this.svc.queues());
  readonly conversations = this.talks.value;
  readonly queues = this.lines.value;

  readonly tabs = signal<SessionTab[]>(this.restore());
  /** The open tab's key; `null` is home. */
  readonly active = signal<string | null>(null);
  /** Cases loaded per session, kept while their tab is open. */
  readonly cases = signal<Readonly<Record<string, CaseView | undefined>>>({});
  /** Why a session's case could not be opened. */
  readonly failed = signal<Readonly<Record<string, string | undefined>>>({});

  readonly activeTab = computed(() => this.tabs().find(t => t.key === this.active()) ?? null);
  readonly activeCase = computed(() => this.cases()[this.active() ?? ''] ?? null);

  protected readonly formOf = entityFormRoute;
  protected readonly caseText = computed(() => {
    const data = this.activeCase()?.data;
    return data ? caseQuery(textOf(data['title']), textOf(data['description'])) : '';
  });
  protected readonly description = computed(() => this.fieldOf('description'));
  protected readonly facts = computed(() => FACTS.flatMap(name => this.fieldOf(name) ?? []));

  constructor() {
    this.readWork();
  }

  protected again(): void { this.turn.update(turn => turn + 1); }

  protected readWork(): void {
    this.workFailed.set('');
    this.svc.myWork().subscribe({
      next: items => this.work.set(items),
      error: (e: ApiError) => this.workFailed.set(this.lang.errorText(e)),
    });
  }

  open(entity: string, recordId: string, title: string): void {
    this.tabs.update(tabs => openSession(tabs, entity, recordId, title));
    this.select(sessionKey(entity, recordId));
    this.persist();
  }

  select(key: string | null): void {
    this.active.set(key);
    const tab = this.activeTab();
    if (tab && !this.cases()[tab.key]) this.read(tab);
  }

  /** Reads a session's case, again after a reply: the server may have moved it on. */
  protected read(tab: SessionTab): void {
    this.failed.update(all => ({ ...all, [tab.key]: undefined }));
    this.svc.open(tab.entity, tab.recordId).subscribe({
      next: found => {
        this.cases.update(all => ({ ...all, [tab.key]: found }));
        this.change(tab.key, { title: textOf(found.data['title']) || tab.title });
      },
      error: (e: ApiError) => this.failed.update(all => ({ ...all, [tab.key]: this.lang.errorText(e) })),
    });
  }

  close(key: string): void {
    this.tabs.update(tabs => tabs.filter(t => t.key !== key));
    this.cases.update(all => ({ ...all, [key]: undefined }));
    if (this.active() === key) this.active.set(null);
    this.persist();
  }

  protected keep(key: string, draft: Draft): void {
    this.change(key, { draft });
  }

  private change(key: string, change: Partial<SessionTab>): void {
    this.tabs.update(tabs => tabs.map(t => (t.key === key ? { ...t, ...change } : t)));
    this.persist();
  }

  /** The open case's field, when it has it and somebody filled it in. */
  private fieldOf(name: string): FieldSchema | null {
    const found = this.activeCase();
    const value = found?.data[name];
    return value === null || value === undefined || value === '' ? null : found?.fields.find(field => field.name === name) ?? null;
  }

  private persist(): void {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(this.tabs()));
    } catch {
      // Storage blocked: the sessions last until the page reloads.
    }
  }

  private restore(): SessionTab[] {
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? '[]');
      return Array.isArray(parsed) ? (parsed as SessionTab[]).filter(t => typeof t?.key === 'string' && typeof t.draft?.body === 'string') : [];
    } catch {
      return [];
    }
  }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
