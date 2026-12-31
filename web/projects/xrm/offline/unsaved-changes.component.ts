import { ChangeDetectionStrategy, Component, computed, inject, model, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink, UrlTree } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { ConfirmService } from '@attome/base/dialog';
import { ModalComponent } from '@attome/base/ui';
import { FieldNames, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { RecordChangeNotifier } from '@attome/xrm/core/entity/fields';
import { type ConflictChoices, ConflictDialogComponent } from '@attome/xrm/core/entity/kit';
import { EntityNamePipe, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { clashOf, settled } from './clash';
import { SyncProblem, SyncService } from './sync.service';

/** Refusals the page has its own words for; any other one says itself what is wrong. */
const KNOWN = ['forbidden', 'not_found', 'version_conflict', 'depends_on_failed', 'unavailable'];
/** Refusals that stay the same until something in the change is corrected. */
const TO_CORRECT = ['invalid', 'file_rejected'];

/**
 * The changes made offline that the server did not take: whose they are, what
 * was entered, and why. A clash is settled field by field; the others are
 * corrected, tried again or given up. They stay until one of these is done.
 */
@Component({
  selector: 'xrm-unsaved-changes',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConflictDialogComponent, EntityNamePipe, ModalComponent, RecordNameComponent, RouterLink, TranslatePipe],
  template: `
    <base-modal [open]="open()" wide testId="unsaved-changes" [heading]="'offline.unsaved.heading' | translate" [lead]="'offline.unsaved.lead' | translate" (closed)="open.set(false)">
      <ul class="row-list">
        @for (problem of sync.problems(); track problem.op.client_op_id) {
          <li [attr.data-problem]="problem.op.client_op_id">
            <span class="row-text">
              @if (problem.op.kind === 'create') { <span>{{ 'offline.unsaved.created' | translate: { type: (problem.op.entity | entityName) } }}</span> }
              @else { <xrm-record-name [entity]="problem.op.entity" [id]="problem.op.id" link (click)="open.set(false)" /> }
              @if (entered(problem); as text) { <span class="row-note" dir="auto">{{ text }}</span> }
              <span data-why>{{ why(problem) }}</span>
            </span>
            @if (problem.result.status === 'conflict') {
              <button type="button" class="btn btn-sm" data-choose (click)="asked.set(problem)">{{ 'offline.unsaved.choose' | translate }}</button>
            } @else if (!toCorrect(problem)) {
              <button type="button" class="btn btn-sm" data-again (click)="sync.send(problem)">{{ 'offline.unsaved.again' | translate }}</button>
            } @else if (problem.op.kind === 'create') {
              <a class="btn btn-sm" data-correct [routerLink]="form(problem)" (click)="correct(problem)">{{ 'offline.unsaved.correct' | translate }}</a>
            }
            <button type="button" class="icon-btn" data-give-up [attr.aria-label]="'offline.unsaved.giveUp' | translate" [title]="'offline.unsaved.giveUp' | translate" (click)="giveUp(problem)">
              <i class="las la-trash" aria-hidden="true"></i>
            </button>
          </li>
        }
      </ul>
    </base-modal>
    @if (asked(); as problem) {
      <xrm-conflict-dialog undecided [details]="clash(problem)" [mine]="problem.op.changed ?? {}" [fields]="fields()" (resolve)="settle(problem, $event)" (cancelled)="asked.set(null)" />
    }
  `,
})
export class UnsavedChangesComponent {
  protected readonly sync = inject(SyncService);
  private readonly names = inject(FieldNames);
  private readonly values = inject(FieldText);
  private readonly lang = inject(LangService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);

  readonly open = model(false);
  /** The clash being settled. */
  protected readonly asked = signal<SyncProblem | null>(null);
  protected readonly fields = computed(() => {
    const { op, result } = this.asked() ?? {};
    return Object.keys(result?.server_values ?? {}).flatMap(name => this.names.field(op?.entity ?? '', name) ?? []);
  });
  protected readonly clash = clashOf;
  /** The refused new record that is filled in again, and the address of its form. */
  private correcting: { problem: SyncProblem; url: string } | null = null;

  constructor() {
    // Saved from that very form, the new record takes the place of the refused one.
    inject(RecordChangeNotifier).created.pipe(takeUntilDestroyed()).subscribe(() => {
      if (this.correcting?.url === this.router.url) void this.sync.drop(this.correcting.problem);
    });
  }

  /** "Phone: 055… · Notes: Pump replaced": nothing somebody typed is out of sight. */
  protected entered({ op }: SyncProblem): string {
    if (op.kind === 'delete') return this.lang.translate('offline.unsaved.deleted');
    return Object.entries(op.changed ?? {}).map(([name, value]) => {
      const field = this.names.field(op.entity, name);
      const text = this.values.of(value, field ? fieldShape(field) : { name }, op.changed);
      return text || op.kind === 'update' ? `${this.names.of(op.entity, name)}: ${text || this.lang.translate('conflictDialog.empty')}` : '';
    }).filter(Boolean).join(' · ');
  }

  protected why({ result }: SyncProblem): string {
    if (result.status === 'conflict') return this.lang.translate('offline.unsaved.why.conflict');
    if (KNOWN.includes(result.code ?? '')) return this.lang.translate(`offline.unsaved.why.${result.code}`);
    return this.lang.reasonText(result.message ?? '') || this.lang.translate('errors.unknown');
  }

  protected toCorrect({ result }: SyncProblem): boolean {
    return TO_CORRECT.includes(result.code ?? '');
  }

  /** An empty form with what was entered for a new record. */
  protected form({ op }: SyncProblem): UrlTree {
    const entries = Object.entries(op.changed ?? {}).filter(([, value]) => value !== null && value !== '' && typeof value !== 'object');
    return this.router.createUrlTree(['/xrm/entity', op.entity, 'form'], { queryParams: Object.fromEntries(entries.map(([name, value]) => [name, String(value)])) });
  }

  protected correct(problem: SyncProblem): void {
    this.open.set(false);
    this.correcting = { problem, url: this.router.serializeUrl(this.form(problem)) };
  }

  protected settle(problem: SyncProblem, choices: ConflictChoices): void {
    this.asked.set(null);
    void this.sync.send(problem, settled(problem, choices));
  }

  protected async giveUp(problem: SyncProblem): Promise<void> {
    const sure = await this.confirm.confirm({
      title: this.lang.translate('offline.unsaved.giveUpAsk'),
      message: this.lang.translate('offline.unsaved.giveUpText'),
      confirmText: this.lang.translate('offline.unsaved.giveUp'),
      cancelText: this.lang.translate('work.keep'),
      variant: 'danger',
    });
    if (sure) await this.sync.drop(problem);
  }
}
