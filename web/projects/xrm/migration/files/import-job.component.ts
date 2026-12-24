import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { ImportCheckComponent } from './import-check.component';
import { ImportColumnsComponent } from './import-columns.component';
import { type ImportJob, ImportJobsService, type ImportStatus, type ImportStep } from './import-jobs.service';
import { ImportWords } from './import-words';

const STEPS = ['file', 'columns', 'check'] as const;
/** How long until the page looks again while the server is at work, and while the import waits for its hour or an answer; in milliseconds. */
const SOON = 1500;
const LATER = 60_000;

/** One import from a file, at the step it has reached; while the server is at work the page looks again by itself. */
@Component({
  selector: 'xrm-import-job',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImportCheckComponent, ImportColumnsComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (job(); as one) {
        <base-page-header [heading]="one.counts.source ? types.label(one.entity_logicalname) : one.file_name" [lead]="lead()" [crumb]="'imports.title' | translate" crumbLink="/xrm/admin/migration" />
        <ol class="steps" [attr.aria-label]="'imports.steps' | translate">
          @for (step of steps; track step; let i = $index) {
            <li [attr.aria-current]="i === at() ? 'step' : null" [attr.data-done]="i < at() ? '' : null">{{ words.say('step.' + step) }}@if (i < at()) {<span class="visually-hidden">, {{ 'imports.stepDone' | translate }}</span>}</li>
          }
        </ol>
        @if (again() && one.status !== 'staged') { <p class="notice" data-tone="info" data-again><i class="las la-info-circle" aria-hidden="true"></i>{{ 'imports.again' | translate }}</p> }
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        @if (working(); as text) { <p class="notice" data-tone="info" role="status" data-working><i class="las la-circle-notch spin" aria-hidden="true"></i><span>{{ text }} {{ 'imports.goesOn' | translate }}</span></p> }
        @else if (one.status === 'staged' || matching()) { <xrm-import-columns [job]="one" (checking)="check($event)" (discard)="discard()" /> }
        @else { <xrm-import-check [job]="one" (back)="matching.set(true)" (discard)="discard()" (asked)="follow($event)" /> }
      } @else {
        <base-page-header [heading]="'imports.title' | translate" [crumb]="'imports.title' | translate" crumbLink="/xrm/admin/migration" />
        @if (missing()) { <div class="card"><base-message kind="empty" icon="las la-upload" [heading]="'imports.missing' | translate" [text]="'imports.missingText' | translate" /></div> }
        @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
        @else { <base-message kind="loading" /> }
      }
    </section>
  `,
})
export class ImportJobComponent {
  private readonly service = inject(ImportJobsService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly format = inject(LocalFormat);
  protected readonly types = inject(EntityNames);
  protected readonly words = inject(ImportWords);

  readonly type = input.required<string>();
  readonly id = input.required<string>();
  /** The same file had been brought in before; this is that import. */
  readonly again = input(false);

  protected readonly steps = STEPS;
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ type: this.type(), id: this.id(), turn: this.turn() }), ({ type, id }) => this.service.get(type, id));
  /** The import the address names, never the one that was open before it. */
  protected readonly job = linkedSignal<ImportJob | null>(() => { const job = this.found.value(); return job?.id === this.id() ? job : null; });
  protected readonly missing = computed(() => this.found.problem()?.kind === 'not_found');

  /** What the server was last asked to do, and where the import stood then; until it begins the import stands there still. */
  private readonly asked = linkedSignal<string, { step: ImportStep; status: ImportStatus } | null>({ source: () => this.id(), computation: () => null });
  private readonly pending = computed(() => {
    const [asked, job] = [this.asked(), this.job()];
    return asked && job?.status === asked.status && !job.counts.waits_until ? asked.step : null;
  });
  /** Somebody went back to the columns of an import that is checked already. */
  protected readonly matching = linkedSignal<string, boolean>({ source: () => this.id(), computation: () => false });

  /** What the server is doing, while it does something. */
  protected readonly working = computed(() => {
    const job = this.job();
    if (!job) return null;
    const { counts: { staged = 0, create = 0, update = 0 }, status } = job;
    switch (this.pending() ?? status) {
      case 'uploaded': return this.words.say('working.reading');
      case 'dry-run': return this.words.count('working.checking', staged);
      case 'apply': case 'applying': return this.words.count('working.importing', create + update);
      case 'undo': case 'undoing': return this.words.say('working.undoing');
      default: return null;
    }
  });
  protected readonly at = computed(() => {
    const job = this.job();
    if (!job || job.status === 'uploaded') return 0;
    if (job.status === 'applied') return STEPS.length;
    return (job.status === 'staged' && !this.pending()) || this.matching() ? 1 : 2;
  });
  protected readonly lead = computed(() => {
    const job = this.job();
    if (!job) return null;
    const by = { name: this.words.person(job.created_by), when: this.format.ago(job.created_at) };
    // A load from another system comes in parts, whose files carry their number.
    if (job.counts.source) return this.words.say('moveLead', { ...by, part: this.format.number(Number(/-(\d+)\.csv$/.exec(job.file_name)?.[1] ?? 1)) });
    return this.words.say('jobLead', { ...by, type: this.types.label(job.entity_logicalname) });
  });

  protected readonly failed = signal<string | null>(null);

  constructor() {
    effect(onCleanup => {
      const job = this.job();
      if (!job || this.found.loading()) return;
      const waits = !!job.counts.waits_until || job.status === 'awaiting_approval';
      if (!waits && !this.working()) return;
      const timer = setTimeout(() => this.reload(), waits ? LATER : SOON);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected check(job: ImportJob): void {
    this.job.set(job);
    this.matching.set(false);
    this.follow('dry-run');
  }

  /** Looks what comes of a step the server was asked for; `null` when it refused. */
  protected follow(step: ImportStep | null): void {
    const status = this.job()?.status;
    this.asked.set(step && status ? { step, status } : null);
    this.reload();
  }

  protected async discard(): Promise<void> {
    const { words } = this;
    if (!await this.dialogs.confirm({ title: words.say('discardAsk'), message: words.say('discardText'), confirmText: words.say('discard'), variant: 'warning' })) return;
    try {
      await firstValueFrom(this.service.run(this.type(), this.id(), 'cancel'));
      await this.router.navigateByUrl('/xrm/admin/migration');
    } catch (error) {
      this.failed.set(words.refused(error));
      this.reload();
    }
  }
}
