import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { SecurityAdminService } from '../security-admin.service';
import { type Who, WhoPickerComponent } from './who-picker.component';

/** Gives a record another owner. */
@Component({
  selector: 'xrm-hand-over',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe, WhoPickerComponent],
  template: `
    <base-modal testId="hand-over" [open]="true" [heading]="'recordShares.handOver' | translate" [lead]="'recordShares.handOverLead' | translate: { name: name() }" (closed)="closed.emit()">
      <form id="hand-over" class="field-stack" (submit)="$event.preventDefault(); save()"><xrm-who-picker [(who)]="who" /><base-outcome [work]="work" /></form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="hand-over" class="btn btn-primary" data-hand-over [disabled]="work.busy() || !who()">{{ 'recordShares.handOver' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class HandOverComponent {
  private readonly service = inject(SecurityAdminService);

  readonly entity = input.required<string>();
  readonly record = input.required<string>();
  readonly name = input('');
  readonly handed = output();
  readonly closed = output();

  protected readonly who = signal<Who | null>(null);
  protected readonly work = pageWork();

  protected async save(): Promise<void> {
    const who = this.who();
    if (who && await this.work.run(this.service.reassignOwner({ entity: this.entity(), record_id: this.record(), ...who }))) this.handed.emit();
  }
}
