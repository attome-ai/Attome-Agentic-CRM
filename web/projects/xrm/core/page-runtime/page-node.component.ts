import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, Type, booleanAttribute, computed, effect, inject, input, signal, untracked,
} from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';

import { CustomComponentHostComponent } from './custom-component-host.component';
import { PageBoardComponent } from './page-board.component';
import { PAGE_BLOCKS, findBlock } from './page-blocks';
import { PageContext } from './page-context';
import { PageDataService } from './page-data.service';
import { OUTCOME_ICONS, PageEvents } from './page-events';
import { PageFactsComponent } from './page-facts.component';
import { PageNode, textProp } from './page-model';
import { PageRowsComponent } from './page-rows.component';

/** A component object's id: a page's `@component:` reference becomes one at install (T3-T2). */
const COMPONENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * T2-T2: one part of a page, and the parts in it. It takes no room when it is
 * not there for this person, on this screen or for this record.
 *
 * A custom part draws the block another entry point registered under its name
 * (`providePageBlocks`, F8-T10), or a published component of the deployment
 * (T3-T2), each loaded when the page shows it.
 */
@Component({
  selector: 'xrm-page-node',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CustomComponentHostComponent, MessageComponent, NgComponentOutlet, PageBoardComponent, PageFactsComponent, PageRowsComponent,
    TranslatePipe,
  ],
  providers: [PageEvents],
  host: { '[hidden]': '!shows()', '[attr.data-node]': 'node().id' },
  template: `
    @if (shows()) {
      @switch (node().type) {
        @case ('container') {
          <section class="page-stack">
            @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> }
            <div [class]="arrangement()">
              @for (child of children(); track child.id) { <xrm-page-node [node]="child" /> }
            </div>
          </section>
        }
        @case ('tabs') {
          <section class="page-stack">
            @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> }
            <div role="tablist" [attr.aria-label]="heading() || ('pageRuntime.tabs' | translate)">
              @for (child of tabs(); track child.id) {
                <button type="button" role="tab" [attr.aria-selected]="child.id === open()?.id" (click)="chosen.set(child.id)">{{ nameOf(child, $index) }}</button>
              }
            </div>
            @if (open(); as child) {
              <div role="tabpanel" class="page-stack" [attr.aria-label]="nameOf(child, tabs().indexOf(child))"><xrm-page-node bare [node]="child" /></div>
            }
          </section>
        }
        @case ('text') {
          <div class="said">
            @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> }
            <p dir="auto">{{ written('text') }}</p>
          </div>
        }
        @case ('button') {
          <div class="press">
            <button type="button" [class]="node().props?.primary ? 'btn btn-primary' : 'btn'" [disabled]="events.busy()" (click)="events.fire(node(), 'click')">
              {{ written('label') || ('pageRuntime.run' | translate) }}
            </button>
            @if (events.outcome(); as came) {
              <p class="notice" [attr.data-tone]="came.tone" [attr.role]="came.tone === 'danger' ? 'alert' : 'status'"><i [class]="outcomeIcon[came.tone]" aria-hidden="true"></i>{{ came.text }}</p>
            }
          </div>
        }
        @case ('form') { <xrm-page-facts [node]="node()" [bare]="bare()" /> }
        @case ('custom') {
          @if (block(); as type) {
            <div class="page-stack">
              @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> }
              <ng-container *ngComponentOutlet="type; inputs: { node: node() }" />
            </div>
          } @else if (blockFailed()) {
            <p class="notice" data-tone="danger" role="alert" data-node-error><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'pageRuntime.componentFailed' | translate }}</p>
          } @else if (componentId(); as id) {
            <section class="card">
              @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> }
              <xrm-custom-component-host [componentId]="id" [props]="node().props ?? {}" />
            </section>
          } @else if (!found()) {
            <p class="muted" data-missing-block>{{ (ctx.designing() ? 'pageRuntime.componentMissing' : 'pageRuntime.notHere') | translate: { name: node().component ?? '' } }}</p>
          }
        }
        @default {
          @if (isBoard()) {
            <!-- A board, a map and a time board load when a page shows one. -->
            @defer (on immediate) { <xrm-page-board [node]="node()" [bare]="bare()" /> }
            @placeholder { <div class="card"><base-message kind="loading" [rows]="5" /></div> }
            @error { <p class="notice" data-tone="danger" role="alert" data-node-error><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'pageRuntime.componentFailed' | translate }}</p> }
          } @else { <xrm-page-rows [node]="node()" [bare]="bare()" /> }
        }
      }
    }
  `,
  styles: `
    :host { display: contents; }
    .side { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); align-items: start; gap: 1rem; }
    .said { display: grid; gap: .25rem; }
    .said h2 { margin: 0; font-size: var(--text-section); }
    .said p { max-inline-size: 72ch; margin: 0; white-space: pre-line; }
    .press { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
    .press .notice { margin: 0; }
  `,
})
export class PageNodeComponent {
  protected readonly ctx = inject(PageContext);
  protected readonly events = inject(PageEvents);
  protected readonly outcomeIcon = OUTCOME_ICONS;
  private readonly data = inject(PageDataService);
  private readonly lang = inject(LangService);
  private readonly blocks = inject(PAGE_BLOCKS, { optional: true });

  readonly node = input.required<PageNode>();
  /** Its title stands above it already: on its tab. */
  readonly bare = input(false, { transform: booleanAttribute });

  /** F8-T10: a custom part's registered block, once loaded. */
  protected readonly block = signal<Type<unknown> | null>(null);
  protected readonly blockFailed = signal(false);

  protected readonly shows = computed(() => this.ctx.shows(this.node()));
  protected readonly children = computed(() => this.node().children ?? []);
  protected readonly heading = computed(() => this.written('title'));

  /** Figures always stand side by side; other parts when their section says so. */
  protected readonly arrangement = computed(() => {
    const children = this.children();
    if (children.length > 1 && children.every(child => child.type === 'metric')) return 'figures';
    return this.node().props?.layout === 'row' ? 'side' : 'page-stack';
  });

  /** The tab somebody opened; the first one until then. */
  protected readonly chosen = signal<string | null>(null);
  protected readonly tabs = computed(() => this.children().filter(child => this.ctx.shows(child)));
  protected readonly open = computed(() => this.tabs().find(child => child.id === this.chosen()) ?? this.tabs().at(0) ?? null);

  /** T3-T2: a custom part that names a component object (its id) rather than a registered block. */
  protected readonly found = computed(() => findBlock(this.blocks, this.node().component));
  protected readonly componentId = computed(() => {
    const name = this.node().component ?? '';
    return COMPONENT_ID.test(name) && !this.found() ? name : null;
  });

  /** Drawn like the view it shows; what happened around a record stands in one column. */
  protected readonly isBoard = computed(() => {
    const { type, binding } = this.node();
    if (!this.data.inApp || !binding || binding.query) return false;
    return type === 'kanban' || type === 'map' || (type === 'timeline' && !!binding.view);
  });

  constructor() {
    effect(() => {
      const found = this.shows() && this.node().type === 'custom' ? this.found() : null;
      untracked(() => {
        this.block.set(null);
        this.blockFailed.set(false);
        if (found) void found.load().then(type => { if (this.found() === found) this.block.set(type); }, () => this.blockFailed.set(true));
      });
    });
    effect(() => {
      const node = this.node();
      if (this.shows()) untracked(() => this.events.fire(node, 'load'));
    });
  }

  protected written(key: string): string {
    return textProp(this.node().props, key, this.ctx.arabic());
  }

  protected nameOf(child: PageNode, at: number): string {
    return textProp(child.props, 'title', this.ctx.arabic()) || this.lang.translate('pageRuntime.tab', { n: at + 1 });
  }
}
