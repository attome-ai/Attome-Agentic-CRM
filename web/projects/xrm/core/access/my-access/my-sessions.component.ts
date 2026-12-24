import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { AgoPipe, ApiError, LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, StatusComponent } from '@attome/base/ui';
import type { Observable } from 'rxjs';

/** One of the caller's own sessions (`GET /api/v1/auth/sessions`, Q8-T4). */
export interface MySession {
  id: string;
  device_label: string | null;
  user_agent: string | null;
  sign_in_method: string | null;
  client_kind: string;
  created_at: string;
  last_activity_at: string | null;
  is_current: boolean;
}

/** The sign-in methods with a name of their own. */
const METHODS = new Set(['password', 'passkey', 'google']);

interface SessionPage {
  items: MySession[];
  total: number;
  page: number;
  page_size: number;
}

/**
 * Q8-T9 step 1: the person's own sessions, with "this device" marked, and
 * ending one or every other. Ending the current session is not offered here:
 * that is signing out.
 */
@Component({
  selector: 'xrm-my-sessions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MessageComponent, MomentPipe, StatusComponent, TranslatePipe],
  templateUrl: './my-sessions.component.html',
})
export class MySessionsComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly sessions = signal<MySession[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.sdk.get<SessionPage>('/api/v1/auth/sessions', { query: { page_size: '200' } }).subscribe({
      next: (page) => {
        this.sessions.set(page.items);
        this.error.set(null);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  /** `chrome/windows` as "Chrome, Windows". */
  deviceName(label: string): string {
    return label.split('/').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(', ');
  }

  /** The text of how the person signed in there. */
  methodKey(method: string | null): string {
    return `mySessions.method.${METHODS.has(method ?? '') ? method : 'other'}`;
  }

  hasOthers(): boolean {
    return this.sessions().some((s) => !s.is_current);
  }

  end(session: MySession): void {
    this.run(this.sdk.delete(`/api/v1/auth/sessions/${encodeURIComponent(session.id)}`));
  }

  endOthers(): void {
    this.run(this.sdk.post<void>('/api/v1/auth/sessions/end-others', { body: {} }));
  }

  private run(call: Observable<void>): void {
    this.busy.set(true);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        this.load();
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.busy.set(false);
      },
    });
  }
}
