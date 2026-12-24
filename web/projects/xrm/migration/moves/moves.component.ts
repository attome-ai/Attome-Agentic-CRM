import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { MoveWords } from './move-words';
import { type Move, MovesService } from './moves.service';
import { NewMoveComponent } from './new-move.component';

const PAGE = 50;

/** The moves from other systems, the latest first. */
@Component({
  selector: 'xrm-moves',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, NewMoveComponent, RowActionsDirective, TranslatePipe],
  template: `
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="moves" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [label]="'imports.tab.systems' | translate" [emptyHeading]="'moves.none' | translate" [emptyText]="'moves.noneText' | translate">
      @if (found.value()?.total) { <button tableFilter type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'moves.add' | translate }}</button> }
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        <button type="button" class="btn-text" [attr.data-delete]="row.id" [disabled]="busy()" (click)="remove(row)">{{ 'moves.delete' | translate }}</button>
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'moves.add' | translate }}</button>
    </base-data-table>
    @if (adding()) { <xrm-new-move (saved)="open($event)" (closed)="adding.set(false)" /> }
  `,
  styles: ':host { display: contents; }',
})
export class MovesComponent {
  private readonly service = inject(MovesService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly words = inject(MoveWords);

  protected readonly size = PAGE;
  protected readonly page = signal(1);
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) => this.service.list(page, PAGE));

  protected readonly adding = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Move>[]>(() => {
    const { words } = this;
    return [
      { key: 'name', label: words.say('name'), link: move => `/xrm/admin/migration/moves/${move.id}` },
      { key: 'source_ref', label: words.say('from') },
      { key: 'load_status', label: words.say('lastLoad'), kind: 'status', value: move => (move.load_status ? words.say(`status.${move.load_status}`) : null), tone: move => (move.load_status ? words.tone(move.load_status) : 'neutral') },
      { key: 'loaded_at', label: words.say('when'), kind: 'ago' },
      { key: 'created_at', label: words.say('created'), kind: 'day', note: move => words.person(move.created_by) },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected open(move: Move): void { void this.router.navigate(['/xrm/admin/migration/moves', move.id]); }

  protected async remove(move: Move): Promise<void> {
    if (this.busy() || !await this.words.asksToDelete(this.dialogs, move.name)) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.remove(move.id));
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
      this.reload();
    }
  }
}
