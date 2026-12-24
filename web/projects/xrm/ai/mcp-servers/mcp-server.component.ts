import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { RISKS, type Risk } from '../words';
import type { McpServer } from './mcp-servers.component';

/** A tool of another program (`mcp_client::McpToolView`). */
export interface McpTool {
  id: string;
  name: string;
  /** That program's own words: nobody here has checked them. */
  description: string | null;
  risk: Risk;
  is_enabled: boolean;
}

/** One other program: its tools, and which of them agents may use. */
@Component({
  selector: 'xrm-ai-mcp-server',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MessageComponent, MomentPipe, OutcomeComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="server()?.name ?? ('aiMcp.one' | translate)" [crumb]="'aiMcp.title' | translate" crumbLink="/xrm/ai/mcp">
        @if (server(); as now) { <button type="button" class="btn" [class.btn-primary]="!now.tools_imported_at" data-import [disabled]="work.busy()" (click)="read(now)">{{ (now.tools_imported_at ? 'aiMcp.importAgain' : 'aiMcp.import') | translate }}</button> }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (server(); as now) {
        <section class="card">
          <dl class="facts">
            <dt>{{ 'aiMcp.address' | translate }}</dt><dd><code dir="ltr">{{ now.url }}</code></dd>
            <dt>{{ 'aiMcp.where' | translate }}</dt><dd>{{ (now.allow_external ? 'aiMcp.outside' : 'aiMcp.inside') | translate }}@if (now.has_credential) {<br /><span class="hint">{{ 'aiMcp.hasToken' | translate }}</span>}</dd>
            <dt>{{ 'aiMcp.read' | translate }}</dt><dd>{{ now.tools_imported_at ? (now.tools_imported_at | moment) : ('aiMcp.never' | translate) }}</dd>
          </dl>
        </section>
        <div class="lead"><h2>{{ 'aiMcp.tools' | translate }}</h2><p class="muted">{{ 'aiMcp.itSays' | translate }}</p></div>
        <base-data-table testId="mcp-tools" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'aiMcp.tools' | translate"
                         [emptyHeading]="'aiMcp.noTools' | translate" [emptyText]="'aiMcp.noToolsText' | translate">
          <ng-template [baseCell]="found.value()" column="risk" let-row>
            <select data-risk [attr.aria-label]="('aiMcp.may' | translate) + ' ' + row.name" [disabled]="work.busy()" (change)="setRisk(row, $any($event.target).value)">
              @for (one of risks; track one) { <option [value]="one" [selected]="one === row.risk">{{ 'aiMcp.tiers.' + one | translate }}</option> }
            </select>
          </ng-template>
          <ng-template [baseCell]="found.value()" column="is_enabled" let-row>
            <input type="checkbox" role="switch" data-on [attr.aria-label]="('aiMcp.on' | translate) + ' ' + row.name" [checked]="row.is_enabled" [disabled]="work.busy()" (change)="turn(row, $any($event.target))" />
          </ng-template>
        </base-data-table>
      } @else if (error() || server() === undefined) { <base-message kind="error" [text]="error()" [canRetry]="!!error()" (retry)="changed.emit()" /> }
      @else { <base-message kind="loading" /> }
    </section>
  `,
  styles: '.lead :is(h2, p) { margin: 0; }',
})
export class AiMcpServerComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  /** `null` while it is on its way, `undefined` when there is no such one. */
  readonly server = input.required<McpServer | null | undefined>();
  readonly error = input<string | null>(null);
  readonly changed = output<void>();

  protected readonly risks = RISKS;
  private readonly turnCount = signal(0);
  protected readonly found = answerTo(() => { const id = this.server()?.id; return id ? { id, turn: this.turnCount() } : null; }, ({ id }) => this.sdk.getAllPages<McpTool>(`${this.at(id)}/tools`));
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<McpTool>[]>(() => [
    { key: 'name', label: this.say('tool'), note: row => row.description },
    { key: 'risk', label: this.say('may'), value: row => this.say(`tiers.${row.risk}`) },
    { key: 'is_enabled', label: this.say('on') },
  ]);

  protected reload(): void { this.turnCount.update(turn => turn + 1); }

  protected async read(server: McpServer): Promise<void> {
    if (await this.work.run(this.sdk.post(`${this.at(server.id)}/import`, { body: {} }), this.say('imported'))) this.changed.emit();
  }

  protected async setRisk(tool: McpTool, risk: Risk): Promise<void> { await this.keep(tool, risk, tool.is_enabled, 'changed'); }

  /** The switch shows what the server says, not the click. */
  protected async turn(tool: McpTool, field: HTMLInputElement): Promise<void> {
    const on = field.checked;
    field.checked = !on;
    await this.keep(tool, tool.risk, on, on ? 'switchedOn' : 'switchedOff');
  }

  private async keep(tool: McpTool, risk: Risk, enabled: boolean, said: string): Promise<void> {
    const server = this.server();
    if (server) await this.work.run(this.sdk.put(`${this.at(server.id)}/tools/${encodeURIComponent(tool.name)}`, { body: { risk, enabled } }), this.say(said, { name: tool.name }));
  }

  private at(id: string): string { return `/api/v1/admin/mcp-servers/${encodeURIComponent(id)}`; }
  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`aiMcp.${key}`, values); }
}
