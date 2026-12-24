import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Router } from '@angular/router';
import { ImpersonationService, TranslatePipe } from '@attome/base';
import { StepUpService } from '@attome/base/step-up';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';


/** Opens the product as somebody else sees it, or works in their name; the reason is kept with the session. */
@Component({
  selector: 'xrm-work-as',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="work-as" [open]="true" [heading]="words().heading | translate: { name: name() }" [lead]="words().lead | translate: { name: name() }" (closed)="closed.emit()">
      <form id="work-as" class="field-stack" (submit)="$event.preventDefault(); start(reason.value)">
        <label class="field"><span>{{ 'workAs.reason' | translate }}</span>
          <textarea #reason required rows="2" maxlength="500" dir="auto" data-reason></textarea><span class="hint">{{ 'workAs.reasonHint' | translate }}</span></label>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="work-as" class="btn btn-primary" data-start [disabled]="work.busy()">{{ 'workAs.start' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class WorkAsComponent {
  private readonly impersonation = inject(ImpersonationService);
  private readonly stepUp = inject(StepUpService);
  private readonly router = inject(Router);

  readonly person = input.required<string>();
  readonly name = input.required<string>();
  readonly mode = input.required<'view' | 'act'>();
  readonly closed = output();

  protected readonly words = computed(() => ({ heading: `workAs.${this.mode()}.title`, lead: `workAs.${this.mode()}.lead` }));
  protected readonly work = pageWork();

  protected async start(reason: string): Promise<void> {
    if (!reason.trim()) return;
    const started = await this.work.run(this.stepUp.run('impersonation', () => this.impersonation.start(this.person(), this.mode(), reason.trim(), this.name())));
    if (started) void this.router.navigateByUrl('/xrm');
  }
}
