import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, booleanAttribute, computed, effect, inject, input, signal, untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { CellText, listColumns } from '@attome/xrm/core/entity/list';
import { answerTo } from '@attome/xrm/core/query/data';

import { PageContext } from './page-context';
import { PageDataService, recordAddress } from './page-data.service';
import { Device, PageDoc, deviceOf } from './page-model';
import { PageNodeComponent } from './page-node.component';

/**
 * T2-T2: a published page (the page kind, T2-T1) as its people see it: its
 * title and what it is for, and its parts, each with data read under the
 * signed-in person's own rights and shown by role, screen size and a
 * condition on the page's record. Routed at `pages/:id`, with
 * `?entity=&record=` for a record page; a web portal and the designer's
 * preview hand it the page itself.
 */
@Component({
  selector: 'xrm-page-runtime',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, PageNodeComponent, TranslatePipe],
  providers: [PageContext],
  host: { '(window:resize)': 'measure()' },
  template: `
    @if (doc(); as d) {
      <div class="page-stack" [attr.dir]="previewArabic() === null ? null : previewArabic() ? 'rtl' : 'ltr'" data-testid="page-runtime">
        <base-page-header [heading]="title()" [lead]="lead()" [crumb]="recordName()" [crumbLink]="recordLink()" />
        @if (d.page_type === 'record' && !record()) {
          <div class="card"><base-message kind="empty" icon="las la-link" [heading]="'pageRuntime.needsRecord' | translate" [text]="'pageRuntime.needsRecordText' | translate" /></div>
        } @else if (entry.error(); as text) {
          <div class="card"><base-message kind="error" [text]="text" (retry)="ctx.again()" /></div>
        } @else { <xrm-page-node bare [node]="d.root" /> }
      </div>
    } @else if (loaded.problem()?.status === 404) {
      <div class="card" data-testid="page-missing"><base-message kind="empty" icon="las la-file-alt" [heading]="'pageRuntime.notFound' | translate" [text]="'pageRuntime.notFoundText' | translate" /></div>
    } @else if (loaded.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="tries.set(tries() + 1)" /></div>
    } @else {
      <div class="card"><base-message kind="loading" [rows]="6" /></div>
    }
  `,
  styles: `:host { display: block; }`,
})
export class PageRuntimeComponent {
  private readonly data = inject(PageDataService);
  private readonly lang = inject(LangService);
  private readonly words = inject(CellText);
  protected readonly ctx = inject(PageContext);

  /** The published page to load (route parameter). */
  readonly id = input<string | undefined>(undefined);
  /** A page to draw as it is, instead of loading one. */
  readonly page = input<PageDoc | null | undefined>(null);
  /** On a record page: the record's type (its name in the API) and id. */
  readonly entity = input<string | undefined>(undefined);
  readonly record = input<string | undefined>(undefined);
  /** F8-T10: the site serving the page (a portal's keyword), for its blocks. */
  readonly site = input<string | null | undefined>(null);
  /** T2-T3 preview: as if the person held these roles, on this size, in this language. */
  readonly previewRoles = input<readonly string[] | null | undefined>(null);
  readonly previewDevice = input<Device | null | undefined>(null);
  readonly previewArabic = input(null, { transform: (value: boolean | null | undefined) => value ?? null });
  /** Only to look at: its links lead nowhere and its buttons start nothing. */
  readonly still = input(false, { transform: booleanAttribute });

  protected readonly tries = signal(0);
  protected readonly loaded = answerTo(
    () => {
      this.tries();
      const id = this.id();
      return id && !this.page() ? { id } : null;
    },
    ({ id }) => this.data.page(id));
  protected readonly doc = computed(() => this.page() ?? this.loaded.value());

  protected readonly entry = answerTo(
    () => {
      this.ctx.turn();
      const entity = this.entity();
      const id = this.record();
      return entity && id ? { entity, id } : null;
    },
    ({ entity, id }) => this.data.record(entity, id));

  private readonly arabic = computed(() => this.previewArabic() ?? this.lang.isRtl());
  protected readonly title = computed(() => this.written('title') || this.lang.translate('pageRuntime.page'));
  protected readonly lead = computed(() => this.written('description'));

  /** Whose page a record page is, with the way back to the record. */
  protected readonly recordName = computed(() => {
    const entry = this.entry.value();
    const schema = this.ctx.schema();
    const name = schema?.primary_name_attribute;
    const field = schema?.fields.find(each => each.name === name);
    if (!entry || !field) return '';
    const [column] = listColumns([{
      name: field.name, display_name: field.display_name, data_type: field.field_type,
      is_visible: true, is_sortable: false, is_searchable: false, is_clickable: false, route_template: '',
    }], schema, this.lang);
    return this.words.of(entry, column);
  });
  protected readonly recordLink = computed(() => {
    const entity = this.entity();
    const id = this.record();
    return this.data.inApp && entity && id ? recordAddress(entity, id) : null;
  });

  constructor() {
    const { ctx } = this;
    this.measure();
    effect(() => ctx.arabic.set(this.arabic()));
    effect(() => ctx.site.set(this.site() ?? null));
    effect(() => ctx.still.set(this.still()));
    // Before any link in the page hears of it.
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.addEventListener('click', event => {
      if (!this.still() || !(event.target as Element).closest('a')) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    effect(() => ctx.entity.set(this.entity() ?? null));
    effect(() => ctx.recordId.set(this.record() ?? null));
    effect(() => ctx.entry.set(this.entry.value()));
    // What the types and their fields are called follows the reader's language.
    effect(() => {
      this.lang.current();
      untracked(() => ctx.learnAgain());
    });
    effect(() => {
      const entity = this.entity();
      untracked(() => ctx.learn(entity));
    });
    this.data.myRoles().pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(roles => {
      if (!this.previewRoles()) ctx.roles.set(roles);
    });
    effect(() => {
      const preview = this.previewRoles();
      if (preview) ctx.roles.set(preview);
    });
    effect(() => {
      const device = this.previewDevice();
      if (device) ctx.device.set(device);
      else untracked(() => this.measure());
    });
  }

  /** Reads everything the page shows again: somebody just changed it from beside the page. */
  again(): void {
    this.ctx.again();
  }

  protected measure(): void {
    if (!this.previewDevice() && typeof window !== 'undefined') this.ctx.device.set(deviceOf(window.innerWidth));
  }

  private written(key: 'title' | 'description'): string {
    const doc = this.doc();
    if (!doc) return '';
    const [own, other] = this.arabic() ? ['ar', 'en'] as const : ['en', 'ar'] as const;
    return doc[`${key}_${own}`] || doc[`${key}_${other}`] || '';
  }
}
