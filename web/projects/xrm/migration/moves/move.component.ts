import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { type ApiError, LocalFormat, TranslatePipe, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, PageHeaderComponent, type PickChoice, PickListComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { type ModelMapping, type TypeMapping, withType } from './model-mapping';
import { MoveLoadsComponent } from './move-loads.component';
import { MovePeopleComponent } from './move-people.component';
import { MoveTypeComponent } from './move-type.component';
import { MoveWords } from './move-words';
import { type MoveMapping, MovesService } from './moves.service';

const TABS = ['types', 'people', 'loads'] as const;

/**
 * One move from another system (docs/moving-from-another-system.md): what
 * becomes of its record types and people, and the loads. Its own page, with
 * the open tab and record type in the address.
 */
@Component({
  selector: 'xrm-move',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, MessageComponent, MoveLoadsComponent, MovePeopleComponent, MoveTypeComponent, PageHeaderComponent, PickListComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="move()?.name || ('moves.one' | translate)" [lead]="lead()" [crumb]="'imports.title' | translate" crumbLink="/xrm/admin/migration?tab=systems">
        @if (dirty()) {
          <button type="button" class="btn" data-drop [disabled]="busy()" (click)="drop()">{{ 'moves.drop' | translate }}</button>
          <button type="button" class="btn btn-primary" data-save [disabled]="busy()" (click)="save()">{{ 'moves.save' | translate }}</button>
        }
        @if (move()) {
          <base-menu [label]="'ui.moreActions' | translate" iconOnly icon="las la-ellipsis-h" testId="move-more">
            @if (mapping()) { <button type="button" role="menuitem" data-read-again (click)="readAgain()">{{ 'moves.readAgain' | translate }}</button> }
            <button type="button" role="menuitem" class="danger" data-delete (click)="remove()">{{ 'moves.deleteThis' | translate }}</button>
          </base-menu>
        }
      </base-page-header>
      @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (reading()) { <p class="notice" data-tone="info" role="status" data-reading><i class="las la-circle-notch spin" aria-hidden="true"></i>{{ 'moves.reading' | translate }}</p> }
      @if (refused(); as why) {
        <div class="notice" data-tone="danger" role="alert" data-refused><i class="las la-exclamation-circle" aria-hidden="true"></i>
          <div><p>{{ 'moves.readFailed' | translate }}</p>
            @if (why.message) { <details><summary>{{ 'dashboard.explain.technical' | translate }}</summary><p dir="ltr">{{ why.message }}</p></details> }</div></div>
      }

      @if (missing()) {
        <div class="card"><base-message kind="empty" icon="las la-server" [heading]="'moves.missing' | translate" /></div>
      } @else if (found.error() ?? readError(); as text) {
        <base-message kind="error" [text]="text" (retry)="reload()" />
      } @else if (unread()) {
        <section class="card field-stack" data-testid="move-read">
          <h2>{{ words.say('readTitle', { system: move()?.source_ref ?? '' }) }}</h2>
          <p>{{ 'moves.readText' | translate }}</p>
          <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-read [disabled]="busy()" (click)="read()">{{ 'moves.read' | translate }}</button></div>
        </section>
      } @else if (mapping(); as all) {
        <div role="tablist" [attr.aria-label]="move()?.name">
          @for (one of tabs; track one) {
            <button type="button" role="tab" [id]="'move-tab-' + one" aria-controls="move-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="go({ tab: one === tabs[0] ? null : one, type: null })">{{ words.say('tab.' + one) }}@if (counts()[one]; as count) {&ngsp;<span class="count">{{ count }}</span>}</button>
          }
        </div>
        <div role="tabpanel" id="move-panel" class="page-stack" [attr.aria-labelledby]="'move-tab-' + shown()">
          @switch (shown()) {
            @case ('people') { <xrm-move-people [mapping]="all" (changed)="mapping.set($event)" /> }
            @case ('loads') { <xrm-move-loads [move]="id()" [blocked]="blocked()" /> }
            @default {
              @if (problems().length) { <p class="notice" data-tone="warning" data-problems><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ words.count('toSolve', problems().length) }}</p> }
              <div class="with-list">
                <base-pick-list [items]="choices()" [chosen]="open()?.source ?? null" [label]="'moves.tab.types' | translate" (picked)="go({ type: $event })" />
                @if (open(); as one) { <div class="page-stack"><xrm-move-type [type]="one" [there]="there()" [problems]="ofOpen()" (changed)="change($event)" /></div> }
              </div>
            }
          }
        </div>
      } @else { <base-message kind="loading" /> }
    </section>
  `,
  styles: 'h2, p { margin: 0; }',
})
export class MoveComponent {
  private readonly service = inject(MovesService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(MoveWords);

  readonly id = input.required<string>();
  // Both stand in the address.
  readonly tab = input<string>();
  /** The record type of the other system that is open. */
  readonly type = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'types');

  private readonly turn = signal(0);
  private readonly question = computed(() => ({ id: this.id(), turn: this.turn() }));
  protected readonly found = answerTo(this.question, ({ id }) => this.service.get(id));
  protected readonly move = computed(() => { const move = this.found.value(); return move?.id === this.id() ? move : null; });
  protected readonly missing = computed(() => this.found.problem()?.kind === 'not_found');
  private readonly sources = answerTo(() => 1, () => this.service.sources());
  protected readonly lead = computed(() => {
    const system = this.move()?.source_ref;
    if (!system) return '';
    const kind = this.sources.value()?.items.find(one => one.system === system)?.kind;
    return kind ? this.words.say('leadKind', { system, product: this.words.product(kind) }) : this.words.say('lead', { system });
  });

  private readonly answer = answerTo(this.question, ({ id }) => this.service.mapping(id));
  /** The saved choices, with what the source has and what in them cannot run. */
  private readonly saved = linkedSignal<MoveMapping | null>(() => { const doc = this.answer.value(); return doc?.project_id === this.id() ? doc : null; });
  /** Nobody has read the source yet. */
  protected readonly unread = computed(() => !!this.move() && !this.saved() && this.answer.problem()?.kind === 'not_found');
  protected readonly readError = computed(() => (this.answer.problem()?.kind === 'not_found' ? null : this.answer.error()));
  /** The choices as they stand on the page. */
  protected readonly mapping = linkedSignal<ModelMapping | null>(() => this.saved()?.mapping ?? null);
  protected readonly dirty = computed(() => this.mapping() !== (this.saved()?.mapping ?? null));
  /** What the server found the last time; of a type or field changed since then nothing is known. */
  protected readonly problems = computed(() => {
    const { mapping, problems = [] } = this.saved() ?? {};
    return problems.filter(({ source, field }) => {
      const [before, now] = [mapping, this.mapping()].map(one => one?.entities.find(type => type.source === source));
      if (!before || !now || before.action !== now.action || before.target !== now.target) return false;
      const [was, is] = [before, now].map(type => type.attributes.find(one => one.source === field));
      return was === is;
    });
  });

  protected readonly choices = computed<PickChoice[]>(() => (this.mapping()?.entities ?? []).map(type => {
    const problems = this.problems().filter(one => one.source === type.source).length;
    return { id: type.source, name: type.source_label, note: this.words.becomes(type), ...(problems && { problem: this.words.count('problems', problems) }) };
  }));
  protected readonly open = computed(() => {
    const all = this.mapping()?.entities ?? [];
    return all.find(one => one.source === this.type()) ?? all.find(one => one.action !== 'skip') ?? all.at(0) ?? null;
  });
  protected readonly ofOpen = computed(() => this.problems().filter(one => one.source === this.open()?.source));
  protected readonly there = computed(() => this.saved()?.source_model.entities.find(one => one.name === this.open()?.source));
  protected readonly counts = computed<Record<(typeof TABS)[number], string>>(() => {
    const count = (many: number | undefined) => (many ? this.format.number(many) : '');
    return { types: count(this.mapping()?.entities.length), people: count(this.mapping()?.users.length), loads: '' };
  });

  /** Why nothing can be loaded as things stand. */
  protected readonly blocked = computed(() => {
    const reason = this.dirty() ? 'saveFirst' : this.problems().length ? 'solveFirst' : this.mapping()?.entities.every(one => one.action === 'skip') ? 'chooseFirst' : null;
    return reason && this.words.say(reason);
  });

  protected readonly busy = signal(false);
  /** The other system is being read, which takes a while. */
  protected readonly reading = signal(false);
  /** Why it could not be read. */
  protected readonly refused = signal<ApiError | null>(null);
  protected readonly said = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  constructor() {
    inject(UnsavedWork).watch(() => this.dirty());
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected go(queryParams: { tab?: string | null; type?: string | null }): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  protected change(type: TypeMapping): void {
    this.said.set(null);
    this.mapping.update(mapping => mapping && withType(mapping, type.source, type));
  }

  /** Back to what is saved, also when somebody else saved it. */
  protected drop(): void {
    this.failed.set(null);
    this.mapping.set(this.saved()?.mapping ?? null);
    this.reload();
  }

  protected async save(): Promise<void> {
    const mapping = this.mapping();
    const version = this.saved()?.row_version;
    if (!mapping || version === undefined) return;
    await this.run(async () => {
      const saved = await firstValueFrom(this.service.save(this.id(), mapping, version));
      this.saved.set(saved);
      this.said.set(this.words.say('saved'));
    });
  }

  protected async read(): Promise<void> {
    this.reading.set(true);
    this.refused.set(null);
    await this.run(async () => {
      try {
        this.saved.set(await firstValueFrom(this.service.read(this.id())));
      } catch (error) {
        this.refused.set(error as ApiError);
      }
    });
    this.reading.set(false);
  }

  protected async readAgain(): Promise<void> {
    const { words } = this;
    if (await this.dialogs.confirm({ title: words.say('readAgainAsk'), message: words.say('readAgainText'), confirmText: words.say('readAgain'), variant: 'warning' })) await this.read();
  }

  protected async remove(): Promise<void> {
    const move = this.move();
    if (!move || !await this.words.asksToDelete(this.dialogs, move.name)) return;
    await this.run(async () => {
      await firstValueFrom(this.service.remove(move.id));
      this.mapping.set(this.saved()?.mapping ?? null);
      await this.router.navigateByUrl('/xrm/admin/migration?tab=systems');
    });
  }

  private async run(what: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.said.set(null);
    this.failed.set(null);
    try {
      await what();
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }
}
