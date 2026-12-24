import { Injectable, inject } from '@angular/core';
import { ATTOME_CONFIG, type Page, SdkService } from '@attome/base';
import { type Observable, map } from 'rxjs';

const ROOT = '/api/v1/admin/integrations';

/** What happens when somebody writes whom nobody knows yet. */
export const UNKNOWN_SENDERS = ['lead', 'contact', 'none'] as const;
export type UnknownSender = typeof UNKNOWN_SENDERS[number];

export interface WhatsAppNumber {
  id: string;
  name: string;
  phone_number_id: string | null;
  waba_id: string | null;
  templates: number;
  synced_at: string | null;
}

/** One part of a template's text as Meta describes it. */
export interface TemplatePart {
  type: string;
  text?: string;
  buttons?: { text?: string }[];
}

export interface WhatsAppTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  components: TemplatePart[];
  /** The gaps in its text, as `body.1`. */
  variables: string[];
  /** The contact's field for each gap. */
  variable_map: Record<string, string>;
  row_version: number;
}

/** What Meta has to be given so that messages arrive here. */
export interface MetaSide {
  address: string;
  token: string;
}

/** What is typed in to connect a number. */
export interface NewNumber {
  name: string;
  phone: string;
  account: string;
  accessToken: string;
  appSecret: string;
  unknown: UnknownSender;
}

@Injectable({ providedIn: 'root' })
export class WhatsAppService {
  private readonly sdk = inject(SdkService);
  private readonly config = inject(ATTOME_CONFIG);

  numbers(): Observable<WhatsAppNumber[]> { return this.sdk.get<Page<WhatsAppNumber>>(`${ROOT}/whatsapp/numbers`).pipe(map(page => page.items)); }
  connect(number: NewNumber, runsAs: string): Observable<{ id: string }> { return this.sdk.post<{ id: string }>(`${ROOT}/systems`, { body: systemOf(number, runsAs) }); }
  /** Reads the approved templates from Meta. */
  fetch(id: string): Observable<{ added: number; updated: number; removed: number }> { return this.sdk.post(`${ROOT}/whatsapp/${id}/templates/sync`); }
  templates(id: string): Observable<WhatsAppTemplate[]> { return this.sdk.get<Page<WhatsAppTemplate>>(`${ROOT}/whatsapp/${id}/templates`).pipe(map(page => page.items)); }
  fill({ id, row_version }: WhatsAppTemplate, variable_map: Record<string, string>): Observable<WhatsAppTemplate> {
    return this.sdk.put<WhatsAppTemplate>(`${ROOT}/whatsapp/templates/${id}/variables`, { body: { variable_map } }, { ifMatch: row_version });
  }

  /** The address and the word Meta asks for; nothing when the connection was made without them. */
  metaSide(id: string): Observable<MetaSide | null> {
    return this.sdk.get<{ config?: string | null }>(`/api/v1/integration_system/${id}`).pipe(map(({ config }) => {
      const { inbound_key, verify_token } = settingsOf(config);
      return inbound_key && verify_token ? { address: new URL(`/api/v1/whatsapp/${encodeURIComponent(inbound_key)}`, this.config.apiUrl || location.origin).href, token: verify_token } : null;
    }));
  }
}

function settingsOf(config: string | null | undefined): { inbound_key?: string; verify_token?: string } {
  try { return JSON.parse(config || '{}'); } catch { return {}; }
}

/** The connection that makes a number: the two secrets go into the store, the rest stays readable. */
export function systemOf(number: NewNumber, runsAs: string): Record<string, unknown> {
  const word = () => crypto.randomUUID().replaceAll('-', '');
  return {
    name: number.name.trim(), kind: 'channel', base_url: 'https://graph.facebook.com', auth_type: 'api_key', service_principal_ref: runsAs,
    config: JSON.stringify({ social: 'whatsapp', phone_number_id: number.phone.trim(), waba_id: number.account.trim(), verify_token: word(), inbound_key: word(), unknown_sender: number.unknown }),
    credential_value: JSON.stringify({ access_token: number.accessToken.trim(), app_secret: number.appSecret.trim() }),
  };
}
