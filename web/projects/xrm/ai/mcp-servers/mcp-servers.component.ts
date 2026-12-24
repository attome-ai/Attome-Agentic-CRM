import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiError, LangService, type Page, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';

/** `mcp_client::McpServerView`. */
export interface McpServer {
  id:                string;
  name:              string;
  url:               string;
  allow_external:    boolean;
  has_credential:    boolean;
  tools_imported_at: string | null;
}

/** `mcp_client::McpToolView`. */
export interface McpTool {
  id:           string;
  name:         string;
  /** The outside server's own words: shown as untrusted text. */
  description:  string | null;
  risk:         'read' | 'reversible' | 'consequential';
  is_enabled:   boolean;
}

export const MCP_TIERS = ['read', 'reversible', 'consequential'] as const;

/**
 * Outside MCP servers (roadmap N13-T1): register a server, import its
 * tools, then review each one — its description is the server's own and
 * untrusted — set its tier and enable it. Agents reach enabled tools through
 * `mcp.tools` and `mcp.call.*`. Logical CSS only.
 */
@Component({
  selector:        'xrm-ai-mcp-servers',
  standalone:      true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  templateUrl:     './mcp-servers.component.html',
  styleUrls:       ['./mcp-servers.component.css'],
})
export class AiMcpServersComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);

  readonly tiers   = MCP_TIERS;
  readonly servers = signal<McpServer[]>([]);
  readonly tools   = signal<Record<string, McpTool[]>>({});
  readonly error   = signal<string | null>(null);
  readonly busy    = signal(false);
  readonly newName = signal('');
  readonly newUrl  = signal('');
  readonly newToken = signal('');
  readonly newExternal = signal(false);

  ngOnInit(): void { this.load(); }

  load(): void {
    this.sdk.get<Page<McpServer>>('/api/v1/admin/mcp-servers').subscribe({
      next: page => this.servers.set(page.items ?? []),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  register(): void {
    const name = this.newName().trim();
    const url = this.newUrl().trim();
    if (!name || !url) return;
    this.busy.set(true);
    this.error.set(null);
    const token = this.newToken().trim();
    this.sdk.post<McpServer>(
      '/api/v1/admin/mcp-servers',
      { body: {
      name, url, allow_external: this.newExternal(), ...(token ? { credential: token } : {}),
    } },
    ).subscribe({
      next: () => {
        this.busy.set(false);
        this.newName.set(''); this.newUrl.set(''); this.newToken.set(''); this.newExternal.set(false);
        this.load();
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  loadTools(server: McpServer): void {
    this.sdk.get<Page<McpTool>>(`/api/v1/admin/mcp-servers/${encodeURIComponent(server.id)}/tools`).subscribe({
      next: page => this.tools.set({ ...this.tools(), [server.id]: page.items ?? [] }),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  importTools(server: McpServer): void {
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<Page<McpTool>>(`/api/v1/admin/mcp-servers/${encodeURIComponent(server.id)}/import`, { body: {} }).subscribe({
      next: page => {
        this.busy.set(false);
        this.tools.set({ ...this.tools(), [server.id]: page.items ?? [] });
        this.load();
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  setTool(server: McpServer, tool: McpTool, risk: string, enabled: boolean): void {
    this.sdk.put<void>(
      `/api/v1/admin/mcp-servers/${encodeURIComponent(server.id)}/tools/${encodeURIComponent(tool.name)}`,
      { body: { risk, enabled } },
    ).subscribe({
      next: () => this.loadTools(server),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
