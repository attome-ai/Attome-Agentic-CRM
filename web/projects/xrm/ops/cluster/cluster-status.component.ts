import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';

/** `attome_ops::status::ClusterMember`. */
export interface ClusterMember {
  name: string;
  role: string;
  state: string | null;
  lag_bytes: number | null;
  timeline: number | null;
}

/** `attome_ops::status::FailoverEvent`. */
export interface FailoverEvent {
  id: string;
  kind: string;
  old_leader: string | null;
  new_leader: string;
  timeline: number | null;
  started_at: string;
  ended_at: string | null;
  duration_ms: number | null;
  writes_lost: number | null;
  cause: string | null;
}

/** `attome_ops::status::ClusterStatus` (`GET /api/v1/ops/cluster`). */
export interface ClusterStatus {
  mode: 'single' | 'ha';
  leader: string | null;
  members: ClusterMember[];
  synchronous_standby: string | null;
  last_failover: FailoverEvent | null;
}

interface FailoverPage { items: FailoverEvent[]; total: number }

export const REASON_MIN = 10;
export const REASON_MAX = 500;
const PAGE_SIZE = 20;

/** Whether a switchover's reason is long enough and not too long. */
export function reasonOk(reason: string): boolean {
  const n = reason.trim().length;
  return n >= REASON_MIN && n <= REASON_MAX;
}

/** A member's state from Patroni, where the page has words for it. */
const RUNS = new Set(['running', 'streaming']);
const MOVES = new Set(['starting', 'stopping', 'restarting', 'creating_replica', 'in_archive_recovery']);

/**
 * AB2-T11: the database servers and which of them leads, and every time
 * another one took over. A single server has nothing to show here. Whoever
 * holds `ops.cluster.switchover` can ask to hand the lead over; a second
 * person has to approve it.
 */
@Component({
  selector: 'attome-ops-cluster-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'ops.cluster.title' | translate" [lead]="'ops.cluster.lead' | translate">
        @if (maySwitch() && cluster.value()?.mode === 'ha') {
          <button type="button" class="btn btn-primary" data-testid="oc-request" (click)="ask()">{{ 'ops.cluster.request' | translate }}</button>
        }
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }

      @if (cluster.value()?.mode === 'single') {
        <div class="table-wrap" data-testid="oc-single">
          <base-message kind="empty" icon="las la-server" [heading]="'ops.cluster.single' | translate" [text]="'ops.cluster.singleText' | translate" />
        </div>
      } @else {
        <base-data-table rowKey="name" testId="oc-members" sort="name" [columns]="members()" [rows]="cluster.value()?.members" [error]="cluster.error()"
                         [label]="'ops.cluster.servers' | translate" [emptyHeading]="'ops.cluster.noServers' | translate" (retry)="reload()" />
      }

      @if (cluster.value()?.mode === 'ha' || failovers.value()?.total) {
        <h2>{{ 'ops.cluster.history' | translate }}</h2>
        <base-data-table testId="oc-history" [columns]="history()" [rows]="failovers.value()?.items" [error]="failovers.error()"
                         [total]="failovers.value()?.total ?? 0" [at]="page()" [pageSize]="pageSize" (turned)="page.set($event)"
                         [label]="'ops.cluster.history' | translate" [emptyHeading]="'ops.cluster.noHistory' | translate" (retry)="reload()" />
      }

      <base-modal testId="oc-dialog" [open]="asking()" [heading]="'ops.cluster.request' | translate" [lead]="'ops.cluster.requestText' | translate" (closed)="asking.set(false)">
        <form id="switchover-form" class="field-stack" (submit)="$event.preventDefault(); submit()">
          <label class="field"><span>{{ 'ops.cluster.candidate' | translate }}</span>
            <select data-testid="oc-candidate" (change)="candidate.set($any($event.target).value)">
              <option value="">{{ 'ops.cluster.anyCandidate' | translate }}</option>
              @for (member of standbys(); track member.name) { <option [value]="member.name" [selected]="member.name === candidate()">{{ member.name }}</option> }
            </select></label>
          <label class="field"><span>{{ 'ops.cluster.reason' | translate }}</span>
            <textarea rows="3" dir="auto" required data-testid="oc-reason" [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea>
            <span class="hint">{{ 'ops.cluster.reasonLength' | translate: { min: format.number(min), max: format.number(max) } }}</span></label>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert" data-testid="oc-form-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="asking.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="switchover-form" class="btn btn-primary" data-testid="oc-submit" [disabled]="busy()">{{ 'ops.cluster.submit' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
})
export class ClusterStatusComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly min = REASON_MIN;
  protected readonly max = REASON_MAX;
  private readonly turn = signal(0);
  protected readonly page = signal(1);
  protected readonly cluster = answerTo(() => this.turn() + 1, () => this.sdk.get<ClusterStatus>('/api/v1/ops/cluster'));
  protected readonly failovers = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) =>
    this.sdk.get<FailoverPage>('/api/v1/ops/failovers', { query: { page: String(page), page_size: String(PAGE_SIZE) } }));
  protected readonly standbys = computed(() => this.cluster.value()?.members.filter(member => member.role !== 'leader') ?? []);

  protected readonly maySwitch = signal(false);
  protected readonly asking = signal(false);
  protected readonly candidate = signal('');
  protected readonly reason = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly members = computed<DataColumn<ClusterMember>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.cluster.${key}`);
    return [
      { key: 'name', label: say('member'), kind: 'code' },
      { key: 'role', label: say('role'), value: member => this.words('roles', member.role) },
      { key: 'state', label: say('state'), kind: 'status', value: member => member.state && this.words('states', member.state),
        tone: member => this.toneOf(member.state) },
      { key: 'lag_bytes', label: say('behind'), kind: 'number', written: member => this.format.bytes(member.lag_bytes) },
    ];
  });

  protected readonly history = computed<DataColumn<FailoverEvent>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.cluster.${key}`);
    return [
      { key: 'started_at', label: say('when'), kind: 'moment' },
      { key: 'kind', label: say('what'), value: event => this.words('kind', event.kind), note: event => event.cause },
      { key: 'old_leader', label: say('from'), kind: 'code', wideOnly: true },
      { key: 'new_leader', label: say('to'), kind: 'code' },
      { key: 'duration_ms', label: say('took'), kind: 'number', written: event => this.format.number((event.duration_ms ?? 0) / 1000, { style: 'unit', unit: 'second', unitDisplay: 'long', maximumFractionDigits: 1 }) },
      { key: 'writes_lost', label: say('lost'), kind: 'number' },
    ];
  });

  constructor() {
    const access = inject(AccessService);
    access.ready().subscribe(() => this.maySwitch.set(access.hasPrivilege('ops.cluster.switchover')));
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected ask(): void {
    this.reason.set('');
    this.candidate.set('');
    this.failed.set(null);
    this.done.set(null);
    this.asking.set(true);
  }

  protected submit(): void {
    if (!reasonOk(this.reason())) {
      this.failed.set(this.lang.translate('ops.cluster.reasonLength', { min: this.format.number(REASON_MIN), max: this.format.number(REASON_MAX) }));
      return;
    }
    this.busy.set(true);
    this.failed.set(null);
    const body = { reason: this.reason().trim(), candidate: this.candidate() || undefined };
    this.sdk.post<{ approval_id: string }>('/api/v1/ops/cluster/switchover', { body }).subscribe({
      next: () => {
        this.busy.set(false);
        this.asking.set(false);
        this.done.set(this.lang.translate('ops.cluster.requested'));
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private words(group: string, code: string): string {
    const key = `ops.cluster.${group}.${code.replaceAll(' ', '_')}`;
    const words = this.lang.translate(key);
    return words === key ? code : words;
  }

  private toneOf(state: string | null) {
    const code = (state ?? '').replaceAll(' ', '_');
    return RUNS.has(code) ? 'good' : MOVES.has(code) ? 'info' : state ? 'danger' : 'neutral';
  }
}
