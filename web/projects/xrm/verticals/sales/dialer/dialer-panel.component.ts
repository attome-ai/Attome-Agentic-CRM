import {
  ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { NativeService } from '@attome/base/native';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity';
import { catchError, of } from 'rxjs';

import { CallHandle, ClaimedMember, DialerService } from './dialer.service';

/** The outcomes an agent records (call_attempt.outcome). */
export const OUTCOMES = [
  'connected', 'no_answer', 'busy', 'wrong_number', 'voicemail_left', 'call_back_later', 'not_interested',
] as const;

export type DialerPhase = 'idle' | 'countdown' | 'calling' | 'done';

/** One step of the list's script (a D26 playbook's steps). */
export interface ScriptStep {
  title: string;
  guidance: string | null;
}

/** The record shown before the call: its name and what it is. Pure. */
export function previewLines(data: Record<string, unknown>): { name: string; detail: string | null } {
  const text = (k: string) => (typeof data[k] === 'string' && data[k] ? data[k] as string : null);
  return {
    name: text('full_name') ?? text('name') ?? text('topic') ?? text('email') ?? '',
    detail: [text('job_title'), text('company_name') ?? text('company')].filter(Boolean).join(' · ') || null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The power dialer (roadmap D21-T11): takes the list's next member, shows
 * who they are, counts down (pausable) and rings the agent's phone then
 * theirs, then records the outcome and moves to the next. Skip passes a
 * member over with a reason. A recorded voicemail can be left when the list
 * allows it. The list's script, when it names a playbook, shows its steps.
 * Nothing dials without the agent having started the list. Phone numbers stay
 * left to right in Arabic.
 *
 * D21-T12: in the phone app (the B17 shell) the call goes through the
 * phone's own dialer (a `tel:` link) instead of ringing through the
 * deployment's telephony, and when the app comes back to the foreground it
 * asks for the call's outcome; the duration is the time away.
 */
@Component({
  selector: 'xrm-sales-dialer-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  templateUrl: './dialer-panel.component.html',
  styles: `
    .who { display: grid; gap: .25rem; }
    .who > * { margin: 0; }
    .dp-phone { font-size: var(--text-section); font-variant-numeric: tabular-nums; }
    .count { margin: 0; font-size: var(--text-title); font-variant-numeric: tabular-nums; }
    .says { display: grid; gap: .75rem; margin: 0; padding-inline-start: 1.25rem; }
    .says p { margin: 0; }
  `,
})
export class DialerPanelComponent {
  private readonly dialer = inject(DialerService);
  private readonly entities = inject(EntityService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  protected readonly native = inject(NativeService);

  /** The call list (route parameter). */
  readonly id = input.required<string>();

  readonly outcomes = OUTCOMES;
  readonly listName = signal('');
  readonly countdownSeconds = signal(10);
  readonly voicemailEnabled = signal(false);
  readonly script = signal<ScriptStep[]>([]);
  readonly phase = signal<DialerPhase>('idle');
  readonly member = signal<ClaimedMember | null>(null);
  readonly memberData = signal<Record<string, unknown>>({});
  readonly remaining = signal(0);
  readonly paused = signal(false);
  readonly call = signal<CallHandle | null>(null);
  readonly voicemailUrl = signal('');
  readonly voicemailDropped = signal(false);
  readonly busy = signal(false);
  /** Why the last step did not work. */
  readonly error = signal<string | null>(null);
  /** Why the list itself could not be read. */
  readonly failed = signal<string | null>(null);
  readonly preview = computed(() => previewLines(this.memberData()));
  /** D21-T12: back from the phone's dialer, waiting for the outcome. */
  readonly askOutcome = signal(false);
  /** D21-T12: a call is out in the phone's dialer. */
  private dialedOnPhone = false;

  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTimer());
    // D21-T12: back from the phone's dialer: ask how the call went.
    this.native.onResume().pipe(takeUntilDestroyed()).subscribe(() => {
      if (!this.dialedOnPhone || this.phase() !== 'calling') return;
      this.dialedOnPhone = false;
      this.askOutcome.set(true);
    });
    effect(() => {
      const id = this.id();
      untracked(() => this.loadList(id));
    });
  }

  protected seconds(count: number): string {
    return this.format.number(count, { style: 'unit', unit: 'second', unitDisplay: 'long' });
  }

  /** Takes the next member and starts its countdown. */
  next(): void {
    this.stopTimer();
    this.call.set(null);
    this.askOutcome.set(false);
    this.dialedOnPhone = false;
    this.voicemailDropped.set(false);
    this.error.set(null);
    this.busy.set(true);
    this.dialer.claim(this.id()).subscribe({
      next: result => {
        this.busy.set(false);
        const m = result.member ?? null;
        this.member.set(m);
        if (!m) {
          this.memberData.set({});
          this.phase.set('done');
          return;
        }
        this.entities.get(m.entity_name, m.record_id).pipe(catchError(() => of(null))).subscribe(r =>
          this.memberData.set((r?.data ?? {}) as Record<string, unknown>));
        this.startCountdown();
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  togglePause(): void {
    this.paused.update(p => !p);
  }

  dialNow(): void {
    this.stopTimer();
    this.dial();
  }

  /** Saves the outcome and moves on. */
  record(outcome: string): void {
    const m = this.member();
    if (!m) return;
    this.stopTimer();
    this.busy.set(true);
    this.dialer.outcome(m.member_id, {
      outcome,
      activity_id: this.call()?.activity_id ?? null,
      duration_seconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : null,
      voicemail_dropped: this.voicemailDropped(),
    }).subscribe({
      next: () => this.next(),
      error: (e: ApiError) => this.fail(e),
    });
  }

  /** Passes over the member; the list keeps the reason, so it is asked for. Nobody is called meanwhile. */
  async skip(): Promise<void> {
    const m = this.member();
    if (!m) return;
    const waited = this.paused();
    this.paused.set(true);
    const reason = (await this.dialogs.prompt({
      title: this.lang.translate('salesDialer.skipAsk', { name: this.preview().name || this.lang.translate('names.unnamed') }),
      label: this.lang.translate('salesDialer.skipReason'), confirmText: this.lang.translate('salesDialer.skipGo'),
    }))?.trim();
    if (!reason) { this.paused.set(waited); return; }
    this.stopTimer();
    this.busy.set(true);
    this.dialer.skip(m.member_id, reason).subscribe({
      next: () => this.next(),
      error: (e: ApiError) => this.fail(e),
    });
  }

  dropVoicemail(): void {
    const call = this.call();
    const url = this.voicemailUrl().trim();
    if (!call || !url) return;
    this.busy.set(true);
    this.dialer.voicemail(this.id(), call.call_id, url).subscribe({
      next: () => {
        this.voicemailDropped.set(true);
        this.record('voicemail_left');
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private startCountdown(): void {
    this.phase.set('countdown');
    this.paused.set(false);
    this.remaining.set(Math.max(0, this.countdownSeconds()));
    if (this.remaining() === 0) {
      this.dial();
      return;
    }
    this.timer = setInterval(() => {
      if (this.paused()) return;
      const left = this.remaining() - 1;
      this.remaining.set(left);
      if (left <= 0) {
        this.stopTimer();
        this.dial();
      }
    }, 1000);
  }

  private dial(): void {
    const m = this.member();
    if (!m) return;
    this.phase.set('calling');
    if (!m.phone) return;
    this.startedAt = Date.now();
    if (this.native.isNative()) {
      // D21-T12: the phone places the call; no telephony call is started.
      this.dialedOnPhone = true;
      this.native.openTel(m.phone);
      return;
    }
    this.dialer.dial(this.id(), { to: m.phone, entity_name: m.entity_name, record_id: m.record_id }).subscribe({
      next: handle => this.call.set(handle),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private fail(e: ApiError): void {
    this.busy.set(false);
    this.error.set(this.lang.errorText(e));
  }

  loadList(id: string): void {
    this.failed.set(null);
    this.entities.get('call_list', id).subscribe({
      next: r => {
        const d = r.data as Record<string, unknown>;
        this.listName.set(String(d['name'] ?? ''));
        const seconds = Number(d['countdown_seconds']);
        this.countdownSeconds.set(Number.isFinite(seconds) && d['countdown_seconds'] != null ? seconds : 10);
        this.voicemailEnabled.set(d['voicemail_enabled'] === true);
        const script = typeof d['script_ref'] === 'string' ? d['script_ref'].trim() : '';
        if (UUID.test(script)) this.loadScript(script);
      },
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }

  private loadScript(playbook: string): void {
    this.entities.list('playbook_step', {
      filters: [{ field: 'playbook_ref', op: 'eq', value: playbook }],
      sorts: [{ field: 'step_order', dir: 'asc' }],
      limit: 50,
    }).pipe(catchError(() => of(null))).subscribe(res => this.script.set((res?.data ?? []).map(s => ({
      title: String(s.data['title'] ?? ''),
      guidance: typeof s.data['guidance'] === 'string' ? s.data['guidance'] : null,
    }))));
  }
}
