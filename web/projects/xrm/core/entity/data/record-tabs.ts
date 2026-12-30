/** One tab a form declares in `defineTabs()`. */
export interface XrmFormTabDef {
  id: string;
  label: string;
  icon: string;
}

/**
 * The tabs every record can carry beside its form's own: what was done and
 * said about it, its files and notes, what it is linked to, who approved,
 * changed or may see it, and a few that only one record type has. A form
 * takes them all, or some, with `recordTabDefs`; `RecordTabPanelsComponent`
 * draws them.
 */
export type RecordTabId =
  'documents' | 'communications' | 'notes' | 'activities' | 'consent' | 'relationships'
  | 'timeline' | 'history' | 'approvals' | 'sharing' | 'golden' | 'fulfilment' | 'lines' | 'team' | 'splits'
  | 'convert' | 'whitespace' | 'segment' | 'nurture';

/** Every record tab, the ones people open most first: what does not fit is under "More". */
export const RECORD_TAB_IDS: readonly RecordTabId[] = [
  'lines', 'convert', 'whitespace', 'segment', 'fulfilment',
  'activities', 'communications', 'documents', 'notes',
  'team', 'splits', 'nurture', 'timeline', 'relationships', 'approvals', 'history', 'sharing', 'consent',
];

const ICONS: Record<RecordTabId, string> = {
  documents:      'las la-folder-open',
  communications: 'las la-envelope',
  notes:          'las la-sticky-note',
  activities:     'las la-tasks',
  consent:        'las la-check-circle',
  relationships:  'las la-project-diagram',
  timeline:       'las la-stream',
  history:        'las la-history',
  approvals:      'las la-user-check',
  sharing:        'las la-share-alt',
  golden:         'las la-fingerprint',
  fulfilment:     'las la-truck',
  lines:          'las la-list',
  team:           'las la-users',
  splits:         'las la-chart-pie',
  convert:        'las la-arrow-right',
  whitespace:     'las la-th',
  segment:        'las la-filter',
  nurture:        'las la-paper-plane',
};

const LABEL_KEYS: Record<RecordTabId, string> = {
  documents:      'xrmForm.tabs.documents',
  communications: 'xrmForm.tabs.communications',
  notes:          'xrmForm.tabs.notes',
  activities:     'xrmForm.tabs.activities',
  consent:        'xrmForm.tabs.consent',
  relationships:  'xrmForm.tabs.relationships',
  timeline:       'xrmForm.tabs.timeline',
  history:        'xrmForm.tabs.history',
  approvals:      'xrmForm.tabs.approvals',
  sharing:        'xrmForm.tabs.sharing',
  golden:         'xrmForm.tabs.golden',
  fulfilment:     'xrmForm.tabs.fulfilment',
  lines:          'xrmForm.tabs.lines',
  team:           'xrmForm.tabs.team',
  splits:         'xrmForm.tabs.splits',
  convert:        'xrmForm.tabs.convert',
  whitespace:     'xrmForm.tabs.whitespace',
  segment:        'xrmForm.tabs.segment',
  nurture:        'xrmForm.tabs.nurture',
};

/**
 * Whether a tab says nothing on this record type: a document is not attached
 * to itself and a note takes no notes, and some tabs belong to one record type
 * only.
 */
function hiddenOn(tab: RecordTabId, entityName: string): boolean {
  switch (tab) {
    case 'documents': return entityName === 'attome_document';
    case 'notes':     return entityName === 'note';
    case 'activities': return entityName === 'activity';
    // F6-T17: a sales order's fulfilment, line by line; only orders have it.
    case 'fulfilment': return entityName !== 'order';
    // D6-T10: an opportunity's lines.
    case 'lines':      return entityName !== 'opportunity';
    // D7-T7: an opportunity's team and credit splits.
    case 'team':       return entityName !== 'opportunity';
    case 'splits':     return entityName !== 'opportunity';
    // D3-T3: a lead's conversion.
    case 'convert':    return entityName !== 'lead';
    // D27-T2: an account plan's whitespace grid.
    case 'whitespace': return entityName !== 'account_plan';
    // E7-T12: a marketing list's counts, sample and uses.
    case 'segment':    return entityName !== 'marketing_list';
    // E9-T11: a lead's or contact's nurture and hand-offs.
    case 'nurture':    return entityName !== 'lead' && entityName !== 'contact';
    default:          return false;
  }
}

/** The tabs of a deal that belong to a feature somebody has to switch on. */
const FEATURES: Readonly<Record<string, string>> = { lines: 'sales.opportunity_lines', team: 'sales.deal_teams', splits: 'sales.splits' };

/** The feature without which a tab is not there; null for one that always is. */
export function featureOfTab(entityName: string, id: string): string | null {
  return entityName === 'opportunity' && Object.hasOwn(FEATURES, id) ? FEATURES[id] : null;
}

/** The fields somebody is reached by. */
const REACHED_BY: ReadonlySet<string> = new Set(['email', 'phone', 'mobile_phone', 'mobile']);

/** Consent is asked of somebody who can be written to or called, a contact or a company, not of an invoice. */
export function withoutConsent(tabs: XrmFormTabDef[], fields: readonly { name: string }[] | undefined): XrmFormTabDef[] {
  return fields?.some(field => REACHED_BY.has(field.name)) ? tabs : tabs.filter(tab => tab.id !== 'consent');
}

/** Whether what stands in a record tab is changed and saved with the record, as a deal's lines are. */
export function changesWithRecord(id: string): boolean { return id === 'lines'; }

/** Whether a tab is one of the record's, not of its form. */
export function isRecordTab(id: string): boolean {
  return id === 'golden' || (RECORD_TAB_IDS as readonly string[]).includes(id);
}

/**
 * The record tabs `entityName`'s form should show, restricted to `include`
 * (every record tab by default) and always in `RECORD_TAB_IDS` order.
 * `translate` resolves the labels — pass `LangService.translate` so that,
 * called from `defineTabs()` inside the base class's `tabs` computed, the
 * labels follow a language switch.
 */
export function recordTabDefs(
  entityName: string,
  translate: (key: string) => string,
  include: readonly RecordTabId[] = RECORD_TAB_IDS,
): XrmFormTabDef[] {
  return RECORD_TAB_IDS
    .filter(id => include.includes(id) && !hiddenOn(id, entityName))
    .map(id => ({ id, label: translate(LABEL_KEYS[id]), icon: ICONS[id] }));
}

/**
 * L1-T9: a master entity's form gains the Sources tab (values with
 * their sources, pins, contributions) after its record tabs. Not in
 * `RECORD_TAB_IDS`: it depends on the entity being master data, which only
 * the loaded schema says, so the form base adds it here. A form that shows
 * no record tabs gets none.
 */
export function withGoldenTab(
  tabs: XrmFormTabDef[],
  isMaster: boolean,
  translate: (key: string) => string,
): XrmFormTabDef[] {
  const hasRecordTabs = tabs.some(t => isRecordTab(t.id));
  if (!isMaster || !hasRecordTabs || tabs.some(t => t.id === 'golden')) return tabs;
  return [...tabs, { id: 'golden', label: translate(LABEL_KEYS.golden), icon: ICONS.golden }];
}
