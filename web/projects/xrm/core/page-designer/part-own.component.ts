import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { choiceText } from '@attome/xrm';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PageContext, PageDataService, type PageNode, type PageProps } from '@attome/xrm/core/page-runtime';
import { answerTo } from '@attome/xrm/core/query/data';

import type { PartChange } from './page-doc';
import { PageSources } from './page-sources';

/** One thing a component can be told. */
interface Told {
  name: string;
  label: string;
  /** How it is entered; `field`: a field of the page's record gives it, `page`: a page of the portal. */
  kind: 'text' | 'number' | 'date' | 'switch' | 'code' | 'person' | 'product' | 'field' | 'page';
}

/** How the values of a component's properties are entered (`VALUE_TYPES`). One of another type is set where the page is written. */
const KINDS: Readonly<Record<string, Told['kind']>> = { text: 'text', number: 'number', boolean: 'switch', date: 'date', record_id: 'code', user_id: 'person' };
/** What the shop's own parts can be told. */
const SHOP: Readonly<Record<string, readonly Omit<Told, 'label'>[]>> = {
  'store.product_grid': [{ name: 'search', kind: 'text' }, { name: 'detail_page', kind: 'page' }],
  'store.product_detail': [{ name: 'product_id', kind: 'product' }],
};

/** Which component of this deployment a part is, and what that is told. */
@Component({
  selector: 'xrm-page-own',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, RecordPickerComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (!ofShop()) {
      @for (chosen of [component()]; track chosen) {
        <div class="field"><label for="part-own">{{ 'pageDesigner.which.component' | translate }}</label>
          <base-combo required inputId="part-own" testId="part-own" [options]="sources.choices.component() ?? []" [loading]="!sources.choices.component()"
                      [value]="component() || null" [text]="sources.nameOf('component', component())" (chosen)="choose($event)" />
          @if (sources.errorOf('component'); as words) { <span class="field-error">{{ words }}</span> }
        </div>
      }
    }
    @for (one of told(); track one.name) {
      @switch (one.kind) {
        @case ('switch') {
          <label class="checkbox-row"><input type="checkbox" role="switch" [attr.data-told]="one.name" [checked]="props()[one.name] === true" (change)="tell(one.name, $any($event.target).checked)" /><span dir="auto">{{ one.label }}</span></label>
        }
        @case ('field') {
          <label class="field"><span dir="auto">{{ one.label }}</span>
            <select [attr.data-told]="one.name" (change)="tellField(one.name, $any($event.target).value)">
              <option value="" [selected]="!fieldOf(one.name)">{{ 'pageDesigner.fieldOfThatName' | translate: { name: one.name } }}</option>
              @for (field of fields(); track field.name) { <option [value]="field.name" [selected]="field.name === fieldOf(one.name)">{{ field.display_name || field.name }}</option> }
            </select>
          </label>
        }
        @case ('page') {
          <label class="field"><span>{{ one.label }}</span>
            <select [attr.data-told]="one.name" (change)="tell(one.name, $any($event.target).value)">
              <option value="" [selected]="!text(one.name)">{{ 'pageDesigner.noPage' | translate }}</option>
              @for (page of pages(); track page.value) { <option [value]="page.value" [selected]="page.value === text(one.name)">{{ page.label }}</option> }
            </select>
          </label>
        }
        @case ('person') { <div class="field"><span dir="auto">{{ one.label }}</span><xrm-record-picker [label]="one.label" [value]="text(one.name) || null" (valueChange)="tell(one.name, $event)" /></div> }
        @case ('product') { <div class="field"><span>{{ one.label }}</span><xrm-record-picker entity="product" [label]="one.label" [value]="text(one.name) || null" (valueChange)="tell(one.name, $event)" /></div> }
        @default {
          <label class="field"><span dir="auto">{{ one.label }}</span>
            <input [type]="one.kind === 'code' ? 'text' : one.kind" step="any" autocomplete="off" [class.mono-input]="one.kind === 'code'" [attr.dir]="one.kind === 'text' ? 'auto' : 'ltr'" [attr.data-told]="one.name"
                   [value]="text(one.name)" (change)="tell(one.name, one.kind === 'number' ? $any($event.target).valueAsNumber : $any($event.target).value)" />
          </label>
        }
      }
    }
  `,
})
export class PageOwnComponent {
  protected readonly sources = inject(PageSources);
  private readonly ctx = inject(PageContext);
  private readonly data = inject(PageDataService);

  readonly node = input.required<PageNode>();
  /** What the shop's parts can be told, by name, in words. */
  readonly labels = input<Readonly<Record<string, string>>>({});
  readonly changed = output<PartChange>();

  protected readonly component = computed(() => this.node().component ?? '');
  protected readonly ofShop = computed(() => this.component().includes('.'));
  protected readonly props = computed<PageProps>(() => this.node().props ?? {});
  private readonly manifest = answerTo(() => (this.component() && !this.ofShop() ? this.component() : null), id => this.data.component(id));

  protected readonly told = computed<Told[]>(() => {
    if (this.ofShop()) return (SHOP[this.component()] ?? []).map(one => ({ ...one, label: this.labels()[one.name] ?? one.name }));
    return (this.manifest.value()?.properties ?? []).flatMap((property): Told[] => {
      const name = String(property['name'] ?? '');
      const label = String(property['label_en'] ?? '') || choiceText(name, null, 'en');
      if (property['bind']) return property['bind'] === 'field_value' && this.ctx.entity() ? [{ name, label, kind: 'field' }] : [];
      const kind = KINDS[String(property['type'])];
      return kind ? [{ name, label, kind }] : [];
    });
  });
  protected readonly fields = computed(() => this.ctx.schema()?.fields ?? []);
  protected readonly pages = computed<ComboOption[]>(() => this.sources.addresses(true, null).flatMap(({ value, label }) => {
    const name = /^\/p\/-\/([a-z0-9-]+)$/.exec(value)?.[1];
    return name ? [{ value: name, label }] : [];
  }));

  constructor() {
    effect(() => {
      const ofShop = this.ofShop();
      untracked(() => this.sources.need(ofShop ? 'navigate' : 'component'));
    });
  }

  protected text(name: string): string {
    const value = this.props()[name];
    return value === null || value === undefined ? '' : String(value);
  }

  protected choose(option: ComboOption | null): void {
    if (!option || option.value === this.component()) return;
    // Another component is told other things.
    const none = Object.fromEntries([...this.told().map(({ name }) => name), 'fields'].map(name => [name, undefined]));
    this.changed.emit({ component: option.value, props: none });
  }

  protected tell(name: string, value: unknown): void { this.changed.emit({ props: { [name]: Number.isNaN(value) ? undefined : value } }); }

  protected fieldOf(name: string): string { return this.chosenFields()[name] ?? ''; }
  protected tellField(name: string, field: string): void {
    const { [name]: _before, ...others } = this.chosenFields();
    this.changed.emit({ props: { fields: { ...others, ...(field ? { [name]: field } : {}) } } as unknown as PageProps });
  }

  /** On a component, `fields` says which field gives each bound property. */
  private chosenFields(): Record<string, string> {
    const fields: unknown = this.props().fields;
    return fields && typeof fields === 'object' && !Array.isArray(fields) ? fields as Record<string, string> : {};
  }
}
