import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import { LangService, ScreenService } from '@attome/base';
import { PageContext, PageNode, PageNodeComponent } from '@attome/xrm/core/page-runtime';

/** What a stored query finds, as a table or a chart on a web page: drawn like the same part of a page in the app. */
@Component({
  selector: 'xrm-content-data',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageNodeComponent],
  providers: [PageContext],
  template: `@if (query()) { <xrm-page-node [node]="node()" /> }`,
  styles: `:host { display: block; }`,
})
export class ContentDataComponent {
  readonly kind = input.required<'chart' | 'list'>();
  readonly query = input.required<string>();
  readonly rows = input(10);

  protected readonly node = computed<PageNode>(() => ({ id: this.query(), type: this.kind(), binding: { query: this.query() }, props: { rows: this.rows() } }));

  constructor() {
    const ctx = inject(PageContext);
    const lang = inject(LangService);
    const screen = inject(ScreenService);
    effect(() => ctx.arabic.set(lang.isRtl()));
    effect(() => ctx.device.set(screen.phone() ? 'phone' : 'desktop'));
  }
}
