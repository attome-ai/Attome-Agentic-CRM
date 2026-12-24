import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, model, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ModalComponent, Tone } from '@attome/base/ui';
import { choiceText } from '@attome/xrm';
import { ApprovalWords } from '@attome/xrm/core/shipped-names';
import { Observable } from 'rxjs';
import { WorkItem, dueState, workIcon, workLink } from './work-item';
import { WorkService } from './work.service';

/** The longest reason the decide route keeps, in characters. */
export const REASON_MAX = 2000;

interface Row {
  item: WorkItem;
  icon: string;
  tone: Tone;
  title: string;
  note: string;
  chip: { text: string; tone: Tone; icon: string } | null;
  link: { path: string[]; query: Record<string, string> };
  decides: boolean;
  finishes: boolean;
}

/**
 * Work that waits for a person, one row each: what it is, who or what it is
 * about, by when, and the buttons that deal with it here. Everything else
 * opens its own page.
 */
@Component({
  selector: 'xrm-work-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, RouterLink, TranslatePipe],
  templateUrl: './work-list.component.html',
  styleUrl: './work-list.component.css',
})
export class WorkListComponent {
  private readonly work = inject(WorkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(ApprovalWords);

  readonly items = input.required<readonly WorkItem[]>();
  /** Requests can be ticked, to be decided together. */
  readonly pickable = input(false, { transform: booleanAttribute });
  /** The ticked requests, by id. */
  readonly picked = model<ReadonlySet<string>>(new Set());
  /** What the page has to say about an item, by id. */
  readonly problems = input<Readonly<Record<string, string>>>({});
  /** This item was dealt with here; it leaves the list. */
  readonly done = output<WorkItem>();

  readonly reasonMax = REASON_MAX;
  /** The item a request is on its way for. */
  readonly busy = signal<string | null>(null);
  /** What went wrong, by item. */
  readonly errors = signal<Readonly<Record<string, string>>>({});
  /** The request somebody is about to decline. */
  readonly declining = signal<Row | null>(null);
  readonly reason = signal('');
  /** Read out after an item was dealt with. */
  readonly said = signal('');

  readonly rows = computed(() => {
    const now = new Date();
    return this.items().map(item => this.row(item, now));
  });

  pick(row: Row, on: boolean): void {
    this.picked.update(picked => {
      const next = new Set(picked);
      if (on) next.add(row.item.record_id);
      else next.delete(row.item.record_id);
      return next;
    });
  }

  approve(row: Row): void {
    this.settle(row, this.work.decide(row.item, 'approve'), 'work.approved');
  }

  askDecline(row: Row): void {
    this.reason.set('');
    this.declining.set(row);
  }

  decline(): void {
    const row = this.declining();
    if (!row) return;
    this.declining.set(null);
    this.settle(row, this.work.decide(row.item, 'reject', this.reason()), 'work.declined');
  }

  finish(row: Row): void {
    this.settle(row, this.work.finish(row.item), 'work.finished');
  }

  private settle(row: Row, request: Observable<unknown>, said: string): void {
    const id = row.item.record_id;
    if (this.busy()) return;
    this.busy.set(id);
    this.errors.update(errors => ({ ...errors, [id]: '' }));
    request.subscribe({
      next: () => {
        this.busy.set(null);
        this.said.set(this.lang.translate(said, { title: row.title }));
        this.done.emit(row.item);
      },
      error: (error: ApiError) => {
        this.busy.set(null);
        this.errors.update(errors => ({ ...errors, [id]: this.lang.translate(errorKey(error)) }));
      },
    });
  }

  private row(item: WorkItem, now: Date): Row {
    const chip = this.chip(item, now);
    const can = (key: string): boolean => item.actions.some(action => action.key === key);
    const request = item.provider === 'approvals' ? typeof item.row_version === 'number' : item.provider === 'project';
    return {
      item, chip,
      icon: workIcon(item),
      tone: chip?.tone === 'danger' ? 'danger' : request ? 'accent' : 'info',
      title: this.title(item),
      note: this.note(item),
      link: workLink(item),
      decides: request && can('approve') && can('reject'),
      finishes: item.provider === 'activities' && can('complete'),
    };
  }

  private title(item: WorkItem): string {
    if (item.provider === 'approvals' && item.kind) return this.words.about(item.kind, item.about?.name, item.title);
    if (item.kind === 'timesheet') return this.lang.translate('work.timesheet', { day: this.format.day(item.since) });
    return item.title || this.kindWord(item) || this.lang.translate('work.untitled');
  }

  /** The small line: what sort of thing it is, and who it is about or from. */
  private note(item: WorkItem): string {
    const about = item.provider === 'approvals' ? null : item.about?.name;
    const sort = item.provider === 'service'
      ? this.lang.translate(item.reference ? 'work.ticket' : 'work.ticketPlain', { number: item.reference ?? '' })
      : item.provider === 'activities' ? this.kindWord(item)
        : item.provider === 'project' && item.kind !== 'timesheet'
          ? this.lang.translate(item.kind === 'change_request' ? 'work.changeRequest' : 'work.projectTask')
          : item.provider === 'decisions' ? this.lang.translate('work.decision') : '';
    const from = item.asked_by ? this.lang.translate('work.askedBy', { name: item.asked_by }) : '';
    return [sort, about, from].filter(Boolean).join(' · ');
  }

  private kindWord(item: WorkItem): string {
    return item.kind ? choiceText(item.kind, null, this.lang.current()) : '';
  }

  private chip(item: WorkItem, now: Date): Row['chip'] {
    const pressing = item.priority === 'critical' || item.priority === 'urgent';
    const word = pressing ? choiceText(item.priority as string, null, this.lang.current()) : '';
    const written = this.timeChip(item, now);
    if (!written) return word ? { text: word, tone: 'danger', icon: 'las la-exclamation-circle' } : null;
    if (!word) return written;
    return { ...written, tone: 'danger', text: this.lang.translate('work.both', { first: word, second: written.text }) };
  }

  private timeChip(item: WorkItem, now: Date): Row['chip'] {
    if (item.due_date) {
      const due = new Date(item.due_date).getTime();
      switch (dueState(due, now)) {
        case 'late':
          return { text: this.lang.translate('work.late', { when: this.format.ago(item.due_date, now.getTime()) }), tone: 'danger', icon: 'las la-exclamation-circle' };
        case 'soon':
          return { text: this.lang.translate('work.dueIn', { minutes: Math.max(1, Math.round((due - now.getTime()) / 60_000)) }), tone: 'warning', icon: 'las la-clock' };
        case 'today':
          return { text: this.lang.translate('work.dueToday', { time: this.format.time(item.due_date) }), tone: 'neutral', icon: '' };
        default:
          return { text: this.format.day(item.due_date), tone: 'neutral', icon: '' };
      }
    }
    if (item.since) return { text: this.lang.translate('work.waiting', { when: this.format.ago(item.since, now.getTime()) }), tone: 'warning', icon: 'las la-clock' };
    return null;
  }
}

/** What to tell somebody whose action was refused. */
function errorKey(error: ApiError): string {
  switch (error.kind) {
    case 'forbidden':        return 'work.notAllowed';
    case 'conflict':
    case 'version_conflict':
    case 'not_found':        return 'work.changed';
    default:                 return 'work.failed';
  }
}
