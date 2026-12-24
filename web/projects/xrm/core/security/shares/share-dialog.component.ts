import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import type { Observable } from 'rxjs';

import { SecurityAdminService, type ShareCapability } from '../security-admin.service';
import { type Who, WhoPickerComponent } from './who-picker.component';

const MAY: readonly ShareCapability[] = ['view', 'action', 'deny'];

/** Lets one person or team at a record, or at every record of a type, or keeps them away from it. */
@Component({
  selector: 'xrm-share-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe, WhoPickerComponent],
  template: `
    <base-modal testId="share" [open]="true" [heading]="'recordShares.share' | translate" [lead]="lead()" (closed)="closed.emit()">
      <form id="share" class="field-stack" (submit)="$event.preventDefault(); save()">
        <xrm-who-picker [(who)]="who" />
        <fieldset class="choice-cards"><legend>{{ 'recordShares.may' | translate }}</legend>
          @for (one of choices; track one) {
            <label><input type="radio" name="share-may" [value]="one" [checked]="may() === one" (change)="may.set(one)" /><strong>{{ 'recordShares.capability.' + one | translate }}</strong><span class="hint">{{ 'recordShares.capabilityText.' + one | translate }}</span></label>
          }
        </fieldset>
        @if (!record()) { <p class="notice" data-tone="warning"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'recordShares.everyRecord' | translate }}</p> }
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="share" [class]="may() === 'deny' ? 'btn btn-danger-fill' : 'btn btn-primary'" data-share [disabled]="work.busy() || !who()">{{ (may() === 'deny' ? 'recordShares.keepAway' : 'recordShares.share') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class ShareDialogComponent {
  private readonly service = inject(SecurityAdminService);

  readonly entity = input.required<string>();
  /** One record; without it every record of the type. */
  readonly record = input<string | null>(null);
  readonly lead = input('');
  readonly shared = output();
  readonly closed = output();

  protected readonly choices = MAY;
  protected readonly may = signal<ShareCapability>('view');
  protected readonly who = signal<Who | null>(null);
  protected readonly work = pageWork();
  private readonly about = computed(() => ({ entity: this.entity(), capability: this.may() }));

  protected async save(): Promise<void> {
    const [who, record] = [this.who(), this.record()];
    if (!who) return;
    const request: Observable<unknown> = record
      ? this.service.createRecordShare({ ...this.about(), ...who, record_id: record })
      : this.service.createEntityDefaultShare({ ...this.about(), ...who });
    if (await this.work.run(request)) this.shared.emit();
  }
}
