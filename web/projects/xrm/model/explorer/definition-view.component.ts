import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { DefinitionKindPipe, definitionAddress } from '@attome/xrm/core/admin/data';
import { layerName } from '@attome/xrm/core/generic/components';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { ModelService, type ObjectVersion, type PatchOp, type VersionSummary } from '../model.service';
import { changeValue, changeWord } from './changes';
import { PublishCheckComponent } from './publish-check.component';

/**
 * One definition: what the last change to it was, or what lies between any
 * two of its versions, and who saved them. The whole text of both sides is
 * one step further down.
 */
@Component({
  selector: 'xrm-definition-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, DefinitionKindPipe, MessageComponent, PageHeaderComponent, PublishCheckComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-page-header [heading]="object()?.name ?? (kind() | definitionKind)" [crumb]="kind() | definitionKind" [crumbLink]="'/xrm/model/explorer?kind=' + kind()">
      @if (editor(); as address) { <a class="btn" data-editor [routerLink]="address | address"><i class="las la-pen" aria-hidden="true"></i>{{ 'metadataExplorer.edit' | translate }}</a> }
    </base-page-header>
    @if (error(); as message) {
      <base-message kind="error" [text]="message" (retry)="read()" />
    } @else if (!object()) {
      <base-message kind="loading" [rows]="6" />
    } @else {
      @if (unused().length) {
        <div class="notice" data-tone="info" data-unused-items>
          <i class="las la-info-circle" aria-hidden="true"></i>
          <div><p>{{ 'metadataExplorer.unusedTitle' | translate }}</p><ul>@for (item of unused(); track item) { <li dir="auto">{{ item }}</li> }</ul></div>
        </div>
      }
      <div class="with-aside">
        <div>
          @if (object()!.state === 'draft') { <xrm-publish-check [kind]="kind()" [id]="id()" [doc]="object()!.doc" /> }
          <section class="card">
            <div class="section-header">
              <h2>{{ 'metadataExplorer.changes' | translate }}</h2>
              @if (versions().length > 1) {
                <label class="inline-field"><span>{{ 'metadataExplorer.from' | translate }}</span>
                  <select data-from (change)="compare(+$any($event.target).value, to()!)">
                    @for (one of versions(); track one.version_no) { <option [value]="one.version_no" [selected]="one.version_no === from()">{{ one.version_no }}</option> }
                  </select></label>
                <label class="inline-field"><span>{{ 'metadataExplorer.to' | translate }}</span>
                  <select data-to (change)="compare(from()!, +$any($event.target).value)">
                    @for (one of versions(); track one.version_no) { <option [value]="one.version_no" [selected]="one.version_no === to()">{{ one.version_no }}</option> }
                  </select></label>
              }
            </div>
            @if (versions().length < 2) { <p class="muted">{{ 'metadataExplorer.onlyOne' | translate }}</p> }
            @else if (compareError(); as message) { <base-message kind="error" [text]="message" (retry)="compare(from()!, to()!)" /> }
            @else if (!changes()) { <base-message kind="loading" [rows]="3" /> }
            @else if (!changes()!.length) { <p class="muted">{{ 'metadataExplorer.noChanges' | translate }}</p> }
            @else {
              <ul class="row-list" data-testid="definition-changes">
                @for (change of changes(); track $index) {
                  <li>
                    <span class="badge" [attr.data-tone]="tones[word(change)]">{{ 'metadataExplorer.change.' + word(change) | translate }}</span>
                    <div class="row-text"><code dir="ltr">{{ change.path }}</code>@if (value(change); as text) { <span class="row-note" dir="auto">{{ text }}</span> }</div>
                  </li>
                }
              </ul>
            }
          </section>
          <details class="card" data-testid="definition-text">
            <summary>{{ 'metadataExplorer.whole' | translate }}</summary>
            <div class="sides">
              @for (side of sides(); track side.version_no) {
                <div><h3>{{ 'metadataExplorer.version' | translate: { n: side.version_no } }}</h3><pre dir="ltr" tabindex="0">{{ pretty(side) }}</pre></div>
              }
            </div>
          </details>
        </div>
        <aside>
          <section class="card">
            <h2>{{ 'metadataExplorer.about' | translate }}</h2>
            <dl class="facts">
              <dt>{{ 'metadataExplorer.kind' | translate }}</dt><dd>{{ kind() | definitionKind }}</dd>
              <dt>{{ 'metadataExplorer.state' | translate }}</dt><dd><base-status [state]="object()!.state" /></dd>
              @if (object()!.owner_layer; as layer) { <dt>{{ 'metadataExplorer.layer' | translate }}</dt><dd>{{ layerWord(layer) }}</dd> }
              <dt>{{ 'metadataExplorer.changed' | translate }}</dt><dd>{{ format.moment(object()!.created_at) }}</dd>
            </dl>
          </section>
          <section class="card">
            <h2>{{ 'metadataExplorer.versions' | translate }}</h2>
            <ol class="timeline" data-testid="definition-versions">
              @for (one of versions(); track one.version_no) {
                <li><span><strong>{{ 'metadataExplorer.version' | translate: { n: one.version_no } }}</strong> <base-status [state]="one.state" /></span>
                  <small class="muted">{{ format.moment(one.created_at) }}</small>
                  @if (one.created_by) { <small><xrm-record-name [id]="one.created_by" /></small> }</li>
              }
            </ol>
          </section>
        </aside>
      </div>
    }
  `,
  styles: `
    .sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); gap: 1rem; }
    .sides > * { min-inline-size: 0; }
    pre { max-block-size: 32rem; margin: 0; padding: .75rem; overflow: auto; border-radius: var(--radius); background: var(--color-surface-muted); font-size: var(--text-note); }
  `,
})
export class DefinitionViewComponent {
  private readonly lang = inject(LangService);
  private readonly model = inject(ModelService);
  protected readonly format = inject(LocalFormat);

  readonly kind = input.required<string>();
  readonly id = input.required<string>();

  readonly object = signal<ObjectVersion | null>(null);
  readonly versions = signal<readonly VersionSummary[]>([]);
  readonly error = signal<string | null>(null);
  readonly from = signal<number | null>(null);
  readonly to = signal<number | null>(null);
  readonly changes = signal<readonly PatchOp[] | null>(null);
  readonly compareError = signal<string | null>(null);
  private readonly texts = signal<ReadonlyMap<number, ObjectVersion>>(new Map());
  /** AK6-T2: the entries of an app's menu nobody opened in 60 days. */
  readonly unused = signal<readonly string[]>([]);

  readonly editor = computed(() => definitionAddress(this.kind(), this.id()));
  /** The versions that are compared, or the only one there is. */
  readonly sides = computed(() => {
    const texts = this.texts();
    const wanted = this.versions().length > 1 ? [this.from(), this.to()] : [this.object()?.version_no ?? null];
    return [...new Set(wanted)].flatMap(no => { const side = no === null ? undefined : texts.get(no); return side ? [side] : []; });
  });
  protected readonly tones = { added: 'good', removed: 'danger', changed: 'info', moved: 'info' } as const;
  protected readonly word = (change: PatchOp): ReturnType<typeof changeWord> => changeWord(change.op);
  protected readonly value = changeValue;

  constructor() {
    effect(() => {
      this.kind();
      this.id();
      untracked(() => this.read());
    });
  }

  protected layerWord(layer: string): string { return layerName(this.lang, layer); }
  protected pretty(version: ObjectVersion): string { return JSON.stringify(version.doc, null, 2); }

  read(): void {
    const [kind, id] = [this.kind(), this.id()];
    const here = (): boolean => this.kind() === kind && this.id() === id;
    const failed = (e: ApiError): void => { if (here()) this.error.set(this.lang.errorText(e)); };
    this.error.set(null);
    this.object.set(null);
    this.versions.set([]);
    this.unused.set([]);
    this.model.object(kind, id).subscribe({
      next: object => {
        if (!here()) return;
        this.object.set(object);
        this.texts.set(new Map([[object.version_no, object]]));
        // The newest beside the one before it.
        this.model.history(kind, id).subscribe({
          next: page => {
            if (!here()) return;
            this.versions.set(page.items);
            if (page.items.length > 1) this.compare(page.items[1].version_no, page.items[0].version_no);
          },
          error: failed,
        });
      },
      error: failed,
    });
    if (kind === 'navigation') {
      this.model.menuUsage(id).subscribe({
        next: page => { if (here()) this.unused.set(page.items.filter(one => one.unused).map(one => one.item)); },
        error: () => undefined,
      });
    }
  }

  compare(from: number, to: number): void {
    const [kind, id] = [this.kind(), this.id()];
    this.from.set(from);
    this.to.set(to);
    this.compareError.set(null);
    if (from === to) {
      this.changes.set([]);
      return;
    }
    this.changes.set(null);
    const here = (): boolean => this.id() === id && this.from() === from && this.to() === to;
    const failed = (e: ApiError): void => { if (here()) this.compareError.set(this.lang.errorText(e)); };
    this.model.diff(kind, id, from, to).subscribe({ next: page => { if (here()) this.changes.set(page.items); }, error: failed });
    for (const no of [from, to].filter(one => !this.texts().has(one))) {
      this.model.version(kind, id, no).subscribe({ next: version => this.texts.update(all => new Map(all).set(no, version)), error: failed });
    }
  }
}
