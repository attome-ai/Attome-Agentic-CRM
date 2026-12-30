import { DOCUMENT, NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Type, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { UnsavedWork } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { RecordTabId, XrmFormTabDef } from '@attome/xrm/core/entity/data';

/** Where each tab's panel lives: its code is fetched when the tab is first opened. */
const PANELS: Readonly<Record<RecordTabId, () => Promise<Type<unknown>>>> = {
  activities:     () => import('@attome/xrm/core/entity/tabs').then(m => m.ActivitiesPanelComponent),
  communications: () => import('@attome/xrm/core/entity/tabs').then(m => m.CommunicationsPanelComponent),
  documents:      () => import('@attome/xrm/core/entity/tabs').then(m => m.DocumentFolderBrowserComponent),
  notes:          () => import('@attome/xrm/core/entity/tabs').then(m => m.NotesPanelComponent),
  relationships:  () => import('@attome/xrm/core/entity/tabs').then(m => m.RelationshipExplorerComponent),
  consent:        () => import('@attome/xrm/core/entity/tabs').then(m => m.ConsentPanelComponent),
  timeline:       () => import('@attome/xrm/core/entity/record-activity').then(m => m.RecordTimelinePanelComponent),
  history:        () => import('@attome/xrm/core/entity/record-activity').then(m => m.RecordHistoryPanelComponent),
  approvals:      () => import('@attome/xrm/core/approvals').then(m => m.ApprovalHistoryPanelComponent),
  sharing:        () => import('@attome/xrm/core/entity/sharing-panel').then(m => m.SharingPanelComponent),
  golden:         () => import('@attome/xrm/core/admin/governance/master-data').then(m => m.GoldenRecordPanelComponent),
  fulfilment:     () => import('@attome/xrm/fulfilment').then(m => m.OrderFulfilmentPanelComponent),
  lines:          () => import('@attome/xrm/sales').then(m => m.DealLinesComponent),
  team:           () => import('@attome/xrm/sales').then(m => m.TeamPanelComponent),
  splits:         () => import('@attome/xrm/sales').then(m => m.SplitsPanelComponent),
  convert:        () => import('@attome/xrm/sales').then(m => m.LeadConvertComponent),
  whitespace:     () => import('@attome/xrm/sales').then(m => m.WhitespaceGridComponent),
  segment:        () => import('@attome/xrm/marketing/segment').then(m => m.SegmentInsightPanelComponent),
  nurture:        () => import('@attome/xrm/marketing/nurture').then(m => m.NurtureHistoryPanelComponent),
};

/** What mostly reads the record is asked for again each time, since the record may have changed; the rest keeps what was typed. */
const READ_ANEW: ReadonlySet<string> = new Set(['timeline', 'history', 'approvals', 'sharing', 'consent', 'fulfilment']);

/**
 * The panels of the record tabs `recordTabDefs` declares: a form gives its
 * whole `tabs()` list, and a panel is drawn for each record tab that has been
 * opened, so opening a record asks for nothing its reader has not looked at.
 * A record that is not saved yet has none.
 *
 * `idPrefix` is the prefix of the tabs' own ids (`entity-tab-notes` and
 * `entity-panel-notes`).
 */
@Component({
  selector: 'xrm-record-tab-panels',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, NgComponentOutlet],
  template: `
    @for (one of drawn(); track one.key) {
      @let tab = one.tab;
      <div class="xf-tab-panel" role="tabpanel" [id]="idPrefix() + '-panel-' + tab" [attr.aria-labelledby]="idPrefix() + '-tab-' + tab"
           [hidden]="activeTab() !== tab" [attr.data-testid]="tab + '-panel'">
        @if (found().get(tab); as panel) {
          <ng-container *ngComponentOutlet="panel; inputs: inputsOf(tab)" />
        } @else if (failed().has(tab)) {
          <base-message kind="error" (retry)="load(tab)" />
        } @else {
          <base-message kind="loading" [rows]="3" />
        }
      </div>
    }
  `,
  styles: ':host { display: contents; }',
})
export class RecordTabPanelsComponent {
  readonly entityName = input.required<string>();
  readonly recordId   = input<string | null>(null);
  readonly tabs       = input.required<XrmFormTabDef[]>();
  readonly activeTab  = input.required<string>();
  readonly idPrefix   = input('entity');

  readonly found = signal<ReadonlyMap<string, Type<unknown>>>(new Map());
  readonly failed = signal<ReadonlySet<string>>(new Set());
  private readonly opened = signal<ReadonlySet<string>>(new Set());
  /** The tabs of `READ_ANEW` that were left with something half-written in them: they stay as they are. */
  private readonly kept = signal<ReadonlySet<string>>(new Set());
  private readonly document = inject(DOCUMENT);
  private readonly unsaved = inject(UnsavedWork);

  /** The panels to draw. Each belongs to one record: what was typed or said on it does not go along to the next one. */
  protected readonly drawn = computed(() => {
    const [active, record] = [this.activeTab(), this.recordId()];
    if (!record) return [];
    return this.tabs().map(({ id }) => id)
      .filter(id => id in PANELS && this.opened().has(id) && (id === active || !READ_ANEW.has(id) || this.kept().has(id)))
      .map(tab => ({ tab, key: `${tab}:${record}` }));
  });

  constructor() {
    // Runs before the panels are drawn anew, so the one that is left is still there to be asked.
    effect(() => {
      this.activeTab();
      untracked(() => this.kept.set(new Set([...READ_ANEW].filter(tab => {
        const panel = this.document.getElementById(`${this.idPrefix()}-panel-${tab}`);
        return !!panel && this.unsaved.any(panel);
      }))));
    });
    effect(() => {
      const tab = this.activeTab();
      if (!this.recordId() || !(tab in PANELS)) return;
      untracked(() => {
        if (this.opened().has(tab)) return;
        this.opened.update(all => new Set(all).add(tab));
        this.load(tab);
      });
    });
  }

  load(tab: string): void {
    this.failed.update(all => new Set([...all].filter(one => one !== tab)));
    PANELS[tab as RecordTabId]().then(
      panel => this.found.update(all => new Map(all).set(tab, panel)),
      () => this.failed.update(all => new Set(all).add(tab)),
    );
  }

  protected inputsOf(tab: string): Record<string, unknown> {
    const record = { entityName: this.entityName(), recordId: this.recordId() };
    return tab === 'documents' ? { ...record, folder: 'uploads' } : record;
  }
}
