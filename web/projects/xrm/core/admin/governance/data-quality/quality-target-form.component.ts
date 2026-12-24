import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { firstValueFrom } from 'rxjs';

import { DataQualityService, type Dimension, PARTS, type QualityTarget, STANDARD } from './data-quality.service';
import { QualityWords } from './quality-words';

/** The form as somebody fills it in. */
interface Draft { threshold: string; solve: string; upToDate: string; each: boolean; weights: Partial<Record<Dimension, string>> }

function draftOf(target: QualityTarget | null): Draft {
  return {
    threshold: String(target?.threshold ?? STANDARD.threshold), solve: String(target?.issue_sla_days ?? STANDARD.solveDays), upToDate: String(target?.timeliness_days ?? ''),
    each: target?.record_scoring ?? false, weights: Object.fromEntries(PARTS.map(part => [part, String(target?.dimension_weights[part] ?? 1)])),
  };
}

/** What the data of one record type has to reach. */
@Component({
  selector: 'xrm-quality-target-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal side testId="target-form" [open]="true" [heading]="target() ? words.type(target()!.entity) : ('dataQuality.addTarget' | translate)" (closed)="closed.emit()">
      <form id="target-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (!target()) {
          <div class="field"><label for="target-type">{{ 'dataQuality.type' | translate }}</label>
            <xrm-type-picker required inputId="target-type" testId="target-type" [(value)]="entity" />
            @if (known()) { <span class="hint" data-known>{{ 'dataQuality.targetKnown' | translate }}</span> }</div>
        }
        @let now = draft();
        <label class="field"><span>{{ 'dataQuality.thresholdField' | translate }}</span>
          <input type="number" required min="0" max="100" step="any" data-threshold [value]="now.threshold" (input)="fill({ threshold: $any($event.target).value })" />
          <span class="hint">{{ 'dataQuality.thresholdHint' | translate }}</span></label>
        <label class="field"><span>{{ 'dataQuality.solveField' | translate }}</span>
          <input type="number" required min="1" step="1" data-solve [value]="now.solve" (input)="fill({ solve: $any($event.target).value })" /></label>
        <label class="field"><span>{{ 'dataQuality.upToDateField' | translate }}</span>
          <input type="number" min="1" step="1" data-up-to-date [value]="now.upToDate" (input)="fill({ upToDate: $any($event.target).value })" />
          <span class="hint">{{ 'dataQuality.upToDateHint' | translate }}</span></label>
        <label class="checkbox-row"><input type="checkbox" data-each [checked]="now.each" (change)="fill({ each: $any($event.target).checked })" />
          <span>{{ 'dataQuality.eachField' | translate }}<br /><span class="hint">{{ 'dataQuality.eachHint' | translate }}</span></span></label>
        <details><summary>{{ 'dataQuality.weights' | translate }}</summary>
          <p class="hint">{{ 'dataQuality.weightsHint' | translate }}</p>
          <div class="form-row-2">
            @for (part of parts; track part) {
              <label class="field"><span>{{ words.dimension(part) }}</span>
                <input type="number" required min="0" step="any" [attr.data-weight]="part" [value]="now.weights[part]" (input)="weigh(part, $any($event.target).value)" /></label>
            }
          </div>
        </details>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="target-form" class="btn btn-primary" data-target-save [disabled]="busy()">{{ 'dataQuality.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class QualityTargetFormComponent {
  private readonly service = inject(DataQualityService);
  protected readonly words = inject(QualityWords);

  /** The target to change; without it, one for another record type. */
  readonly target = input.required<QualityTarget | null>();
  /** The record type it starts with. */
  readonly type = input<string | null>(null);
  readonly targets = input<readonly QualityTarget[]>([]);
  readonly saved = output();
  readonly closed = output();

  protected readonly parts = PARTS;
  protected readonly entity = linkedSignal<string | null>(() => this.target()?.entity ?? this.type());
  /** The record type's target, if it has one already: then that one is changed. */
  protected readonly known = computed(() => this.target() ?? this.targets().find(one => one.entity === this.entity()) ?? null);
  protected readonly draft = linkedSignal(() => draftOf(this.known()));
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected fill(change: Partial<Draft>): void { this.draft.update(draft => ({ ...draft, ...change })); }
  protected weigh(part: Dimension, value: string): void { this.fill({ weights: { ...this.draft().weights, [part]: value } }); }

  protected async save(): Promise<void> {
    const [entity, draft] = [this.entity(), this.draft()];
    if (this.busy() || !entity) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.setTarget({
        entity, threshold: Number(draft.threshold), issue_sla_days: Number(draft.solve), timeliness_days: draft.upToDate ? Number(draft.upToDate) : null, record_scoring: draft.each,
        dimension_weights: Object.fromEntries(PARTS.filter(part => Number(draft.weights[part]) !== 1).map(part => [part, Number(draft.weights[part])])),
      }));
      this.saved.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error));
    } finally {
      this.busy.set(false);
    }
  }
}
