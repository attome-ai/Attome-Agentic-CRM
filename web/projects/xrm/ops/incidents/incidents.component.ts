import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { type ApiError, LangService, LocalFormat, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

/** `attome_ops::incidents::Incident`. */
export interface Incident {
  id: string;
  title_en: string;
  title_ar: string | null;
  audience: 'internal' | 'public';
  state: string;
  components: string[];
  impact: 'degraded' | 'partial' | 'major';
  started_at: string;
  resolved_at: string | null;
  published_at: string | null;
  auto_created: boolean;
  row_version: number;
}

/** `attome_ops::incidents::IncidentUpdate`. */
export interface IncidentUpdate {
  id: string;
  incident_id: string;
  stage: string;
  body_en: string;
  body_ar: string | null;
  corrects_update_id: string | null;
  published_at: string;
}

/** A part of the platform the status names (`ops_status_component`). */
export interface ServicePart { key: string; name_en: string; name_ar: string }

export const STAGES = ['investigating', 'identified', 'monitoring', 'resolved', 'note'] as const;
export const IMPACTS = ['degraded', 'partial', 'major'] as const;
const IMPACT_TONES = { degraded: 'warning', partial: 'warning', major: 'danger' } as const;

/** An update to publish. */
export interface UpdateDraft { stage: string; body_en: string; body_ar: string; corrects_update_id: string | null }

/** What the form of a draft holds. */
interface IncidentForm { title_en: string; title_ar: string; impact: string; audience: string; components: readonly string[] }

const EMPTY: IncidentForm = { title_en: '', title_ar: '', impact: 'degraded', audience: 'internal', components: [] };

/** Whether an update may be published: both languages written. Pure. */
export function canPublish(draft: UpdateDraft): boolean {
  return draft.body_en.trim().length > 0 && draft.body_ar.trim().length > 0;
}

/** Open incidents, or every incident when `withResolved`. Pure. */
export function visibleIncidents(items: readonly Incident[], withResolved: boolean): Incident[] {
  return items.filter(incident => withResolved || !incident.resolved_at);
}

/** The step that usually comes next. Pure. */
export function nextStage(state: string): string {
  return STAGES[Math.min(STAGES.indexOf(state as (typeof STAGES)[number]) + 1, 3)];
}

/** The names of the parts an incident or a maintenance window touches. Pure. */
export function partNames(keys: readonly string[], parts: readonly ServicePart[], arabic: boolean): string[] {
  return keys.map(key => {
    const part = parts.find(one => one.key === key);
    return part ? (arabic ? part.name_ar : part.name_en) : key;
  });
}

/**
 * AB11-T9: what is broken and what people are told about it. An incident
 * starts as a draft only operations sees; the first update publishes it. A
 * published update is never changed: a correction is a new update that names
 * it. `?id=` opens one.
 */
@Component({
  selector: 'attome-ops-incidents',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, ModalComponent, MomentPipe, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'ops.status.incidents' | translate" [lead]="'ops.status.incidentsLead' | translate">
        <button type="button" class="btn btn-primary" data-testid="oi-new" (click)="begin(null)">{{ 'ops.status.newIncident' | translate }}</button>
      </base-page-header>
      <base-data-table testId="oi-list" sort="-started_at" [columns]="columns()" [rows]="shown()" [error]="incidents.error()"
                       [label]="'ops.status.incidents' | translate" [emptyHeading]="'ops.status.noIncidents' | translate" [emptyText]="'ops.status.noIncidentsText' | translate" (retry)="reload()">
        <label tableFilter class="checkbox-row"><input type="checkbox" data-testid="oi-resolved" [checked]="withResolved()" (change)="withResolved.set(!withResolved())" />{{ 'ops.status.showResolved' | translate }}</label>
      </base-data-table>

      <base-modal side wide testId="oi-detail" [open]="!!id()" [heading]="title()" (closed)="close()">
        @if (detail.problem()) {
          <base-message kind="error" [text]="detail.error()" (retry)="reload()" />
        } @else if (detail.value(); as one) {
          <div class="field-stack">
            <dl class="facts">
              <dt>{{ 'ops.status.stage' | translate }}</dt><dd><base-status [state]="one.state" /></dd>
              <dt>{{ 'ops.status.impactLabel' | translate }}</dt><dd>{{ 'ops.status.impact.' + one.impact | translate }}</dd>
              <dt>{{ 'ops.status.components' | translate }}</dt><dd>{{ affected(one) || ('ops.status.noParts' | translate) }}</dd>
              <dt>{{ 'ops.status.audience' | translate }}</dt><dd>{{ 'ops.status.' + one.audience | translate }}</dd>
              <dt>{{ 'ops.status.started' | translate }}</dt><dd>{{ one.started_at | moment }}</dd>
              @if (one.resolved_at) { <dt>{{ 'ops.status.resolvedAt' | translate }}</dt><dd>{{ one.resolved_at | moment }}</dd> }
            </dl>
            @if (one.state === 'draft') {
              <div class="notice"><i class="las la-info-circle" aria-hidden="true"></i><p>{{ 'ops.status.draftNote' | translate }}</p>
                <button type="button" class="btn btn-sm" data-testid="oi-change" (click)="begin(one)">{{ 'ops.status.change' | translate }}</button></div>
            }
            @if (one.updates.length) {
              <h3>{{ 'ops.status.updates' | translate }}</h3>
              <ol class="timeline" data-testid="oi-updates">
                @for (update of one.updates; track update.id) {
                  <li [attr.data-update]="update.id"><strong>{{ (update.corrects_update_id ? 'ops.status.correction' : 'ops.status.state.' + update.stage) | translate }}</strong>
                    <span class="row-note">{{ update.published_at | moment }}</span>
                    <p dir="ltr">{{ update.body_en }}</p>
                    <p dir="rtl">{{ update.body_ar }}</p>
                    @if (mayPublish()) { <button type="button" class="btn-link" [attr.data-correct]="update.id" (click)="correct(update)">{{ 'ops.status.correct' | translate }}</button> }
                  </li>
                }
              </ol>
            }
            @if (writes()) {
              <form id="update-form" class="field-stack" data-testid="oi-editor" (submit)="$event.preventDefault(); publish(one.id)">
                <h3>{{ (draft().corrects_update_id ? 'ops.status.correctOne' : 'ops.status.nextUpdate') | translate }}</h3>
                @if (draft().corrects_update_id) {
                  <div class="notice"><i class="las la-info-circle" aria-hidden="true"></i><p>{{ 'ops.status.correcting' | translate }}</p>
                    <button type="button" class="btn btn-sm" (click)="clear(one.state)">{{ 'work.keep' | translate }}</button></div>
                } @else {
                  <label class="field"><span>{{ 'ops.status.stage' | translate }}</span>
                    <select data-testid="oi-stage" (change)="write({ stage: $any($event.target).value })">
                      @for (stage of stages; track stage) { <option [value]="stage" [selected]="stage === draft().stage">{{ 'ops.status.state.' + stage | translate }}</option> }
                    </select></label>
                }
                <div class="form-row-2">
                  <label class="field"><span>{{ 'ops.status.bodyEn' | translate }}</span>
                    <textarea dir="ltr" rows="4" required maxlength="8000" data-testid="oi-body-en" [value]="draft().body_en" (input)="write({ body_en: $any($event.target).value })"></textarea></label>
                  <label class="field"><span>{{ 'ops.status.bodyAr' | translate }}</span>
                    <textarea dir="rtl" rows="4" required maxlength="8000" data-testid="oi-body-ar" [value]="draft().body_ar" (input)="write({ body_ar: $any($event.target).value })"></textarea></label>
                </div>
                <p class="hint">{{ (one.audience === 'public' ? 'ops.status.seenByAll' : 'ops.status.seenByOps') | translate }}</p>
              </form>
            }
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </div>
        } @else { <base-message kind="loading" /> }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="close()">{{ 'ui.close' | translate }}</button>
          @if (writes()) { <button type="submit" form="update-form" class="btn btn-primary" data-testid="oi-publish" [disabled]="busy()">{{ 'ops.status.publish' | translate }}</button> }
        </ng-container>
      </base-modal>

      <base-modal side testId="oi-form" [open]="form() !== null" [heading]="(changing() ? 'ops.status.changeDraft' : 'ops.status.newIncident') | translate" [lead]="'ops.status.draftLead' | translate" (closed)="form.set(null)">
        @if (form(); as entered) {
          <form id="incident-form" class="field-stack" (submit)="$event.preventDefault(); save(entered)">
            <label class="field"><span>{{ 'ops.status.titleEn' | translate }}</span>
              <input dir="ltr" required maxlength="200" data-testid="oi-title-en" [value]="entered.title_en" (input)="fill({ title_en: $any($event.target).value })" /></label>
            <label class="field"><span>{{ 'ops.status.titleAr' | translate }}</span>
              <input dir="rtl" maxlength="200" data-testid="oi-title-ar" [value]="entered.title_ar" (input)="fill({ title_ar: $any($event.target).value })" /></label>
            <label class="field"><span>{{ 'ops.status.impactLabel' | translate }}</span>
              <select data-testid="oi-impact" (change)="fill({ impact: $any($event.target).value })">
                @for (impact of impacts; track impact) { <option [value]="impact" [selected]="impact === entered.impact">{{ 'ops.status.impact.' + impact | translate }}</option> }
              </select></label>
            <label class="field"><span>{{ 'ops.status.audience' | translate }}</span>
              <select data-testid="oi-audience" (change)="fill({ audience: $any($event.target).value })">
                <option value="internal" [selected]="entered.audience === 'internal'">{{ 'ops.status.internal' | translate }}</option>
                <option value="public" [selected]="entered.audience === 'public'">{{ 'ops.status.public' | translate }}</option>
              </select>
              <span class="hint">{{ 'ops.status.audienceHint' | translate }}</span></label>
            <fieldset>
              <legend>{{ 'ops.status.components' | translate }}</legend>
              @for (part of parts.value() ?? []; track part.key) {
                <label class="checkbox-row"><input type="checkbox" [attr.data-part]="part.key" [checked]="entered.components.includes(part.key)" (change)="toggle(part.key)" />{{ arabic() ? part.name_ar : part.name_en }}</label>
              }
            </fieldset>
            @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
          </form>
        }
        <ng-container modalActions>
          <button type="button" class="btn" (click)="form.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="incident-form" class="btn btn-primary" data-testid="oi-create" [disabled]="busy()">{{ 'ops.status.saveDraft' | translate }}</button>
        </ng-container>
      </base-modal>
    </section>
  `,
  styles: 'p { margin: 0; }',
})
export class IncidentsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly router = inject(Router);

  protected readonly stages = STAGES;
  protected readonly impacts = IMPACTS;
  protected readonly arabic = computed(() => this.lang.current() === 'ar');

  /** The incident that is open, from the address. */
  readonly id = input<string>();
  private readonly turn = signal(0);
  protected readonly incidents = answerTo(() => this.turn() + 1, () => this.sdk.getAllPages<Incident>('/api/v1/ops/incidents'));
  protected readonly parts = answerTo(() => true, () => this.sdk.get<{ components: ServicePart[] }>('/api/v1/ops/status').pipe(map(status => status.components ?? [])));
  protected readonly detail = answerTo(() => {
    const id = this.id();
    return id ? { id, turn: this.turn() } : null;
  }, ({ id }) => this.sdk.get<Incident & { updates: IncidentUpdate[] }>(`/api/v1/ops/incidents/${encodeURIComponent(id)}`));

  protected readonly withResolved = signal(false);
  protected readonly shown = computed(() => {
    const all = this.incidents.value();
    return all && visibleIncidents(all, this.withResolved());
  });
  protected readonly title = computed(() => {
    const one = this.detail.value();
    return one ? this.titleOf(one) : this.lang.translate('ops.status.incidents');
  });

  protected readonly mayPublish = signal(false);
  protected readonly draft = signal<UpdateDraft>({ stage: 'investigating', body_en: '', body_ar: '', corrects_update_id: null });
  /** An update can be written: always a correction, and more until it is over. */
  protected readonly writes = computed(() => {
    const one = this.detail.value();
    return this.mayPublish() && !!one && (!one.resolved_at || !!this.draft().corrects_update_id);
  });
  /** The form of a draft while it is open, and the draft it changes. */
  protected readonly form = signal<IncidentForm | null>(null);
  protected readonly changing = signal<Incident | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Incident>[]>(() => {
    const say = (key: string) => this.lang.translate(`ops.status.${key}`);
    return [
      { key: 'title', label: say('title'), value: one => this.titleOf(one), link: one => `/xrm/ops/incidents?id=${one.id}`, note: one => this.affected(one) },
      { key: 'state', label: say('stage'), kind: 'status' },
      { key: 'impact', label: say('impactLabel'), kind: 'status', value: one => say(`impact.${one.impact}`), tone: one => IMPACT_TONES[one.impact] },
      { key: 'audience', label: say('audience'), value: one => say(one.audience) },
      { key: 'started_at', label: say('started'), kind: 'moment', note: one => one.auto_created ? say('automatic') : null },
    ];
  });

  constructor() {
    const access = inject(AccessService);
    access.ready().subscribe(() => this.mayPublish.set(access.hasPrivilege('ops.incident.publish')));
    // The next step is proposed once an incident is read, and again after each update.
    effect(() => {
      const state = this.detail.value()?.state;
      if (state) untracked(() => this.clear(state));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected close(): void { this.open(null); }

  private open(id: string | null): void {
    this.failed.set(null);
    void this.router.navigate(['/xrm/ops/incidents'], { queryParams: id ? { id } : {} });
  }

  protected affected(one: Incident): string {
    return this.format.list(partNames(one.components, this.parts.value() ?? [], this.arabic()));
  }

  private titleOf(one: Incident): string {
    return this.arabic() && one.title_ar ? one.title_ar : one.title_en;
  }

  protected begin(one: Incident | null): void {
    this.failed.set(null);
    this.changing.set(one);
    this.form.set(one ? { ...one, title_ar: one.title_ar ?? '' } : EMPTY);
  }

  protected fill(change: Partial<IncidentForm>): void {
    this.form.update(form => form && { ...form, ...change });
  }

  protected toggle(key: string): void {
    const chosen = this.form()?.components ?? [];
    this.fill({ components: chosen.includes(key) ? chosen.filter(one => one !== key) : [...chosen, key] });
  }

  protected save(entered: IncidentForm): void {
    const changed = this.changing();
    const { impact, audience, components } = entered;
    const body = { title_en: entered.title_en.trim(), title_ar: entered.title_ar.trim() || null, impact, audience, components };
    this.busy.set(true);
    this.failed.set(null);
    (changed
      ? this.sdk.patch<Incident>(`/api/v1/ops/incidents/${encodeURIComponent(changed.id)}`, { body, ifMatch: changed.row_version })
      : this.sdk.post<Incident>('/api/v1/ops/incidents', { body })
    ).subscribe({
      next: saved => {
        this.busy.set(false);
        this.form.set(null);
        this.reload();
        this.open(saved.id);
      },
      error: (e: ApiError) => this.refused(e),
    });
  }

  protected write(change: Partial<UpdateDraft>): void {
    this.draft.update(draft => ({ ...draft, ...change }));
  }

  protected clear(state: string): void {
    this.draft.set({ stage: nextStage(state), body_en: '', body_ar: '', corrects_update_id: null });
  }

  /** Starts a correction: a new update that names the one it corrects. */
  protected correct(update: IncidentUpdate): void {
    this.draft.set({ stage: 'note', body_en: update.body_en, body_ar: update.body_ar ?? '', corrects_update_id: update.id });
  }

  protected publish(id: string): void {
    const draft = this.draft();
    if (!canPublish(draft)) return;
    this.busy.set(true);
    this.failed.set(null);
    const body = { ...draft, body_en: draft.body_en.trim(), body_ar: draft.body_ar.trim() };
    this.sdk.post<IncidentUpdate>(`/api/v1/ops/incidents/${encodeURIComponent(id)}/updates`, { body }).subscribe({
      next: () => {
        this.busy.set(false);
        this.write({ body_en: '', body_ar: '', corrects_update_id: null });
        this.reload();
      },
      error: (e: ApiError) => this.refused(e),
    });
  }

  private refused(e: ApiError): void {
    this.busy.set(false);
    this.failed.set(this.lang.errorText(e));
  }
}
