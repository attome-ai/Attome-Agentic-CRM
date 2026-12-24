import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MenuComponent, ModalComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

import { DataQualityService, type ProblemState, WAITING } from './data-quality.service';
import { QualityWords } from './quality-words';

/**
 * What can be done about a data quality problem, behind the three dots of
 * its row. Leaving the data as it is needs a reason, asked for in a dialog.
 */
@Component({
  selector: 'xrm-problem-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, ModalComponent, TranslatePipe],
  template: `
    <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" testId="problem-menu" [label]="'ui.moreActions' | translate" [disabled]="busy()">
      @if (state() === 'open') { <button type="button" role="menuitem" data-start (click)="move('in_progress')">{{ 'dataQuality.act.start' | translate }}</button> }
      @if (waits()) {
        <button type="button" role="menuitem" data-fixed (click)="move('fixed')">{{ 'dataQuality.act.fixed' | translate }}</button>
        <button type="button" role="menuitem" data-accept (click)="begin()">{{ 'dataQuality.act.accept' | translate }}</button>
      } @else {
        <button type="button" role="menuitem" data-reopen (click)="move('open')">{{ 'dataQuality.act.reopen' | translate }}</button>
      }
      <ng-content />
    </base-menu>
    @if (accepting()) {
      <base-modal testId="problem-accept" [open]="true" [heading]="'dataQuality.accept.title' | translate" [lead]="what()" (closed)="accepting.set(false)">
        <form id="problem-accept-form" class="field-stack" (submit)="$event.preventDefault(); accept()">
          <label class="field"><span>{{ 'dataQuality.accept.why' | translate }}</span>
            <textarea required rows="3" maxlength="2000" data-reason [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea>
            <span class="hint">{{ 'dataQuality.accept.hint' | translate }}</span></label>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="accepting.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="problem-accept-form" class="btn btn-primary" data-accept-save [disabled]="busy()">{{ 'dataQuality.accept.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class ProblemMenuComponent {
  private readonly service = inject(DataQualityService);
  private readonly words = inject(QualityWords);

  readonly problem = input.required<string>();
  /** Where the work on it stands, as far as the page knows. */
  readonly state = input<ProblemState | null>(null);
  /** The problem in a few words, over the question for a reason. */
  readonly what = input('');
  /** It stands here now. */
  readonly moved = output<ProblemState>();
  /** Why it could not be done. */
  readonly refused = output<string>();

  protected readonly waits = computed(() => { const state = this.state(); return !state || WAITING.includes(state); });
  protected readonly busy = signal(false);
  protected readonly accepting = signal(false);
  protected readonly reason = signal('');
  protected readonly failed = signal<string | null>(null);

  protected begin(): void {
    this.reason.set('');
    this.failed.set(null);
    this.accepting.set(true);
  }

  protected accept(): void {
    const reason = this.reason().trim();
    if (reason) void this.move('accepted', reason);
  }

  protected async move(state: ProblemState, reason?: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.move(this.problem(), state, reason), { defaultValue: undefined });
      this.accepting.set(false);
      this.moved.emit(state);
    } catch (error) {
      const text = this.words.fault(error);
      if (this.accepting()) this.failed.set(text);
      else this.refused.emit(text);
    } finally {
      this.busy.set(false);
    }
  }
}
