import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { type ComboOption, MessageComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import type { SavedReport } from './report';
import { type ReportShare, ReportsService } from './reports.service';

const KINDS = ['role', 'team'] as const;
const ACCESS = ['read', 'edit'] as const;

/** Which roles and teams find a report among theirs. It shows each of them only what they may see anyway. */
@Component({
  selector: 'xrm-share-report',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, OutcomeComponent, RecordNameComponent, RecordPickerComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" testId="share-report" [heading]="'reportBuilder.share.title' | translate: { name: report().name }" [lead]="'reportBuilder.share.lead' | translate" (closed)="closed.emit()">
      <form id="share-report-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <base-outcome [work]="work" />
        @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
        @else if (shares(); as all) {
          @if (all.length) {
            <ul class="row-list">
              @for (one of all; track one.principal_type + one.principal_id) {
                <li [attr.data-share]="one.principal_id">
                  <div class="row-text"><xrm-record-name [entity]="one.principal_type" [id]="one.principal_id" /><span class="row-note">{{ 'reportBuilder.share.' + one.principal_type | translate }}</span></div>
                  <select [attr.aria-label]="'reportBuilder.youCan' | translate" (change)="allow(one, $any($event.target).value)">
                    @for (access of may; track access) { <option [value]="access" [selected]="access === one.access">{{ 'reportBuilder.access.' + access | translate }}</option> }
                  </select>
                  <button type="button" class="icon-btn icon-btn-small" [attr.aria-label]="'reportBuilder.share.stop' | translate" (click)="stop(one)"><i class="las la-times" aria-hidden="true"></i></button>
                </li>
              }
            </ul>
          } @else { <p class="muted">{{ 'reportBuilder.share.nobody' | translate }}</p> }
          <!-- Fresh boxes after each one that was added. -->
          @for (turn of [added()]; track turn) {
            <div class="form-row-2">
              @for (kind of kinds; track kind) {
                <div class="field"><label [for]="'share-' + kind">{{ 'reportBuilder.share.add_' + kind | translate }}</label>
                  <xrm-record-picker [entity]="kind" [inputId]="'share-' + kind" [testId]="'share-' + kind" (chosen)="add(kind, $event)" /></div>
              }
            </div>
          }
        } @else { <base-message kind="loading" /> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="share-report-form" class="btn btn-primary" data-share-save [disabled]="work.busy() || !changed()">{{ 'reportBuilder.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
  styles: 'li > select { inline-size: auto; }',
})
export class ShareReportComponent {
  private readonly reports = inject(ReportsService);
  private readonly lang = inject(LangService);

  readonly report = input.required<SavedReport>();
  readonly closed = output<void>();
  readonly saved = output<string>();

  protected readonly kinds = KINDS;
  protected readonly may = ACCESS;
  protected readonly work = pageWork();
  protected readonly turn = signal(0);
  protected readonly added = signal(0);
  protected readonly found = answerTo(() => ({ id: this.report().id, turn: this.turn() }), ({ id }) => this.reports.shares(id));
  protected readonly shares = linkedSignal<readonly ReportShare[] | null>(() => this.found.value() ?? null);
  protected readonly changed = computed(() => !!this.shares() && this.shares() !== this.found.value());

  protected add(principal_type: ReportShare['principal_type'], option: ComboOption | null): void {
    const all = this.shares();
    if (!all || !option) return;
    if (!all.some(one => one.principal_id === option.value)) this.shares.set([...all, { principal_type, principal_id: option.value, access: 'read' }]);
    this.added.update(turn => turn + 1);
  }

  protected allow(share: ReportShare, access: ReportShare['access']): void { this.shares.set((this.shares() ?? []).map(one => (one === share ? { ...one, access } : one))); }
  protected stop(share: ReportShare): void { this.shares.set((this.shares() ?? []).filter(one => one !== share)); }

  protected async save(): Promise<void> {
    const shares = this.shares();
    if (shares && await this.work.run(this.reports.share(this.report().id, shares))) this.saved.emit(this.lang.translate(shares.length ? 'reportBuilder.share.done' : 'reportBuilder.share.none'));
  }
}
