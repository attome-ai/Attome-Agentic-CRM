import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe, inRow } from '@attome/base';
import {
  CellDirective, DataColumn, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, PageHeaderComponent, RowActionsDirective,
} from '@attome/base/ui';
import {
  CandidateExplanation, DuplicateCandidate, DuplicatesService, MATCH_COMPARATORS,
  MatchComparator, MatchField, MatchRule, MergeResponse, ON_SAVE_MODES, OnSave, RulePreview,
} from '@attome/xrm/core/admin/data';
import { FieldNamePipe, FieldNames } from '@attome/xrm/core/entity/data';
import { MergeDialogComponent, MergeUndoBarComponent } from '@attome/xrm/core/entity/duplicates';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNamePipe, EntityNames, RecordNameComponent } from '@attome/xrm/core/shipped-names';

/** Catalogue keys, spelled out so the catalogue coverage check sees each one. */
const COMPARATOR_KEYS: Record<MatchComparator, string> = {
  exact: 'duplicatesManager.comparator_exact',
  normalized: 'duplicatesManager.comparator_normalized',
  trigram: 'duplicatesManager.comparator_trigram',
  embedding: 'duplicatesManager.comparator_embedding',
  phone: 'duplicatesManager.comparator_phone',
  email: 'duplicatesManager.comparator_email',
  id: 'duplicatesManager.comparator_id',
  name: 'duplicatesManager.comparator_name',
  phonetic: 'duplicatesManager.comparator_phonetic',
};

const ON_SAVE_KEYS: Record<OnSave, string> = {
  off: 'duplicatesManager.onSave_off',
  warn: 'duplicatesManager.onSave_warn',
  allow_with_reason: 'duplicatesManager.onSave_allow_with_reason',
  block: 'duplicatesManager.onSave_block',
};

const PAGE = 50;

/** One field row of the rule editor. */
interface DraftField {
  field: string;
  comparator: MatchComparator;
  weight: number;
}

/**
 * D-432 / M13, A15-T10 — the duplicate review queue, in two tabs.
 *
 * `?type=` narrows both to one record type, `?tab=rules` opens the second.
 *
 * - Pairs the sweep and scans found (`duplicate_candidate`, open only): Merge
 *   opens the side-by-side merge dialog (record A stays unless swapped; the
 *   merge closes the pair in the same transaction), followed by an Undo bar;
 *   Not a match dismisses the pair so it is never suggested again; Why?
 *   shows, field by field, the comparison, its weight and score, and both
 *   stored keys. Under it, the counts per record type.
 * - The match rules: each with its on-save mode, last scan and a Scan now
 *   button (a resumable full-table job). A new rule offers every runnable
 *   comparator and on-save mode, must be tried over a sample of live rows
 *   before it can be saved, and can start from a suggestion (the
 *   `duplicates.propose_rules` agent action, which saves nothing).
 */
@Component({
  selector: 'xrm-duplicates-manager',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CellDirective, DataTableComponent, EntityNamePipe, FieldNamePipe, FieldPickerComponent, MenuComponent, MergeDialogComponent,
    MergeUndoBarComponent, MessageComponent, ModalComponent, PageHeaderComponent, RecordNameComponent, RowActionsDirective, TranslatePipe,
    TypePickerComponent,
  ],
  styles: `
    fieldset { margin: 0; }
    /* A field, how it is compared, how much it counts, and the bin. */
    .rule-field { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 2fr) minmax(4.5rem, 1fr) auto; align-items: end; gap: .5rem .75rem; }
    @media (max-width: 720px) { .rule-field { grid-template-columns: minmax(0, 1fr) auto; } .rule-field > .field { grid-column: 1; } .rule-field > .icon-btn { grid-area: 1 / 2; } }
  `,
  templateUrl: './duplicates-manager.component.html',
})
export class DuplicatesManagerComponent {
  private readonly svc = inject(DuplicatesService);
  private readonly lang = inject(LangService);
  private readonly fieldNames = inject(FieldNames);
  private readonly typeNames = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);

  readonly comparators = MATCH_COMPARATORS;
  readonly onSaveModes = ON_SAVE_MODES;
  readonly comparatorKey = (c: MatchComparator): string => COMPARATOR_KEYS[c];
  readonly onSaveKey = (m: OnSave): string => ON_SAVE_KEYS[m];

  // Both stand in the address.
  readonly type = input<string>();
  readonly tab = input<string>();
  protected readonly shown = computed(() => this.tab() === 'rules' ? 'rules' : 'pairs');

  protected readonly size = PAGE;
  protected readonly page = linkedSignal({ source: () => this.type(), computation: () => 1 });
  private readonly turn = signal(0);
  /** The pairs nobody decided about yet, the most alike first. */
  protected readonly pairs = answerTo(() => ({ type: this.type(), page: this.page(), turn: this.turn() }), ({ type, page }) => this.svc.listCandidates(page, PAGE, 'open', type));
  protected readonly stats = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () => this.svc.stats(this.type()));
  protected readonly rules = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () => this.svc.listMatchRules(1, 200, this.type()));
  readonly busyId = signal<string | null>(null);
  /** What came of the last thing done here. */
  readonly note = signal<{ text: string; failed: boolean } | null>(null);

  /** The pair whose merge dialog is open. */
  readonly merging = signal<DuplicateCandidate | null>(null);
  /** The last merge made here, for its Undo bar. */
  readonly lastMerge = signal<{ entity: string; mergeId: string } | null>(null);
  readonly dismissing = signal<DuplicateCandidate | null>(null);
  readonly dismissNote = signal('');
  readonly explaining = signal<DuplicateCandidate | null>(null);
  readonly explanation = signal<CandidateExplanation | null>(null);

  readonly pairColumns = computed<DataColumn<DuplicateCandidate>[]>(() => {
    const t = (key: string) => this.lang.translate(key);
    return [
      { key: 'entity_logicalname', label: t('duplicatesManager.entity'), value: pair => this.typeNames.label(pair.entity_logicalname) },
      { key: 'record_a', label: t('duplicatesManager.recordA'), sortable: false },
      { key: 'record_b', label: t('duplicatesManager.recordB'), sortable: false },
      {
        key: 'score', label: t('duplicatesManager.score'), kind: 'number', value: pair => this.format.percent(pair.score),
        note: pair => pair.auto_merge_eligible ? t('duplicatesManager.auto') : '',
      },
      { key: 'detected_at', label: t('duplicatesManager.detected'), kind: 'ago', wideOnly: true },
    ];
  });

  readonly ruleColumns = computed<DataColumn<MatchRule>[]>(() => {
    const t = (key: string) => this.lang.translate(key);
    return [
      { key: 'name', label: t('duplicatesManager.ruleName') },
      { key: 'entity_logicalname', label: t('duplicatesManager.entity'), value: rule => this.typeNames.label(rule.entity_logicalname) },
      { key: 'fields', label: t('duplicatesManager.ruleFields'), value: rule => this.fieldsText(rule), sortable: false },
      { key: 'on_save', label: t('duplicatesManager.onSave'), value: rule => t(ON_SAVE_KEYS[rule.on_save]) },
      { key: 'last_scan_at', label: t('duplicatesManager.lastScan'), kind: 'ago', wideOnly: true },
    ];
  });

  // ── A new rule ───────────────────────────────────────────────────────────
  readonly editorOpen = signal(false);
  readonly draftEntity = signal('');
  readonly draftName = signal('');
  readonly draftThreshold = signal(0.8);
  readonly alike = computed(() => Math.round(this.draftThreshold() * 100));
  readonly draftOnSave = signal<OnSave>('warn');
  readonly draftFields = signal<DraftField[]>([{ field: '', comparator: 'normalized', weight: 1 }]);
  readonly rulePreview = signal<RulePreview | null>(null);
  readonly editorBusy = signal(false);
  readonly editorError = signal<string | null>(null);
  readonly canSubmitRule = computed(() => !!this.draftEntity() && this.draftFields().some(f => f.field) && !this.editorBusy());

  load(): void { this.turn.update(turn => turn + 1); }

  protected show(queryParams: { type?: string | null; tab?: 'rules' | null }): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  // ── Pairs ────────────────────────────────────────────────────────────────

  onMerged(pair: DuplicateCandidate, result: MergeResponse): void {
    this.merging.set(null);
    this.note.set(null);
    this.lastMerge.set({ entity: pair.entity_logicalname, mergeId: result.merge_log_id });
    this.load();
  }

  onUndone(): void {
    this.lastMerge.set(null);
    this.load();
  }

  closeDismiss(): void {
    this.dismissing.set(null);
    this.dismissNote.set('');
  }

  confirmDismiss(): void {
    const pair = this.dismissing();
    if (!pair) return;
    this.busyId.set(pair.id);
    this.svc.dismissCandidate(pair.id, pair.row_version, this.dismissNote().trim() || undefined).subscribe({
      next: () => { this.settle(this.lang.translate('duplicatesManager.dismissed'), false); this.closeDismiss(); this.load(); },
      error: (e: ApiError) => { this.settle(this.lang.errorText(e), true); this.closeDismiss(); },
    });
  }

  explain(pair: DuplicateCandidate): void {
    this.explaining.set(pair);
    this.explanation.set(null);
    this.svc.explainCandidate(pair.id).subscribe({
      next: x => { if (this.explaining()?.id === pair.id) this.explanation.set(x); },
      error: (e: ApiError) => { this.explaining.set(null); this.settle(this.lang.errorText(e), true); },
    });
  }

  private settle(text: string, failed: boolean): void {
    this.busyId.set(null);
    this.note.set({ text, failed });
  }

  // ── Rules ────────────────────────────────────────────────────────────────

  fieldsText(rule: MatchRule): string {
    return inRow(rule.fields.map(f => `${this.fieldNames.of(rule.entity_logicalname, f.field)} (${this.lang.translate(COMPARATOR_KEYS[f.comparator])})`), this.lang);
  }

  scan(rule: MatchRule): void {
    this.busyId.set(rule.id);
    this.svc.scanMatchRule(rule.id).subscribe({
      next: r => this.settle(this.lang.translate(r.queued ? 'duplicatesManager.scanQueued' : 'duplicatesManager.scanRunning', { name: rule.name }), false),
      error: (e: ApiError) => this.settle(this.lang.errorText(e), true),
    });
  }

  openEditor(): void {
    this.editorOpen.set(true);
    this.editorError.set(null);
    this.rulePreview.set(null);
    if (!this.draftEntity()) this.draftEntity.set(this.type() ?? '');
  }

  chooseType(entity: string | null): void {
    if ((entity ?? '') === this.draftEntity()) return;
    this.draftEntity.set(entity ?? '');
    this.draftFields.set([{ field: '', comparator: 'normalized', weight: 1 }]);
    this.rulePreview.set(null);
  }

  setAlike(percent: number): void {
    if (!Number.isFinite(percent)) return;
    this.draftThreshold.set(Math.min(100, Math.max(1, percent)) / 100);
    this.rulePreview.set(null);
  }

  addField(): void {
    this.draftFields.update(f => [...f, { field: '', comparator: 'normalized', weight: 1 }]);
  }

  removeField(index: number): void {
    this.draftFields.update(f => f.filter((_, i) => i !== index));
    this.rulePreview.set(null);
  }

  setField(index: number, patch: Partial<DraftField>): void {
    this.draftFields.update(f => f.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    this.rulePreview.set(null);
  }

  private wireFields(): MatchField[] {
    return this.draftFields()
      .filter(f => f.field)
      .map(f => ({ field: f.field, comparator: f.comparator, weight: Number(f.weight) || 1, min_similarity: null }));
  }

  previewRule(): void {
    this.startEditing();
    this.svc.previewMatchRule({ entity: this.draftEntity(), fields: this.wireFields(), threshold: this.draftThreshold() }).subscribe({
      next: p => { this.editorBusy.set(false); this.rulePreview.set(p); },
      error: (e: ApiError) => this.refuse(this.lang.errorText(e)),
    });
  }

  /** `duplicates.propose_rules`: the model's draft fills the editor; nothing is saved. */
  suggestRules(): void {
    this.startEditing();
    this.svc.proposeRules(this.draftEntity()).subscribe({
      next: proposal => {
        if (!proposal) { this.refuse(this.lang.translate('duplicatesManager.suggestFailed')); return; }
        this.editorBusy.set(false);
        this.draftFields.set(proposal.draft.fields.map(f => ({ field: f.field, comparator: f.comparator, weight: f.weight })));
        this.draftThreshold.set(proposal.draft.threshold);
        this.rulePreview.set(proposal.preview);
      },
      error: (e: ApiError) => this.refuse(this.lang.errorText(e)),
    });
  }

  saveRule(): void {
    if (!this.canSubmitRule() || !this.rulePreview()) return;
    const entity = this.draftEntity();
    this.startEditing();
    this.svc.createMatchRule({
      entity,
      name: this.draftName().trim() || this.typeNames.label(entity),
      fields: this.wireFields(),
      threshold: this.draftThreshold(),
      on_save: this.draftOnSave(),
    }).subscribe({
      next: () => {
        this.editorBusy.set(false);
        this.editorOpen.set(false);
        this.draftName.set('');
        this.chooseType('');
        this.show({ tab: 'rules' });
        this.load();
      },
      error: (e: ApiError) => this.refuse(this.lang.errorText(e)),
    });
  }

  private startEditing(): void {
    this.editorBusy.set(true);
    this.editorError.set(null);
  }

  private refuse(text: string): void {
    this.editorBusy.set(false);
    this.editorError.set(text);
  }
}
