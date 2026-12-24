import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { DefinitionKindPipe } from '@attome/xrm/core/admin/data';
import { EntityNamePipe } from '@attome/xrm/core/shipped-names';

import { type AffectedTest, type ImpactReport, ModelService } from '../model.service';

/**
 * What publishing a draft would meet (AD8-T1): what keeps it from being
 * published, what is worth a look first, who uses it, and the customer tests
 * it can affect (T7-T2), which run on demand. It changes nothing.
 */
@Component({
  selector: 'xrm-publish-check',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DefinitionKindPipe, EntityNamePipe, MessageComponent, TranslatePipe],
  host: { class: 'card field-stack' },
  template: `
    <h2>{{ 'metadataExplorer.check.title' | translate }}</h2>
    @if (error(); as message) {
      <base-message kind="error" [text]="message" (retry)="read()" />
    } @else if (!report()) {
      <base-message kind="loading" [rows]="2" />
    } @else {
      @if (stops().length) {
        <div class="notice" data-tone="danger" data-testid="publish-stops">
          <i class="las la-times-circle" aria-hidden="true"></i>
          <div><p>{{ 'metadataExplorer.check.stops' | translate }}</p><ul>@for (one of stops(); track $index) { <li dir="auto">{{ one }}</li> }</ul></div>
        </div>
      } @else {
        <p class="notice" data-tone="good" data-testid="publish-ready"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'metadataExplorer.check.ready' | translate }}</p>
      }
      @if (report()!.security_change) {
        <p class="notice" data-tone="warning" data-testid="publish-access"><i class="las la-user-shield" aria-hidden="true"></i>{{ 'metadataExplorer.check.access' | translate }}</p>
      }
      @if (report()!.warnings; as warnings) {
        @if (warnings.length) {
          <div class="notice" data-tone="warning" data-testid="publish-warnings">
            <i class="las la-exclamation-triangle" aria-hidden="true"></i>
            <div><p>{{ 'metadataExplorer.check.look' | translate }}</p><ul>@for (one of warnings; track $index) { <li dir="auto">{{ one }}</li> }</ul></div>
          </div>
        }
      }
      <dl class="facts">
        <dt>{{ 'metadataExplorer.check.usedBy' | translate }}</dt>
        <dd data-testid="publish-used">
          @for (one of usedBy(); track one.kind) { <span class="chip">{{ one.kind | definitionKind }} {{ one.count }}</span> } @empty { {{ 'metadataExplorer.check.nobody' | translate }} }
        </dd>
        @if (report()!.fields?.length) {
          <dt>{{ 'metadataExplorer.check.fields' | translate }}</dt>
          <dd>@for (one of report()!.fields; track $index) { <span class="chip">{{ one.entity | entityName }} · <span dir="ltr">{{ one.field }}</span></span> }</dd>
        }
      </dl>
      <div class="section-header">
        <h3>{{ 'metadataExplorer.check.tests' | translate }}</h3>
        <button type="button" class="btn btn-sm" data-testid="publish-tests-run" [disabled]="running()" (click)="run()">
          <i class="las" [class]="running() ? 'la-circle-notch spin' : 'la-play'" aria-hidden="true"></i>{{ 'metadataExplorer.check.run' | translate }}
        </button>
      </div>
      @if (testError(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (tests(); as all) {
        @if (all.length) {
          <ul class="row-list" data-testid="publish-tests" role="status">
            @for (test of all; track test.id) {
              <li>
                <span class="badge" [attr.data-tone]="test.passed ? 'good' : 'danger'">{{ (test.passed ? 'metadataExplorer.check.passed' : 'metadataExplorer.check.failed') | translate }}</span>
                <div class="row-text">
                  <span dir="auto">{{ test.name }}</span>
                  @if (!test.passed && test.blocking) { <span class="row-note">{{ 'metadataExplorer.check.mustPass' | translate }}</span> }
                  @for (reason of test.failures; track $index) { <span class="row-note" dir="auto">{{ reason }}</span> }
                </div>
              </li>
            }
          </ul>
        } @else { <p class="muted" role="status">{{ 'metadataExplorer.check.noTests' | translate }}</p> }
      } @else { <p class="hint">{{ 'metadataExplorer.check.testsHint' | translate }}</p> }
    }
  `,
})
export class PublishCheckComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly model = inject(ModelService);

  readonly kind = input.required<string>();
  readonly id = input.required<string>();
  /** The draft, as it would be published. */
  readonly doc = input<unknown>(null);

  protected readonly report = signal<ImpactReport | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly tests = signal<readonly AffectedTest[] | null>(null);
  protected readonly testError = signal<string | null>(null);
  protected readonly running = signal(false);

  /** Why publishing would be refused now. */
  protected readonly stops = computed(() => {
    const report = this.report();
    return report ? [...report.issues.map(issue => issue.message), ...report.blocked] : [];
  });
  /** How many definitions of each kind use it. */
  protected readonly usedBy = computed(() => {
    const users = new Map<string, Set<string>>();
    for (const { from_kind, from_ref } of this.report()?.dependents ?? []) users.set(from_kind, (users.get(from_kind) ?? new Set()).add(from_ref));
    return [...users].map(([kind, who]) => ({ kind, count: this.format.number(who.size) }));
  });

  constructor() {
    effect(() => {
      this.kind();
      this.id();
      this.doc();
      untracked(() => this.read());
    });
  }

  read(): void {
    const id = this.id();
    this.error.set(null);
    this.report.set(null);
    this.tests.set(null);
    this.testError.set(null);
    this.model.impact(this.kind(), id).subscribe({
      next: report => { if (this.id() === id) this.report.set(report); },
      error: (e: ApiError) => { if (this.id() === id) this.error.set(this.lang.errorText(e)); },
    });
  }

  protected run(): void {
    const id = this.id();
    this.running.set(true);
    this.testError.set(null);
    this.model.previewQuality(this.kind(), id, this.doc()).subscribe({
      next: ({ tests }) => { this.running.set(false); if (this.id() === id) this.tests.set(tests); },
      error: (e: ApiError) => { this.running.set(false); if (this.id() === id) this.testError.set(this.lang.errorText(e)); },
    });
  }
}
