import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { type Tone, stateText } from '@attome/base/ui';

/** Whether messages for one purpose may go out one way. */
export interface ChannelConsent {
  readonly channel: string;
  /** Null when nobody ever said yes or no. */
  readonly allowed: boolean | null;
  readonly since: string | null;
  readonly source: string | null;
  /** The person's company opted out, for everybody there. */
  readonly by_company: boolean;
}

export interface PurposeConsent {
  readonly id: string;
  readonly key: string;
  readonly description: string | null;
  readonly channels: readonly ChannelConsent[];
}

/** One thing that was said, or that became of it. */
export interface ConsentChange {
  readonly id: string;
  readonly purpose_key: string;
  /** `any`: every way. */
  readonly channel: string;
  readonly granted: boolean;
  readonly source: string;
  readonly occurred_at: string;
  readonly recorded_by: string | null;
  /** The consent record with its evidence. */
  readonly consent_id: string | null;
}

/** What one record's person allows (`GET /api/v1/consents/status`). */
export interface ConsentStatus {
  /** They asked that their data not be used: nothing goes out to them, whatever they allow. */
  readonly restricted: boolean;
  readonly purposes: readonly PurposeConsent[];
  /** The newest ones. */
  readonly history: readonly ConsentChange[];
  readonly history_total: number;
}

/** The ways a person is reached, all of them first. */
export const WAYS = ['any', 'email', 'sms', 'whatsapp', 'phone', 'ads'] as const;

const STATES = ['allowed', 'withdrawn', 'company', 'open'] as const;
export type ConsentState = (typeof STATES)[number];
export const LOOKS: Readonly<Record<ConsentState, { tone: Tone; icon: string }>> = {
  allowed: { tone: 'good', icon: 'las la-check' },
  withdrawn: { tone: 'danger', icon: 'las la-ban' },
  company: { tone: 'danger', icon: 'las la-ban' },
  open: { tone: 'neutral', icon: '' },
};

/** The ways that have the same answer since the same day. */
export interface ConsentGroup {
  readonly state: ConsentState;
  readonly day: string;
  readonly ways: readonly string[];
}

function stateOf(one: ChannelConsent): ConsentState {
  if (one.allowed === null) return 'open';
  if (one.allowed) return 'allowed';
  return one.by_company ? 'company' : 'withdrawn';
}

/** A purpose's ways put together by what was said of them, what is allowed first. */
export function groupsOf(channels: readonly ChannelConsent[], dayOf: (moment: string) => string): ConsentGroup[] {
  const groups = new Map<string, { state: ConsentState; day: string; ways: string[] }>();
  for (const one of channels) {
    const [state, day] = [stateOf(one), one.since ? dayOf(one.since) : ''];
    const group = groups.get(`${state} ${day}`) ?? { state, day, ways: [] };
    group.ways.push(one.channel);
    groups.set(`${state} ${day}`, group);
  }
  return [...groups.values()].sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || b.day.localeCompare(a.day));
}

/** The purposes the product itself asks for; any other is named by its key. */
const PURPOSES: ReadonlySet<string> = new Set(['marketing', 'order_updates', 'sales_calls', 'sales_outreach', 'surveys']);
const SOURCES: ReadonlySet<string> = new Set([
  'staff', 'form', 'web_form', 'import', 'api', 'double_opt_in', 'preference_centre', 'sms_stop', 'whatsapp_stop', 'complaint', 'expiry', 'erasure',
]);

/** Consent in the reader's words. */
@Injectable({ providedIn: 'root' })
export class ConsentWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  purpose(key: string): string {
    return PURPOSES.has(key) ? this.lang.translate(`consents.purpose.${key}`) : stateText(this.lang, key);
  }

  /** A way by itself: "Email", "Every way". */
  way(channel: string): string {
    return capital(this.wayInText(channel));
  }

  source(code: string): string {
    return SOURCES.has(code) ? this.lang.translate(`consents.source.${code}`) : stateText(this.lang, code);
  }

  /** "Allowed since 12 Oct 2026", or "Email and phone allowed since …" where that is not true of every way. */
  group({ state, day, ways }: ConsentGroup, every: boolean): string {
    const when = { day: this.format.day(day) };
    if (every) return this.lang.translate(`consents.every.${state}`, when);
    return this.lang.translate(`consents.some.${state}`, { ways: capital(this.format.list(ways.map(way => this.wayInText(way)))), ...when });
  }

  private wayInText(channel: string): string {
    return (WAYS as readonly string[]).includes(channel) ? this.lang.translate(`consents.way.${channel}`) : stateText(this.lang, channel);
  }
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
