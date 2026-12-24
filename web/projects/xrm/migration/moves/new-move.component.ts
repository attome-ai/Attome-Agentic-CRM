import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { MoveWords } from './move-words';
import { type Move, MovesService } from './moves.service';

/** Starts a move: its name, and which of the connected systems the records come from. */
@Component({
  selector: 'xrm-new-move',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, RouterLink, TranslatePipe],
  template: `
    <base-modal side testId="new-move" [open]="true" [heading]="'moves.add' | translate" [lead]="'moves.addLead' | translate" (closed)="closed.emit()">
      @if (sources(); as all) {
        @if (all.length) {
          <form id="new-move" class="field-stack" (submit)="$event.preventDefault(); save()">
            <label class="field"><span>{{ 'moves.system' | translate }}</span>
              <select data-system (change)="system.set($any($event.target).value)">
                @for (one of all; track one.system) { <option [value]="one.system" [selected]="system() === one.system">{{ one.system }} ({{ words.product(one.kind) }})</option> }
              </select><span class="hint">{{ 'moves.systemHint' | translate }} <a routerLink="/xrm/entity/integration_system/list">{{ 'moves.systems' | translate }}</a></span></label>
            <label class="field"><span>{{ 'moves.name' | translate }}</span>
              <input required maxlength="200" dir="auto" autocomplete="off" data-move-name [value]="name()" (input)="name.set($any($event.target).value)" /></label>
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </form>
        } @else {
          <base-message kind="empty" icon="las la-server" [heading]="'moves.noSystem' | translate" [text]="'moves.noSystemText' | translate">
            <a class="btn btn-primary" routerLink="/xrm/entity/integration_system/list" data-connect>{{ 'moves.systems' | translate }}</a>
          </base-message>
        }
      } @else { <base-message [kind]="found.error() ? 'error' : 'loading'" [text]="found.error() ?? ''" (retry)="turn.set(turn() + 1)" /> }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        @if (sources()?.length) { <button type="submit" form="new-move" class="btn btn-primary" data-save [disabled]="busy() || !name().trim()">{{ 'moves.create' | translate }}</button> }
      </ng-container>
    </base-modal>
  `,
})
export class NewMoveComponent {
  private readonly service = inject(MovesService);
  protected readonly words = inject(MoveWords);

  readonly saved = output<Move>();
  readonly closed = output();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.sources());
  protected readonly sources = computed(() => this.found.value()?.items);
  protected readonly system = linkedSignal(() => this.sources()?.at(0)?.system ?? '');
  /** The system's name, until somebody writes another. */
  protected readonly name = linkedSignal(() => this.system());
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async save(): Promise<void> {
    const name = this.name().trim();
    if (this.busy() || !name || !this.system()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      this.saved.emit(await firstValueFrom(this.service.create(name, this.system())));
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }
}
