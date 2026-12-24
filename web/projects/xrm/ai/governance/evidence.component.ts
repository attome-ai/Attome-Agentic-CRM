import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe, saveFile } from '@attome/base';
import { ComboComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { EMPTY, expand, reduce } from 'rxjs';

import { publishedAgents } from '../words';

const EVIDENCE = '/api/v1/admin/ai/evidence';
const KINDS = ['actions', 'generations'] as const;

interface EvidencePage { items: unknown[]; next_cursor: string | null }

/** What AI did here, as one file for an auditor. */
@Component({
  selector: 'xrm-ai-evidence',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, OutcomeComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    <form class="card field-stack" (submit)="$event.preventDefault(); download()">
      <p class="muted">{{ 'aiGovernance.evidenceLead' | translate }}</p>
      <fieldset class="choice-cards">
        <legend>{{ 'aiGovernance.about' | translate }}</legend>
        @for (one of kinds; track one) { <label><input type="radio" name="kind" [value]="one" [checked]="kind() === one" (change)="kind.set(one)" /><strong>{{ 'aiGovernance.kinds.' + one | translate }}</strong></label> }
      </fieldset>
      @if (kind() === 'actions') {
        <div class="field">
          <label for="evidence-agent">{{ 'aiGovernance.agent' | translate }}</label>
          <base-combo inputId="evidence-agent" testId="evidence-agent" [placeholder]="'aiGovernance.everyAgent' | translate" [options]="agents.options()" [(value)]="agent" />
        </div>
      }
      <div class="form-row-2">
        <label class="field"><span>{{ 'aiGovernance.from' | translate }}</span><input type="date" data-from [max]="to()" [value]="from()" (change)="from.set($any($event.target).value)" /></label>
        <label class="field"><span>{{ 'aiGovernance.to' | translate }}</span><input type="date" data-to [min]="from()" [value]="to()" (change)="to.set($any($event.target).value)" /></label>
      </div>
      <p class="hint">{{ 'aiGovernance.periodHint' | translate }}</p>
      <div class="btn-row"><button type="submit" class="btn btn-primary" data-download [disabled]="work.busy()"><i class="las la-download" aria-hidden="true"></i>{{ 'aiGovernance.download' | translate }}</button></div>
    </form>
  `,
  styles: 'form { max-inline-size: 44rem; } p { margin: 0; }',
})
export class AiEvidenceComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly kinds = KINDS;
  protected readonly agents = publishedAgents();
  protected readonly work = pageWork();
  protected readonly kind = signal<(typeof KINDS)[number]>('actions');
  protected readonly agent = signal<string | null>(null);
  protected readonly from = signal('');
  protected readonly to = signal('');

  /** Asks for page after page and saves them as one file. */
  protected async download(): Promise<void> {
    const kind = this.kind();
    const agent = this.agent();
    const end = this.format.endOf(this.to());
    const query = {
      kind, ...(kind === 'actions' && agent ? { agent } : {}), ...(this.from() ? { from: this.format.at(this.from()).toISOString() } : {}), ...(end ? { to: end } : {}),
    };
    const ask = (cursor?: string) => this.sdk.get<EvidencePage>(EVIDENCE, { query: cursor ? { ...query, cursor } : query });
    const all = ask().pipe(expand(page => (page.next_cursor ? ask(page.next_cursor) : EMPTY)), reduce((lines, page) => [...lines, ...page.items], [] as unknown[]));
    const got = await this.work.run(all, lines => this.lang.translate('aiGovernance.downloaded', { count: lines.length, n: this.format.number(lines.length) }));
    if (got?.answer.length) saveFile(`ai-evidence-${kind}.json`, JSON.stringify(got.answer, null, 2), 'application/json');
  }
}
