import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent, OutcomeComponent, type PageWork } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { type SearchEntitySettings, SearchPageService } from './services/search-page.service';

/** The kinds of field search reads. A field that holds sensitive data is never read. */
const READ = new Set(['text', 'choice', 'rich_text']);
const WAYS = ['', 'text', 'key', 'off'] as const;

/** What can be changed here; the way of each field by its API name ('' = as usual). */
interface Draft { found: boolean; boost: number; days: number | null; files: boolean; pictures: boolean; ways: Readonly<Record<string, string>> }

/** In one order, so that two drafts that say the same are the same. */
const inOrder = (ways: readonly (readonly [string, string])[]): Record<string, string> => Object.fromEntries([...ways].sort(([one], [other]) => (one < other ? -1 : 1)));

const draftOf = ({ enabled, boost, max_age_days, document_embedding, image_embedding, attributes }: SearchEntitySettings): Draft => ({
  found: enabled, boost, days: max_age_days ?? null, files: document_embedding, pictures: image_embedding,
  ways: inOrder(attributes.map(({ attribute, mode }) => [attribute, mode] as const)),
});

/** What counts when search looks for the records of one type. */
@Component({
  selector: 'xrm-type-search',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal side testId="type-search" [open]="true" [heading]="types.label(entity())" [lead]="'searchSettings.typeLead' | translate" (closed)="closed.emit()">
      <base-outcome [work]="work()" />
      @if (kept.error() ?? schema.error(); as error) {
        <base-message kind="error" [text]="error" />
      } @else if (draft(); as now) {
        <form id="type-search" class="field-stack" (submit)="$event.preventDefault(); save()">
          <div class="field">
            <label class="checkbox-row"><input type="checkbox" role="switch" data-testid="type-found" [checked]="now.found" (change)="change({ found: $any($event.target).checked })" />{{ 'searchSettings.found' | translate }}</label>
            <span class="hint">{{ 'searchSettings.foundHint' | translate }}</span>
          </div>
          <label class="field"><span>{{ 'searchSettings.boost' | translate }}</span>
            <input type="number" min="0" max="10" step="any" required data-testid="type-boost" [value]="now.boost" (input)="change({ boost: $any($event.target).valueAsNumber })" />
            <span class="hint">{{ 'searchSettings.boostHint' | translate }}</span></label>
          <label class="field"><span>{{ 'searchSettings.days' | translate }}</span>
            <input type="number" min="1" step="1" data-testid="type-days" [value]="now.days ?? ''" (input)="change({ days: $any($event.target).value ? $any($event.target).valueAsNumber : null })" />
            <span class="hint">{{ 'searchSettings.daysHint' | translate }}</span></label>
          <fieldset><legend>{{ 'searchSettings.meaning' | translate }}</legend>
            <label class="checkbox-row"><input type="checkbox" data-testid="type-files" [checked]="now.files" (change)="change({ files: $any($event.target).checked })" />{{ 'searchSettings.files' | translate }}</label>
            <label class="checkbox-row"><input type="checkbox" data-testid="type-pictures" [checked]="now.pictures" (change)="change({ pictures: $any($event.target).checked })" />{{ 'searchSettings.pictures' | translate }}</label>
            <p class="hint">{{ 'searchSettings.meaningHint' | translate }}</p>
          </fieldset>
          <fieldset><legend>{{ 'searchSettings.fields' | translate }}</legend>
            <p class="hint">{{ 'searchSettings.fieldsHint' | translate }}</p>
            @for (field of fields(); track field.name) {
              <label class="field"><span dir="auto">{{ field.display_name }}</span>
                <select [attr.data-field]="field.name" (change)="way(field.name, $any($event.target).value)">
                  @for (one of ways; track one) { <option [value]="one" [selected]="(now.ways[field.name] ?? '') === one">{{ 'searchSettings.way.' + (one || 'usual') | translate }}</option> }
                </select></label>
            } @empty { <p class="muted">{{ 'searchSettings.noFields' | translate }}</p> }
          </fieldset>
        </form>
      } @else {
        <base-message kind="loading" />
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button>
        <button type="submit" form="type-search" class="btn btn-primary" [disabled]="work().busy() || !valid() || !dirty()">{{ 'searchSettings.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class TypeSearchComponent {
  private readonly service = inject(SearchPageService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  protected readonly types = inject(EntityNames);

  readonly entity = input.required<string>();
  readonly work = input.required<PageWork>();
  readonly closed = output();

  protected readonly ways = WAYS;
  protected readonly kept = answerTo(() => this.entity(), entity => this.service.settingsOf(entity));
  protected readonly schema = answerTo(() => this.entity(), entity => this.entities.getSchema(entity));
  protected readonly fields = computed(() => this.schema.value()?.fields.filter(field => READ.has(field.field_type) && !field.is_sensitive) ?? []);

  /** The settings as the server has them: what was read, then what the last save answered. */
  private readonly stored = linkedSignal(() => this.kept.value());
  protected readonly draft = linkedSignal<Draft | null>(() => { const stored = this.stored(); return stored && this.schema.value() ? draftOf(stored) : null; });
  protected readonly dirty = computed(() => { const stored = this.stored(); return !!stored && JSON.stringify(this.draft()) !== JSON.stringify(draftOf(stored)); });
  protected readonly valid = computed(() => { const now = this.draft(); return !!now && now.boost >= 0 && now.boost <= 10 && (now.days === null || now.days >= 1); });

  protected change(part: Partial<Draft>): void { this.draft.update(now => (now ? { ...now, ...part } : now)); }
  protected way(field: string, way: string): void {
    this.change({ ways: inOrder(Object.entries({ ...this.draft()?.ways, [field]: way }).filter(([, mode]) => mode)) });
  }

  /** The server replaces all settings of the type, so what is not shown here is sent back as it was. */
  protected async save(): Promise<void> {
    const [stored, now] = [this.stored(), this.draft()];
    if (!stored || !now || !this.valid()) return;
    const weights = new Map(stored.attributes.map(({ attribute, weight }) => [attribute, weight]));
    const known = new Set(this.schema.value()?.fields.map(({ name }) => name));
    const done = await this.work().run(this.service.saveSettings(this.entity(), {
      enabled: now.found, boost: now.boost, max_age_days: now.days, document_embedding: now.files, image_embedding: now.pictures,
      attributes: Object.entries(now.ways).filter(([attribute]) => known.has(attribute)).map(([attribute, mode]) => ({ attribute, mode, weight: weights.get(attribute) ?? 1 })),
    }, stored.row_version), this.lang.translate('searchSettings.saved'));
    if (done) this.stored.set(done.answer);
  }
}
