import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { AiMcpServerComponent } from './mcp-server.component';

/** Another program whose tools agents may use (`mcp_client::McpServerView`). */
export interface McpServer {
  id: string;
  name: string;
  url: string;
  allow_external: boolean;
  has_credential: boolean;
  tools_imported_at: string | null;
}

const MCP_SERVERS = '/api/v1/admin/mcp-servers';

/** The other programs whose tools agents may use; one of them at `?id=`. */
@Component({
  selector: 'xrm-ai-mcp-servers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiMcpServerComponent, DataTableComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, TranslatePipe],
  template: `
    @if (id(); as one) { <xrm-ai-mcp-server [server]="server(one)" [error]="found.error()" (changed)="reload()" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'aiMcp.title' | translate" [lead]="'aiMcp.lead' | translate">
          @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="start()">{{ 'aiMcp.add' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="mcp-servers" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'aiMcp.title' | translate"
                         [emptyHeading]="'aiMcp.none' | translate" [emptyText]="'aiMcp.noneText' | translate">
          <button emptyAction type="button" class="btn btn-primary" data-new (click)="start()">{{ 'aiMcp.add' | translate }}</button>
        </base-data-table>
      </section>
      @if (adding()) {
        <base-modal side testId="mcp-server" [open]="true" [heading]="'aiMcp.add' | translate" (closed)="adding.set(false)">
          <form id="mcp-server-form" class="field-stack" (submit)="$event.preventDefault(); add()">
            <base-outcome [work]="work" />
            <label class="field"><span>{{ 'aiMcp.name' | translate }}</span><input type="text" required maxlength="100" data-name [value]="name()" (input)="name.set($any($event.target).value)" /></label>
            <label class="field"><span>{{ 'aiMcp.address' | translate }}</span><input type="url" required dir="ltr" placeholder="https://" data-url [value]="url()" (input)="url.set($any($event.target).value)" /></label>
            <div>
              <label class="checkbox-row"><input type="checkbox" data-outside [checked]="outside()" (change)="outside.set($any($event.target).checked)" />{{ 'aiMcp.external' | translate }}</label>
              <p class="hint">{{ 'aiMcp.externalHint' | translate }}</p>
            </div>
            <label class="field"><span>{{ 'aiMcp.token' | translate }}</span><input type="password" autocomplete="off" dir="ltr" data-token [value]="token()" (input)="token.set($any($event.target).value)" /></label>
          </form>
          <ng-container modalActions>
            <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
            <button type="submit" form="mcp-server-form" class="btn btn-primary" data-save [disabled]="work.busy() || !name().trim() || !url().trim()">{{ 'aiMcp.save' | translate }}</button>
          </ng-container>
        </base-modal>
      }
    }
  `,
})
export class AiMcpServersComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();

  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<McpServer>(MCP_SERVERS));
  protected readonly work = pageWork(() => this.reload());
  protected readonly adding = signal(false);
  protected readonly name = signal('');
  protected readonly url = signal('');
  protected readonly token = signal('');
  protected readonly outside = signal(false);
  protected readonly columns = computed<DataColumn<McpServer>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiMcp.${key}`);
    return [
      { key: 'name', label: say('name'), link: row => `/xrm/ai/mcp?id=${row.id}` },
      { key: 'url', label: say('address'), kind: 'code' },
      { key: 'allow_external', label: say('where'), value: row => say(row.allow_external ? 'outside' : 'inside') },
      { key: 'tools_imported_at', label: say('read'), kind: 'ago' },
    ];
  });

  /** The one the address names; `null` while the list is on its way, `undefined` when there is no such one. */
  protected readonly server = (id: string) => { const all = this.found.value(); return all && all.find(one => one.id === id); };
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected start(): void {
    this.work.clear();
    for (const one of [this.name, this.url, this.token]) one.set('');
    this.outside.set(false);
    this.adding.set(true);
  }

  /** The new server opens at once: its tools are read there. */
  protected async add(): Promise<void> {
    const token = this.token().trim();
    const body = { name: this.name().trim(), url: this.url().trim(), allow_external: this.outside(), ...(token ? { credential: token } : {}) };
    const made = await this.work.run(this.sdk.post<McpServer>(MCP_SERVERS, { body }));
    if (!made) return;
    this.adding.set(false);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id: made.answer.id } });
  }
}
