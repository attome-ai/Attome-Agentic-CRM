import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { ModalComponent, type ComboOption } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { firstValueFrom, from, of } from 'rxjs';
import { catchError, map, mergeMap, toArray } from 'rxjs/operators';
import { AssignOutcome, Principal, PrincipalKind, reassignBody, summarizeAssign } from './record-access';
import { RecordSharingService } from './record-sharing.service';

/** Records handed over at the same time. */
const AT_ONCE = 4;

/**
 * Gives one record or several a new owner: a person or a team. Each record is
 * handed over by itself, so some may succeed while others are refused; the
 * dialog then says which and why. Who may do this is decided by the server.
 */
@Component({
  selector: 'xrm-assign-records',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, RecordNameComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-modal [open]="open()" [heading]="'recordAccess.assignTitle' | translate: { count: recordIds().length }"
                [lead]="'recordAccess.assignLead' | translate" testId="record-assign-dialog" (closed)="close()">
      @if (summary(); as result) {
        <p class="notice" role="status" data-testid="record-assign-summary" [attr.data-tone]="result.failed.length ? 'warning' : 'good'">
          <i [class]="result.failed.length ? 'las la-exclamation-circle' : 'las la-check-circle'" aria-hidden="true"></i>
          <span>{{ 'recordAccess.assigned' | translate: { count: result.succeeded } }}
            @if (result.failed.length) { {{ 'recordAccess.notAssigned' | translate: { count: result.failed.length } }} }
          </span>
        </p>
        @if (result.failed.length) {
          <ul class="row-list">
            @for (failure of result.failed; track failure.recordId) {
              <li><div class="row-text"><xrm-record-name [entity]="entity()" [id]="failure.recordId" /><span class="row-note">{{ failure.error }}</span></div></li>
            }
          </ul>
        }
      } @else {
        <div class="field-stack">
          <div class="seg" role="radiogroup" [attr.aria-label]="'recordAccess.newOwner' | translate">
            @for (choice of kinds; track choice) {
              <button type="button" role="radio" [attr.data-kind]="choice" [attr.aria-checked]="kind() === choice" (click)="choose(choice)">
                {{ 'recordAccess.' + choice | translate }}
              </button>
            }
          </div>
          <div class="field">
            <label for="assign-to">{{ 'recordAccess.newOwner' | translate }}</label>
            <xrm-record-picker inputId="assign-to" testId="record-assign-to" required [entity]="kind() === 'user' ? person : 'team'"
                               [value]="owner()?.id ?? null" (chosen)="pick($event)" />
          </div>
        </div>
      }
      <ng-container modalActions>
        @if (summary()) {
          <button type="button" class="btn-primary" (click)="close()">{{ 'ui.close' | translate }}</button>
        } @else {
          <button type="button" class="btn" [disabled]="busy()" (click)="close()">{{ 'work.keep' | translate }}</button>
          <button type="button" class="btn-primary" data-testid="record-assign-apply" [disabled]="busy() || !owner()" (click)="assign()">
            {{ 'recordAccess.assign' | translate }}
          </button>
        }
      </ng-container>
    </base-modal>
  `,
})
export class AssignRecordsComponent {
  private readonly sharing = inject(RecordSharingService);
  private readonly lang = inject(LangService);
  readonly person = PERSON;
  readonly kinds: readonly PrincipalKind[] = ['user', 'team'];

  readonly open = input(false);
  readonly entity = input.required<string>();
  readonly recordIds = input.required<readonly string[]>();
  /** Whether a record was handed over. */
  readonly closed = output<boolean>();

  readonly kind = signal<PrincipalKind>('user');
  readonly owner = signal<Principal | null>(null);
  readonly busy = signal(false);
  readonly summary = signal<{ succeeded: number; failed: AssignOutcome[] } | null>(null);
  private readonly changed = computed(() => (this.summary()?.succeeded ?? 0) > 0);

  choose(kind: PrincipalKind): void {
    this.kind.set(kind);
    this.owner.set(null);
  }

  /** The route finds a person by address and a team by name. */
  pick(option: ComboOption | null): void {
    this.owner.set(option && { kind: this.kind(), id: option.value, label: option.note || option.label });
  }

  close(): void {
    if (this.busy()) return;
    this.closed.emit(this.changed());
    this.summary.set(null);
    this.choose('user');
  }

  async assign(): Promise<void> {
    const owner = this.owner();
    if (!owner || this.busy()) return;
    this.busy.set(true);
    const outcomes = await firstValueFrom(from([...this.recordIds()]).pipe(
      mergeMap(recordId => this.sharing.reassignOwner(reassignBody(this.entity(), recordId, owner)).pipe(
        map((): AssignOutcome => ({ recordId, ok: true })),
        catchError((error: ApiError) => of<AssignOutcome>({ recordId, ok: false, error: this.lang.errorText(error) })),
      ), AT_ONCE),
      toArray(),
    ));
    this.summary.set(summarizeAssign(outcomes));
    this.busy.set(false);
  }
}
