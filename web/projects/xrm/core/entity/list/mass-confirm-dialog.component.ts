import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';

/** `attome_records::mass::MassKind`. */
export type MassKind = 'update' | 'delete' | 'reassign' | 'restore';

/** `attome_records::heavy_op::SizeEstimate`. */
export interface MassEstimate {
  exact_upto: number;
  exceeds: boolean;
  estimated_rows: number;
  estimated_seconds: number;
  path: 'inline' | 'background';
}

/** `attome_records::mass::MassRun`, as far as a list needs it. */
export interface MassRun {
  operation: { id: string; status: string; estimated_rows?: number | null; rows_done: number };
  estimate?: MassEstimate | null;
}

/**
 * The step before many records change at once (AA10-T8). It asks the server
 * how many of the chosen records the person may change and how long that
 * takes, and only then can they go on. The start names the number they were
 * shown, so the server refuses it when there are more by then.
 */
@Component({
  selector: 'xrm-mass-confirm-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal testId="mass-confirm" [open]="open()" [heading]="'massConfirm.title.' + kind() | translate" (closed)="close()">
      @if (error(); as text) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p>
      }
      @if (estimate(); as size) {
        <form id="mass-confirm" class="field-stack" (submit)="$event.preventDefault(); $event.stopPropagation(); start()">
          <p data-estimate-rows>{{ rows(size) }}</p>
          @if (size.path === 'background') {
            <p class="notice" data-background-note><i class="las la-info-circle" aria-hidden="true"></i>{{ 'massConfirm.background' | translate: { time: format.duration(size.estimated_seconds * 1000) } }}</p>
          }
          <label class="field">
            <span>{{ 'massConfirm.reason' | translate }}</span>
            <textarea rows="2" [value]="reason()" [disabled]="starting()" (input)="reason.set($any($event.target).value)"></textarea>
          </label>
        </form>
      } @else if (!error()) {
        <base-message kind="loading" [heading]="'massConfirm.estimating' | translate" [rows]="2" />
      }
      <ng-container modalActions>
        <button type="button" class="btn" [disabled]="starting()" (click)="close()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="mass-confirm" data-confirm [class]="kind() === 'delete' ? 'btn btn-danger-fill' : 'btn btn-primary'" [disabled]="!canStart()">
          {{ 'massConfirm.confirm.' + kind() | translate }}
        </button>
      </ng-container>
    </base-modal>
  `,
})
export class MassConfirmDialogComponent {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  protected readonly format = inject(LocalFormat);

  readonly open = input.required<boolean>();
  readonly entity = input.required<string>();
  readonly kind = input<MassKind>('delete');
  readonly recordIds = input.required<readonly string[]>();
  readonly payload = input<Record<string, unknown>>({});

  readonly closed = output<void>();
  /** It began: a small one is done by now, a large one runs on. */
  readonly started = output<MassRun>();

  readonly estimate = signal<MassEstimate | null>(null);
  readonly error = signal<string | null>(null);
  readonly starting = signal(false);
  readonly reason = signal('');
  protected readonly canStart = computed(() => !!this.estimate()?.estimated_rows && !this.starting());

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.ask());
    });
  }

  close(): void {
    if (!this.starting()) this.closed.emit();
  }

  start(): void {
    const estimate = this.estimate();
    if (!estimate || !this.canStart()) return;
    this.starting.set(true);
    this.error.set(null);
    const body = { ...this.question(), reason: this.reason().trim() || undefined, confirm_estimate_rows: estimate.estimated_rows };
    this.sdk.post<MassRun>(`/api/v1/${this.entity()}/mass`, { body }).subscribe({
      next: run => {
        this.starting.set(false);
        this.started.emit(run);
        this.closed.emit();
      },
      error: (e: ApiError) => {
        this.starting.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** How many it is about; and that some are left out, when the person may not change them all. */
  protected rows(size: MassEstimate): string {
    const count = size.estimated_rows;
    const all = this.recordIds().length;
    const values = { count, n: this.format.number(count), all: this.format.number(all) };
    return this.lang.translate(size.exceeds ? 'massConfirm.rowsAbout' : count < all ? 'massConfirm.rowsSome' : 'massConfirm.rowsExact', values);
  }

  private ask(): void {
    this.estimate.set(null);
    this.error.set(null);
    this.reason.set('');
    this.sdk.post<MassEstimate>(`/api/v1/${this.entity()}/mass/estimate`, { body: this.question() }).subscribe({
      next: estimate => this.estimate.set(estimate),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  private question() {
    return { kind: this.kind(), filter: { kind: 'compare', field: 'id', op: 'in', value: [...this.recordIds()] }, payload: this.payload() };
  }
}
