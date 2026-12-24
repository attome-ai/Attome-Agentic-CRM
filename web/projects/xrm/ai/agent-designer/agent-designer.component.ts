import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiComponents, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, type PickChoice, PickListComponent, StatusComponent } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { DefinitionPage, type ModelCommand, type ObjectVersion } from '@attome/xrm/model';
import { type Observable, of } from 'rxjs';

import { CapabilityPickerComponent } from '../components/capability-picker/capability-picker.component';
import { AiActionsService } from '../services/ai-actions.service';
import {
  type AgentDraft, type Contract, DAILY_CLASSES, type DailyClass, type Definition, EMPTY_CONTRACT, LANGUAGES, MOST_ACTIONS, after, agentFrom, commandsFor, contractFault, partOf,
} from './agent-draft';
import { AgentTestsComponent } from './agent-tests.component';

/** What a number field holds; null while it is empty or no number. */
const typed = (text: string): number | null => (text.trim() && Number.isFinite(Number(text)) ? Number(text) : null);

/**
 * Makes an agent: what it is and should do, what it may use, how it answers
 * and how much it may do in a day. It is kept as a draft until it is published.
 * What an agent's definition also holds but nothing acts on (who it runs as,
 * its channels, its own steps and tokens) is not asked for, and stays as it is.
 */
@Component({
  selector: 'xrm-agent-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AgentTestsComponent, CapabilityPickerComponent, MessageComponent, PageHeaderComponent, PickListComponent, RecordPickerComponent, StatusComponent, TranslatePipe,
  ],
  templateUrl: './agent-designer.component.html',
})
export class AgentDesignerComponent extends DefinitionPage {
  private readonly sdk = inject(SdkService);
  private readonly actionList = inject(AiActionsService);
  protected readonly format = inject(LocalFormat);
  protected readonly kind = 'agent';
  protected readonly dailyClasses = DAILY_CLASSES;
  protected readonly most = MOST_ACTIONS;

  readonly agent = signal<AgentDraft>(agentFrom(null));
  /** The definition as the server keeps it, with what this page does not show. */
  private stored: Definition = {};
  private sent: ModelCommand[] = [];
  private using = false;

  protected readonly actions = answerTo(() => true, () => this.actionList.listActions());
  readonly choices = computed<PickChoice[]>(() => (this.all() ?? []).map(one => ({
    id: one.id, name: one.name, note: one.published === false || one.state === 'draft' ? this.stateWords(one.published !== false) : '',
  })));
  /** Some version of it is in use. */
  private readonly inUse = computed(() => this.all()?.some(one => one.id === this.wanted() && one.published !== false) ?? false);
  protected readonly state = computed(() => this.stateWords(this.inUse()));
  protected readonly languages = computed(() => {
    const names = new Intl.DisplayNames(this.lang.intlLocale(), { type: 'language' });
    return LANGUAGES.map(code => ({ code, name: names.of(code) ?? code }));
  });

  private readonly turn = signal(0);
  private readonly usage = answerTo(() => (this.inUse() ? { id: this.wanted() ?? '', turn: this.turn() } : null),
    ({ id }) => this.sdk.get<ApiComponents['schemas']['AgentUsageResponse']>(`/api/v1/admin/ai/agents/${encodeURIComponent(id)}/usage`));
  /** What it did today, by kind; nothing while it is not in use. */
  protected readonly today = computed(() => new Map(this.usage.value()?.items.map(one => [one.class, this.format.number(one.used)])));

  protected readonly fault = computed(() => contractFault(this.agent().handoff));
  protected readonly tooMany = computed(() => this.agent().tools.length - MOST_ACTIONS);
  protected readonly blocked = computed(() => this.saving() || this.fault() !== null || this.tooMany() > 0);

  private stateWords(inUse: boolean): string { return this.lang.translate(inUse ? 'agentDesigner.newer' : 'agentDesigner.draft'); }

  protected override show(object: ObjectVersion | null): void {
    this.stored = partOf(object?.doc);
    this.agent.set(agentFrom(object?.doc));
  }

  protected override written(): string { return JSON.stringify([this.name(), this.agent()]); }
  protected override mayUse(): Observable<boolean> { return of(this.using); }
  protected override afterKept(): void { this.stored = after(this.stored, this.sent); }
  protected override used(): void { this.turn.update(n => n + 1); }

  update(part: Partial<AgentDraft>): void { this.agent.update(now => ({ ...now, ...part })); }

  protected setDaily(kind: DailyClass, text: string): void {
    const { [kind]: _, ...others } = this.agent().daily;
    const most = typed(text);
    this.update({ daily: most === null ? others : { ...others, [kind]: most } });
  }

  protected setDiscount(text: string): void { this.update({ discount: typed(text) }); }

  protected setHandoff(on: boolean): void { this.update({ handoff: on ? { input: EMPTY_CONTRACT, output: EMPTY_CONTRACT } : null }); }

  protected write(side: keyof Contract, text: string): void {
    const now = this.agent().handoff;
    if (now) this.update({ handoff: { ...now, [side]: text } });
  }

  /** Keeps it as a draft, and publishes it when asked to. */
  save(publish: boolean): void {
    if (this.blocked()) return;
    this.using = publish;
    this.sent = commandsFor(this.agent(), this.stored);
    this.put(this.sent);
  }
}
