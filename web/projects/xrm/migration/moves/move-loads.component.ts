import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, firstValueFrom } from 'rxjs';

import { LoadCompareComponent } from './load-compare.component';
import { MoveWords } from './move-words';
import { type MoveLoad, MovesService } from './moves.service';

/** How long until the page looks again while a load is on its way, in milliseconds. */
const AGAIN = 3000;

/** The loads of a move: everything once, then only what changed there since, each to be compared and taken back. */
@Component({
  selector: 'xrm-move-loads',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, LoadCompareComponent, RowActionsDirective, TranslatePipe],
  template: `
    @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (stopped(); as load) {
      <div class="notice" data-tone="danger" role="alert" data-stopped><i class="las la-exclamation-circle" aria-hidden="true"></i>
        <div><p>{{ 'moves.stopped' | translate }}</p>
          @if (load.error) { <details><summary>{{ 'dashboard.explain.technical' | translate }}</summary><p dir="ltr">{{ load.error }}</p></details> }</div></div>
    }
    <section class="card field-stack" data-testid="move-start">
      <p>{{ (hasLoaded() ? 'moves.nextText' : 'moves.firstText') | translate }}</p>
      <div class="btn-row-inline">
        <button type="button" class="btn btn-primary" data-load [disabled]="busy() || !!waits()" (click)="start(false)">{{ (hasLoaded() ? 'moves.loadChanges' : 'moves.loadAll') | translate }}</button>
        @if (hasLoaded()) { <button type="button" class="btn" data-final [disabled]="busy() || !!waits()" (click)="start(true)">{{ 'moves.loadFinal' | translate }}</button> }
        @if (waits(); as text) { <span class="muted" data-waits>{{ text }}</span> }
      </div>
    </section>
    <base-data-table testId="move-loads" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="reload()" [label]="'moves.tab.loads' | translate" [emptyHeading]="'moves.noLoads' | translate">
      <ng-template [baseRowActions]="found.value()?.items" let-row>
        @if (row.status === 'loaded' || row.status === 'rolled_back') { <button type="button" class="btn btn-sm" [attr.data-compare]="row.id" (click)="comparing.set(row.id)">{{ 'moves.compare' | translate }}</button> }
        @if (returnable() === row.id) { <button type="button" class="btn-text" [attr.data-take-back]="row.id" [disabled]="busy()" (click)="takeBack(row)">{{ 'moves.takeBack' | translate }}</button> }
      </ng-template>
    </base-data-table>
    @if (comparing(); as load) { <xrm-load-compare [move]="move()" [load]="load" (closed)="comparing.set(null)" /> }
  `,
  styles: ':host { display: contents; } p { margin: 0; }',
})
export class MoveLoadsComponent {
  private readonly service = inject(MovesService);
  private readonly dialogs = inject(DialogService);
  private readonly words = inject(MoveWords);

  readonly move = input.required<string>();
  /** Why nothing can be loaded yet, when nothing can. */
  readonly blocked = input<string | null>(null);

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ move: this.move(), turn: this.turn() }), ({ move }) => this.service.loads(move));
  private readonly loads = computed(() => this.found.value()?.items ?? []);
  private readonly running = computed(() => this.loads().some(load => this.words.isRunning(load)));
  protected readonly hasLoaded = computed(() => this.loads().some(load => load.status === 'loaded'));
  /** Why the buttons are off. */
  protected readonly waits = computed(() => this.blocked() ?? (this.running() ? this.words.say('runs') : null));
  /** The newest load, when it stopped before anything was written. */
  protected readonly stopped = computed(() => { const load = this.loads().at(0); return load?.status === 'failed' ? load : null; });
  /** The one load that can be taken back: the newest that counts, or one of which a part was still at work the last time. */
  protected readonly returnable = computed(() => {
    const loads = this.loads();
    if (loads.some(load => load.status === 'queued' || load.status === 'running')) return null;
    const last = loads.find(load => load.status !== 'failed' && (load.status !== 'rolled_back' || (load.counts.rollback?.busy ?? 0) > 0));
    return last?.id ?? null;
  });

  protected readonly comparing = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly said = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<MoveLoad>[]>(() => {
    const { words } = this;
    return [
      { key: 'created_at', label: words.say('when'), kind: 'moment', note: row => words.person(row.created_by) },
      { key: 'kind', label: words.say('what'), value: row => words.say(`load.${row.kind}`) },
      { key: 'status', label: words.say('state'), kind: 'status', value: row => words.say(`status.${words.state(row)}`), tone: row => words.tone(words.state(row)) },
      { key: 'rows', label: words.say('rowsRead'), kind: 'number', value: row => row.counts.rows },
    ];
  });

  constructor() {
    effect(onCleanup => {
      if (!this.running() || this.found.loading()) return;
      const timer = setTimeout(() => this.reload(), AGAIN);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async start(isLast: boolean): Promise<void> {
    const { words } = this;
    if (isLast && !await this.dialogs.confirm({ title: words.say('finalAsk'), message: words.say('finalText'), confirmText: words.say('loadFinal') })) return;
    await this.run(this.service.start(this.move(), isLast), () => words.say('started'));
  }

  protected async takeBack(load: MoveLoad): Promise<void> {
    const { words } = this;
    if (!await this.dialogs.confirm({ title: words.say('takeBackAsk'), message: words.say('takeBackText'), confirmText: words.say('takeBack'), variant: 'warning' })) return;
    await this.run(this.service.takeBack(this.move(), load.id), ({ busy }) => words.say(busy ? 'takenBackPartly' : 'takenBack'));
  }

  private async run<T>(what: Observable<T>, done: (answer: T) => string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.said.set(null);
    this.failed.set(null);
    try {
      this.said.set(done(await firstValueFrom(what)));
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
      this.reload();
    }
  }
}
