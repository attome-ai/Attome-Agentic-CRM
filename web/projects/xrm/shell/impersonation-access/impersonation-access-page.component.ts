import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';

/** One session about me (`GET /api/v1/me/impersonation-sessions`). */
export interface SessionAboutMe {
  id: string;
  actor_id: string;
  mode: string;
  reason: string;
  started_at: string;
  expires_at: string;
  ended_at?: string | null;
}

/** One consent (`GET /api/v1/me/impersonation-consents`). */
export interface MyConsent {
  id: string;
  actor_id: string;
  granted_at: string;
  expires_at: string;
  revoked_at?: string | null;
}

const CONSENTS = '/api/v1/me/impersonation-consents';

/**
 * Q13-T2 — who has seen or acted as me, and who may act as me: every
 * view-as or act-as session about the signed-in person, and their consents,
 * which they give one administrator for up to 72 hours and
 * withdraw at any time.
 */
@Component({
  selector: 'xrm-impersonation-access-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RecordNameComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe],
  templateUrl: './impersonation-access-page.component.html',
})
export class ImpersonationAccessPageComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  private readonly names = inject(RecordNames);

  /** Null while they are fetched. */
  readonly sessions = signal<SessionAboutMe[] | null>(null);
  readonly sessionsError = signal<string | null>(null);
  readonly consents = signal<MyConsent[] | null>(null);
  readonly consentsError = signal<string | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  readonly person = signal<string | null>(null);
  readonly hours = signal(4);
  readonly canAllow = computed(() => !!this.person() && this.hours() >= 1 && this.hours() <= 72);

  readonly consentColumns = computed<DataColumn<MyConsent>[]>(() => [
    { key: 'actor_id', label: this.lang.translate('impersonationAccess.admin'), value: c => this.nameOf(c.actor_id) },
    { key: 'state', label: this.lang.translate('impersonationAccess.state'), kind: 'status', value: c => this.stateOf(c) },
    { key: 'expires_at', label: this.lang.translate('impersonationAccess.until'), kind: 'moment' },
  ]);
  readonly sessionColumns = computed<DataColumn<SessionAboutMe>[]>(() => [
    { key: 'actor_id', label: this.lang.translate('impersonationAccess.admin'), value: s => this.nameOf(s.actor_id) },
    { key: 'mode', label: this.lang.translate('impersonationAccess.mode'), value: s => this.lang.translate(`impersonationAccess.mode_${s.mode}`) },
    { key: 'reason', label: this.lang.translate('impersonationAccess.reason') },
    { key: 'started_at', label: this.lang.translate('impersonationAccess.started'), kind: 'moment' },
  ]);

  ngOnInit(): void {
    this.loadConsents();
    this.loadSessions();
  }

  loadSessions(): void {
    this.sessionsError.set(null);
    this.sdk.getAllPages<SessionAboutMe>('/api/v1/me/impersonation-sessions').subscribe({
      next: rows => this.sessions.set(rows),
      error: (e: ApiError) => this.sessionsError.set(this.lang.errorText(e)),
    });
  }

  loadConsents(): void {
    this.consentsError.set(null);
    this.sdk.getAllPages<MyConsent>(CONSENTS).subscribe({
      next: rows => this.consents.set(rows),
      error: (e: ApiError) => this.consentsError.set(this.lang.errorText(e)),
    });
  }

  stateOf(c: MyConsent): 'active' | 'withdrawn' | 'expired' {
    if (c.revoked_at) return 'withdrawn';
    return Date.parse(c.expires_at) > Date.now() ? 'active' : 'expired';
  }

  grant(): void {
    if (!this.canAllow()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<MyConsent>(CONSENTS, { body: { actor_id: this.person(), hours: this.hours() } }).subscribe({
      next: c => {
        this.busy.set(false);
        this.person.set(null);
        this.consents.update(list => [c, ...(list ?? [])]);
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  withdraw(c: MyConsent): void {
    this.busy.set(true);
    this.error.set(null);
    this.sdk.delete(`${CONSENTS}/${c.id}`).subscribe({
      next: () => {
        this.busy.set(false);
        this.consents.update(list => (list ?? []).map(x => x.id === c.id ? { ...x, revoked_at: new Date().toISOString() } : x));
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  private nameOf(id: string): string {
    return this.names.record(PERSON, id) ?? '';
  }
}
