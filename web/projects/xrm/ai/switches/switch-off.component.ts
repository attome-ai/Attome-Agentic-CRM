import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { SdkService, TranslatePipe, compareText } from '@attome/base';
import { ComboComponent, type ComboOption, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { actionWords } from '@attome/xrm/core/shipped-names';

import type { ActionSummary } from '../services/ai-actions.service';
import { SwitchWords } from './switch-words';

/** What is to be switched off, and why. */
export interface SwitchedOff {
  kind: 'agent' | 'tool';
  key: string;
  reason: string | null;
}

/** Asks what to switch off (unless `what` says it) and why. */
@Component({
  selector: 'xrm-ai-switch-off',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, TranslatePipe],
  providers: [SwitchWords],
  template: `
    <base-modal [open]="true" testId="switch-off" [heading]="what() ? ('aiSwitches.askOff' | translate: { what: what() }) : ('aiSwitches.new' | translate)" [lead]="'aiSwitches.askOffText' | translate" (closed)="closed.emit()">
      <form id="ai-switch-off" class="field-stack" (submit)="$event.preventDefault(); confirm()">
        @if (!what()) {
          <fieldset class="choice-cards">
            <legend>{{ 'aiSwitches.kind' | translate }}</legend>
            @for (one of kinds; track one) {
              <label><input type="radio" name="kind" [value]="one" [checked]="kind() === one" (change)="choose(one)" /><strong>{{ 'aiSwitches.kinds.' + one | translate }}</strong></label>
            }
          </fieldset>
          <div class="field">
            <label for="switch-key">{{ 'aiSwitches.which' | translate }}</label>
            <base-combo inputId="switch-key" testId="switch-key" required [options]="options()" [(value)]="key" />
          </div>
        }
        <label class="field"><span>{{ 'aiSwitches.reason' | translate }}</span><textarea rows="2" maxlength="500" data-reason [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea></label>
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="ai-switch-off" class="btn btn-danger-fill" data-confirm [disabled]="busy() || (!what() && !key())">{{ 'aiSwitches.turnOff' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class SwitchOffComponent {
  private readonly sdk = inject(SdkService);
  private readonly words = inject(SwitchWords);

  /** The name of what is switched off, where the page knows it. */
  readonly what = input<string>();
  readonly busy = input(false);
  readonly confirmed = output<SwitchedOff>();
  readonly closed = output<void>();

  protected readonly kinds = ['tool', 'agent'] as const;
  protected readonly kind = signal<'agent' | 'tool'>('tool');
  protected readonly key = signal<string | null>(null);
  protected readonly reason = signal('');
  private readonly actions = answerTo(() => (this.what() ? null : true), () => this.sdk.get<{ items: ActionSummary[] }>('/api/v1/actions'));
  protected readonly options = computed<ComboOption[]>(() => {
    if (this.kind() === 'agent') return this.words.agents.options();
    return (this.actions.value()?.items ?? []).map(({ id }) => ({ value: id, label: actionWords(id) })).sort((a, b) => compareText(a.label, b.label));
  });

  protected choose(kind: 'agent' | 'tool'): void {
    this.kind.set(kind);
    this.key.set(null);
  }

  protected confirm(): void { this.confirmed.emit({ kind: this.kind(), key: this.key() ?? '', reason: this.reason().trim() || null }); }
}
