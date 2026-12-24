import { computed, inject } from '@angular/core';
import { LangService, SdkService, compareText } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

/** What an action may do, from the least to the most. */
export const RISKS = ['read', 'reversible', 'consequential'] as const;
export type Risk = (typeof RISKS)[number];

/** Where an agent talks to somebody. */
const PLACES = new Set(['internal', 'webchat', 'mcp', 'workflow', 'whatsapp', 'sms', 'delegate']);

/** What an action may do, in words. */
export function riskWords(lang: LangService, risk: string): string {
  const known = RISKS.find(one => one === risk.toLowerCase());
  return known ? lang.translate(`aiWords.risk.${known}`) : risk;
}

/** Where an agent talks to somebody, in words. */
export function placeWords(lang: LangService, place: string): string {
  return PLACES.has(place) ? lang.translate(`aiWords.place.${place}`) : place;
}

/**
 * The agents of this deployment, to pick one and to name the ones a list
 * speaks of. An agent that is gone, or that the reader may not see, is "An agent".
 */
export function publishedAgents() {
  const sdk = inject(SdkService);
  const lang = inject(LangService);
  const found = answerTo(() => true, () => sdk.getAllPages<{ id: string; name: string }>('/api/v1/admin/model/agent'));
  const byId = computed(() => new Map((found.value() ?? []).map(one => [one.id, one.name])));
  return {
    options: computed<ComboOption[]>(() => [...byId()].map(([value, label]) => ({ value, label })).sort((a, b) => compareText(a.label, b.label))),
    name: (id: string | null | undefined): string => (id && byId().get(id)) || lang.translate('aiWords.agentGone'),
  };
}
