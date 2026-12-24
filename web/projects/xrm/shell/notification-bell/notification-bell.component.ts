import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, effect, inject, input, signal, viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AgoPipe, LiveChannel, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PopoverComponent, Tone } from '@attome/base/ui';
import { WebPushService } from '../services/web-push.service';
import {
  EMPTY, Observable, catchError, distinctUntilChanged, fromEvent, map, of, repeat, startWith, switchMap, tap, timer,
} from 'rxjs';

export interface XrmNotif {
  id:        string;
  title:     string;
  message:   string;
  type:      number;   // 0=info 1=success 2=warning 3=error
  isRead:    boolean;
  timestamp: number;   // unix epoch seconds
  route?:    string;
}

/**
 * J11-T2: notifications of one kind about one record, shown as one row: the
 * newest, with how many more there are.
 */
export interface NotifGroup {
  key:    string;
  latest: XrmNotif;
  items:  XrmNotif[];
  unread: number;
}

/**
 * Groups notifications by kind and record (the link they open), newest
 * first as the server sends them. One without a link stays on its own.
 */
export function groupNotifications(list: XrmNotif[]): NotifGroup[] {
  const groups: NotifGroup[] = [];
  const byKey = new Map<string, NotifGroup>();
  for (const n of list) {
    const key = n.route ? `${n.type}|${n.route}` : `one|${n.id}`;
    let group = byKey.get(key);
    if (!group) {
      group = { key, latest: n, items: [], unread: 0 };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(n);
    if (!n.isRead) group.unread += 1;
  }
  return groups;
}

/** The steady-state poll cadence while the tab is visible and the API is healthy. */
export const NOTIFICATION_POLL_MS = 30_000;

/** The longest gap the failure backoff grows to (T7-4). */
export const NOTIFICATION_POLL_MAX_BACKOFF_MS = 300_000;

/**
 * The delay before the next poll, given how many polls in a row have failed.
 * Doubles per consecutive failure from the steady-state cadence — 30 s, 60 s,
 * 120 s, 240 s — and caps at {@link NOTIFICATION_POLL_MAX_BACKOFF_MS}, so a
 * backend outage sees one request every five minutes per open tab rather than
 * every thirty seconds. A single success resets the count.
 */
export function notificationPollDelay(consecutiveFailures: number): number {
  return Math.min(NOTIFICATION_POLL_MS * 2 ** consecutiveFailures, NOTIFICATION_POLL_MAX_BACKOFF_MS);
}

/**
 * Whether the document is currently visible, as a stream: emits the current
 * state on subscribe, then again on every change, deduplicated. Feed it into
 * `switchMap` to run a polling loop only while the user can actually see the
 * result — a background tab issuing requests it will never render is pure
 * load on the API (T7-4).
 *
 * This is the canonical copy; `ProfilerComponent` keeps a private duplicate
 * because it lives in a different ng-packagr entry point and this component is
 * not on `@attome/xrm/shell`'s barrel (importing the barrel to reach it would
 * pull the whole shell into the profiler chunk, D-314). If a third caller
 * appears, lift this into `@attome/base`.
 */
export function pageVisible$(doc: Document): Observable<boolean> {
  return fromEvent(doc, 'visibilitychange').pipe(
    startWith(null),
    map(() => doc.visibilityState === 'visible'),
    distinctUntilChanged(),
  );
}

/** How each kind of notification looks (`XrmNotif.type`). */
const KINDS: readonly { icon: string; tone: Tone }[] = [
  { icon: 'las la-info-circle', tone: 'info' },
  { icon: 'las la-check-circle', tone: 'good' },
  { icon: 'las la-exclamation-triangle', tone: 'warning' },
  { icon: 'las la-times-circle', tone: 'danger' },
];

/**
 * The bell with the unread count, and the notifications it opens. It stands
 * in the top bar, on a phone in the bottom bar (`inBar`).
 *
 * Polling (T7-4) runs only while the page is visible: hiding the tab ends the
 * loop and cancels an open request, showing it again asks at once. Failures
 * in a row wait longer each time (`notificationPollDelay`); one success
 * brings the steady pace back.
 */
@Component({
  selector:   'attome-notification-bell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MessageComponent, PopoverComponent, TranslatePipe],
  styleUrls: ['./notification-bell.component.css'],
  templateUrl: './notification-bell.component.html',
})
export class NotificationBellComponent implements OnInit {
  private readonly sdk        = inject(SdkService);
  private readonly router     = inject(Router);
  private readonly document   = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly live       = inject(LiveChannel);
  /** B19-T2: browser push and the installed app's badge. */
  readonly push               = inject(WebPushService);
  readonly pushMessage        = signal<string | null>(null);
  private readonly panel      = viewChild.required(PopoverComponent);

  /** Whether it stands in the phone's bottom bar, with its name under it. */
  readonly inBar = input(false);

  readonly notifications = signal<XrmNotif[]>([]);
  readonly unreadCount   = signal(0);
  /** J11-T2: the notifications by kind and record. */
  readonly groups        = computed(() => groupNotifications(this.notifications()));

  constructor() {
    // B19-T2: the installed app's icon shows the unread count.
    effect(() => this.push.setBadge(this.unreadCount()));
    this.push.watchClicks();
  }

  /** B19-T2: turns browser notifications on or off for this browser. */
  async togglePush(): Promise<void> {
    this.pushMessage.set(null);
    try {
      if (this.push.enabled()) {
        await this.push.disable();
      } else {
        this.pushMessage.set(await this.push.enable() ? 'webPush.on' : 'webPush.refused');
      }
    } catch {
      this.pushMessage.set('webPush.refused');
    }
  }

  /** Polls that failed since the last success; drives `notificationPollDelay`. */
  private consecutiveFailures = 0;

  ngOnInit(): void {
    // J11-T1: a change to the inbox arrives on the live channel and refreshes
    // the bell at once; the poll below stays as the fallback.
    this.live.connect();
    this.live.notifications.pipe(
      switchMap(() => this.pollOnce()),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
    pageVisible$(this.document).pipe(
      // `switchMap`: going hidden unsubscribes the running loop, which also
      // aborts an in-flight request; going visible starts a fresh loop whose
      // first poll is immediate.
      switchMap(visible => visible ? this.pollLoop() : EMPTY),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  /**
   * Poll once, then keep re-polling after a delay chosen at each completion —
   * so a failure lengthens the *next* gap and a success shortens it back.
   */
  private pollLoop(): Observable<void> {
    return this.pollOnce().pipe(
      repeat({ delay: () => timer(notificationPollDelay(this.consecutiveFailures)) }),
    );
  }

  /** One poll that always completes, recording success or failure for the backoff. */
  private pollOnce(): Observable<void> {
    return this.sdk.post<{ notifications: XrmNotif[]; unread_count: number }>(
      '/api/v1/notification/poll', { body: {} }, { background: true },
    ).pipe(
      tap(res => {
        this.notifications.set(res.notifications ?? []);
        this.unreadCount.set(res.unread_count ?? 0);
        this.consecutiveFailures = 0;
      }),
      map(() => undefined),
      // A failed poll is not user-actionable (the bell simply keeps showing
      // what it last knew), so it is absorbed here — it must not error the
      // loop out, only push the next attempt further away.
      catchError(() => {
        this.consecutiveFailures += 1;
        return of(undefined);
      }),
    );
  }

  /** J11-T2: opening a group reads every notification in it and follows its link. */
  onGroupClick(group: NotifGroup): void {
    this.readGroup(group);
    if (!group.latest.route) return;
    this.panel().close();
    void this.router.navigateByUrl(group.latest.route);
  }

  readGroup(group: NotifGroup): void {
    const unread = group.items.filter(n => !n.isRead).map(n => n.id);
    if (unread.length === 0) return;
    const ids = new Set(unread);
    this.notifications.update(list => list.map(n => ids.has(n.id) ? { ...n, isRead: true } : n));
    this.unreadCount.update(c => Math.max(0, c - unread.length));
    for (const id of unread) this.sdk.post('/api/v1/notification/read', { body: { id } }).subscribe();
  }

  clearAll(): void {
    this.notifications.update(list => list.map(n => ({ ...n, isRead: true })));
    this.unreadCount.set(0);
    this.sdk.post('/api/v1/notification/clear', { body: {} }).subscribe();
  }

  kind(type: number): { icon: string; tone: Tone } {
    return KINDS[type] ?? KINDS[0];
  }
}
