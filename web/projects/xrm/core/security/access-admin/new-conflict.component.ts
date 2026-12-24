import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { type ComboOption, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { SecurityAdminService } from '@attome/xrm/core/security';

import { type ConflictKind, ConflictSideComponent } from './conflict-side.component';

const MODES = ['refuse', 'approval'] as const;

/** A new rule: two things nobody should have together, and what happens when somebody would. */
@Component({
  selector: 'xrm-new-conflict',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConflictSideComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal side testId="new-conflict" [open]="true" [heading]="'roleConflicts.add' | translate" [lead]="'roleConflicts.addLead' | translate" (closed)="closed.emit()">
      <form id="new-conflict" class="field-stack" (submit)="$event.preventDefault(); save(reason.value)">
        <xrm-conflict-side side="left" [heading]="'roleConflicts.first' | translate" [choices]="choices()" [(kind)]="leftKind" [(ref)]="left" />
        <xrm-conflict-side side="right" [heading]="'roleConflicts.second' | translate" [choices]="choices()" [(kind)]="rightKind" [(ref)]="right" />
        @if (same()) { <p class="field-error" role="alert">{{ 'roleConflicts.sameTwice' | translate }}</p> }
        <fieldset class="choice-cards"><legend>{{ 'roleConflicts.mode' | translate }}</legend>
          @for (one of modes; track one) {
            <label><input type="radio" name="conflict-mode" [value]="one" [checked]="mode() === one" (change)="mode.set(one)" /><strong>{{ 'roleConflicts.modes.' + one | translate }}</strong><span class="hint">{{ 'roleConflicts.modeText.' + one | translate }}</span></label>
          }
        </fieldset>
        <label class="field"><span>{{ 'roleConflicts.reason' | translate }}</span><textarea #reason required rows="2" maxlength="1000" dir="auto" data-reason></textarea><span class="hint">{{ 'roleConflicts.reasonHint' | translate }}</span></label>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-conflict" class="btn btn-primary" data-create [disabled]="work.busy() || !left() || !right() || same()">{{ 'roleConflicts.create' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewConflictComponent {
  private readonly service = inject(SecurityAdminService);

  readonly choices = input.required<Readonly<Record<ConflictKind, ComboOption[]>>>();
  readonly made = output();
  readonly closed = output();

  protected readonly modes = MODES;
  protected readonly mode = signal<(typeof MODES)[number]>('refuse');
  protected readonly leftKind = signal<ConflictKind>('role');
  protected readonly rightKind = signal<ConflictKind>('role');
  protected readonly left = signal<string | null>(null);
  protected readonly right = signal<string | null>(null);
  protected readonly same = computed(() => !!this.left() && this.left() === this.right() && this.leftKind() === this.rightKind());
  protected readonly work = pageWork();

  protected async save(reason: string): Promise<void> {
    const [left_ref, right_ref] = [this.left(), this.right()];
    if (!left_ref || !right_ref || this.same() || !reason.trim()) return;
    const rule = { left_kind: this.leftKind(), left_ref, right_kind: this.rightKind(), right_ref, mode: this.mode(), reason: reason.trim() };
    if (await this.work.run(this.service.createConflictRule(rule))) this.made.emit();
  }
}
