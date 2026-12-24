import type { OidcPresetItem, OidcProviderItem } from '../security-admin.service';

/** The settings of a sign-in provider as its form holds them. */
export interface OidcDraft {
  preset: string;
  key: string;
  display_name: string;
  display_name_ar: string;
  issuer: string;
  client_id: string;
  client_secret: string;
  /** Separated by spaces. */
  scopes: string;
  /** Separated by commas. */
  tenant_allowlist: string;
  link_mode: 'link_only' | 'create' | string;
  default_role_ref: string | null;
  trusted_for_mfa: boolean;
  enabled: boolean;
  /** Which of the provider's claims fills which field, as JSON. */
  claim_map: string;
}

export function emptyDraft(): OidcDraft {
  return {
    preset: '', key: '', display_name: '', display_name_ar: '', issuer: '', client_id: '',
    client_secret: '', scopes: 'openid email profile', tenant_allowlist: '', link_mode: 'link_only',
    default_role_ref: null, trusted_for_mfa: false, enabled: true, claim_map: '{}',
  };
}

/** A stored provider as a draft; its secret is never read back. */
export function draftOf(p: OidcProviderItem): OidcDraft {
  return {
    preset: p.preset ?? '', key: p.key, display_name: p.display_name, display_name_ar: p.display_name_ar ?? '',
    issuer: p.issuer, client_id: p.client_id, client_secret: '', scopes: (p.scopes ?? []).join(' '),
    tenant_allowlist: (p.tenant_allowlist ?? []).join(', '), link_mode: p.link_mode,
    default_role_ref: p.default_role_ref ?? null, trusted_for_mfa: p.trusted_for_mfa, enabled: p.enabled,
    claim_map: JSON.stringify(p.claim_map ?? {}, null, 2),
  };
}

/** What is known about a provider filled in: what was typed already stays. */
export function applyPreset(draft: OidcDraft, preset: OidcPresetItem): OidcDraft {
  return {
    ...draft,
    preset: preset.key,
    key: draft.key || preset.key,
    display_name: draft.display_name || preset.display_name,
    issuer: draft.issuer || preset.issuer_template,
    scopes: (preset.scopes ?? []).join(' '),
    claim_map: JSON.stringify(preset.claim_map ?? {}, null, 2),
  };
}

function words(text: string, separator: RegExp): string[] {
  return text.split(separator).map(word => word.trim()).filter(Boolean);
}

/** What is sent for a draft, or the text that says what is wrong with it. A secret left empty keeps the stored one. */
export function bodyOf(draft: OidcDraft, creating: boolean): { body: Record<string, unknown> } | { invalid: string } {
  let claimMap: unknown;
  try {
    claimMap = JSON.parse(draft.claim_map || '{}');
  } catch {
    return { invalid: 'oidcAdmin.invalidClaimMap' };
  }
  if (typeof claimMap !== 'object' || claimMap === null || Array.isArray(claimMap)) return { invalid: 'oidcAdmin.invalidClaimMap' };
  if (!draft.display_name.trim() || !draft.issuer.trim() || !draft.client_id.trim()) return { invalid: 'oidcAdmin.required' };
  if (creating && (!draft.key.trim() || !draft.client_secret)) return { invalid: 'oidcAdmin.required' };
  // The part of the address a person has to fill in: `{tenant}`.
  if (/[{}]/.test(draft.issuer)) return { invalid: 'oidcAdmin.issuerTemplate' };
  return {
    body: {
      display_name: draft.display_name.trim(),
      display_name_ar: draft.display_name_ar.trim() || null,
      issuer: draft.issuer.trim(),
      client_id: draft.client_id.trim(),
      scopes: words(draft.scopes, /\s+/),
      tenant_allowlist: words(draft.tenant_allowlist, /,/),
      link_mode: draft.link_mode,
      default_role_ref: draft.default_role_ref || null,
      trusted_for_mfa: draft.trusted_for_mfa,
      enabled: draft.enabled,
      claim_map: claimMap,
      ...(creating ? { key: draft.key.trim(), preset: draft.preset || null } : {}),
      ...(draft.client_secret ? { client_secret: draft.client_secret } : {}),
    },
  };
}
