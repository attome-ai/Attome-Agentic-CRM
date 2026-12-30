import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, model, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import type { ApiError } from '@attome/base';
import { AddressPipe, StatusComponent } from '@attome/base/ui';

/** The thing in the middle, as far as the frame needs it: what was done there can be taken back. */
export interface DesignSurface {
  stack(): { canUndo(): boolean; canRedo(): boolean };
  undo(): void;
  redo(): void;
}

/** The screen sizes a designer can draw its thing for. */
export type DesignDevice = 'desktop' | 'tablet' | 'phone';

const DEVICE_ICONS: Record<DesignDevice, string> = {
  desktop: 'las la-desktop', tablet: 'las la-tablet', phone: 'las la-mobile',
};
const PANES = ['parts', 'stage', 'settings'] as const;

/** Where and by which rule a definition is wrong, as the server puts it in front of each fault: `/values/0/code invalid: `. */
const PLACE = /^(?:\/\S*)? [a-z_]+: (?=\S)/;

/** What the server found wrong with a definition, one sentence for each fault. Pure. */
export function plainFaults(text: string): string {
  const faults = text.split(/; (?=\/| [a-z_]+: )/);
  if (!faults.every(fault => PLACE.test(fault))) return text;
  return [...new Set(faults.map(fault => fault.replace(PLACE, '')).map(fault => `${fault.charAt(0).toUpperCase()}${fault.slice(1)}.`))].join(' ');
}

/**
 * Why a save or a publish did not work, in words: somebody else saved it
 * first, its new name is taken (`named`: this save gives it one), or what the
 * server says.
 */
export function designError(lang: LangService, error: ApiError, named = false): string {
  if (error.code === 'version_conflict') return lang.translate('canvas.conflict');
  return named && error.kind === 'conflict' ? lang.translate('canvas.nameTaken') : plainFaults(lang.errorText(error));
}

/**
 * The frame every designer works in: what is being designed and whether it
 * is saved, undo and redo, the screen size and the language it is drawn in,
 * Preview, Save and Publish in one bar; what can be added at the start, the
 * thing itself in the middle, the settings of the chosen part at the end.
 * On a narrow screen one of the three shows at a time.
 *
 * Slots: `designerParts`, `designerSettings`, `designerTools` (more buttons
 * in the bar); everything else is the thing itself. The page around it says
 * what would be lost (`UnsavedWork`).
 */
@Component({
  selector: 'xrm-designer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, RouterLink, StatusComponent, TranslatePipe],
  host: { '(keydown)': 'onKey($event)' },
  template: `
    <header class="dz-bar">
      <a class="icon-btn" data-testid="designer-back" [routerLink]="back() | address" [attr.aria-label]="backLabel()" [attr.title]="backLabel()"><i class="las la-arrow-left flip-rtl" aria-hidden="true"></i></a>
      <div class="dz-name">
        <h1 dir="auto">{{ heading() || ('names.unnamed' | translate) }}</h1>
        <p role="status" data-testid="designer-status">{{ status() }}</p>
      </div>
      @if (state(); as s) { <base-status [state]="s" /> }
      <div class="dz-tools">
        @if (canvas(); as c) {
          <button type="button" class="icon-btn" data-testid="canvas-undo" [disabled]="!c.stack().canUndo()" [attr.aria-label]="'canvas.undo' | translate" [attr.title]="'canvas.undo' | translate" (click)="c.undo()"><i class="las la-undo" aria-hidden="true"></i></button>
          <button type="button" class="icon-btn" data-testid="canvas-redo" [disabled]="!c.stack().canRedo()" [attr.aria-label]="'canvas.redo' | translate" [attr.title]="'canvas.redo' | translate" (click)="c.redo()"><i class="las la-redo" aria-hidden="true"></i></button>
        }
        @if (devices().length > 1) {
          <div class="seg" role="group" [attr.aria-label]="'canvas.screen' | translate">
            @for (d of devices(); track d) {
              <button type="button" [attr.data-device]="d" [attr.aria-pressed]="device() === d" [attr.aria-label]="'canvas.device.' + d | translate" [attr.title]="'canvas.device.' + d | translate" (click)="device.set(d)"><i [class]="icons[d]" aria-hidden="true"></i></button>
            }
          </div>
        }
        @if (language(); as current) {
          <div class="seg" role="group" [attr.aria-label]="'canvas.language' | translate">
            <button type="button" lang="en" [attr.aria-pressed]="current === 'en'" (click)="language.set('en')">English</button>
            <button type="button" lang="ar" [attr.aria-pressed]="current === 'ar'" (click)="language.set('ar')">العربية</button>
          </div>
        }
        <ng-content select="[designerTools]" />
      </div>
      <div class="btn-row-inline">
        @if (preview() !== null) {
          <button type="button" class="btn" data-testid="designer-preview" (click)="preview.set(!preview())"><i [class]="preview() ? 'las la-pen' : 'las la-eye'" aria-hidden="true"></i>{{ (preview() ? 'canvas.design' : 'canvas.preview') | translate }}</button>
        }
        <button type="button" [class]="publishable() ? 'btn' : 'btn-primary'" data-testid="designer-save" [disabled]="busy() || !dirty()" (click)="save.emit()">{{ 'canvas.save' | translate }}</button>
        @if (publishable()) {
          <button type="button" class="btn-primary" data-testid="designer-publish" [disabled]="busy()" (click)="publish.emit()"><i class="las la-check" aria-hidden="true"></i>{{ 'canvas.publish' | translate }}</button>
        }
      </div>
    </header>

    <div class="dz-says">
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @else if (notice(); as message) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ message }}</p> }
      <ng-content select="[designerNote]" />
      @if (!preview()) {
        <div class="seg dz-switch" role="group" [attr.aria-label]="'canvas.panes' | translate">
          @for (p of panes; track p) { <button type="button" [attr.aria-pressed]="pane() === p" (click)="pane.set(p)">{{ 'canvas.pane.' + p | translate }}</button> }
        </div>
      }
    </div>

    <div class="dz-body" [attr.data-pane]="pane()" [class.dz-preview]="preview()">
      <section class="dz-side" data-side="parts" [attr.aria-label]="'canvas.pane.parts' | translate"><ng-content select="[designerParts]" /></section>
      <section class="dz-stage" [attr.data-device]="device()" [attr.data-wide]="wide() || null"><div class="dz-sheet"><ng-content /></div></section>
      <section class="dz-side" data-side="settings" [attr.aria-label]="'canvas.pane.settings' | translate"><ng-content select="[designerSettings]" /></section>
    </div>
  `,
  styles: [`
    :host { display: flex; flex-direction: column; block-size: 100%; min-block-size: 0; container-type: inline-size; }
    .dz-bar { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; padding: .625rem 1rem; border-block-end: 1px solid var(--color-border); background: var(--color-bg-alt); }
    .dz-name { flex: 1 1 12rem; min-inline-size: 0; }
    .dz-name h1 { margin: 0; overflow: hidden; font-size: var(--text-section); font-weight: 600; line-height: 1.375rem; text-overflow: ellipsis; white-space: nowrap; }
    .dz-name p { margin: 0; color: var(--color-text-secondary); font-size: var(--text-note); }
    .dz-tools { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .dz-says { display: grid; gap: .5rem; padding: .5rem 1rem; }
    .dz-says:not(:has(> *)) { display: none; }
    .dz-switch { display: none; justify-self: start; }
    .dz-body { display: grid; flex: 1; grid-template-columns: 16rem minmax(0, 1fr) 18rem; min-block-size: 0; }
    .dz-side { display: grid; align-content: start; gap: 1rem; min-block-size: 0; overflow-y: auto; padding: 1rem; background: var(--color-bg-alt); }
    .dz-side[data-side='parts'] { border-inline-end: 1px solid var(--color-border); }
    .dz-side[data-side='settings'] { border-inline-start: 1px solid var(--color-border); }
    .dz-stage { min-block-size: 0; overflow: auto; padding: 1.5rem; }
    .dz-sheet { max-inline-size: 60rem; margin-inline: auto; }
    .dz-stage[data-wide] .dz-sheet { max-inline-size: none; }
    .dz-stage[data-device='tablet'] .dz-sheet { max-inline-size: 48rem; }
    .dz-stage[data-device='phone'] .dz-sheet { max-inline-size: 24.375rem; }
    .dz-preview { grid-template-columns: minmax(0, 1fr); }
    .dz-preview .dz-side { display: none; }
    @container (max-width: 60rem) {
      .dz-switch { display: inline-flex; }
      .dz-body { grid-template-columns: minmax(0, 1fr); }
      .dz-side { border: 0 !important; }
      .dz-stage { padding: 1rem; }
      .dz-body[data-pane='stage'] .dz-side,
      .dz-body[data-pane='parts'] > :not([data-side='parts']),
      .dz-body[data-pane='settings'] > :not([data-side='settings']) { display: none; }
      .dz-body.dz-preview > .dz-stage { display: block; }
    }
  `],
})
export class DesignerComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** What is being designed, by its own name. */
  readonly heading = input.required<string>();
  /** What it is: "Form for Account". */
  readonly lead = input('');
  readonly back = input.required<string>();
  readonly backLabel = input.required<string>();
  readonly canvas = input<DesignSurface | undefined>();
  /** `draft` or `published`. */
  readonly state = input<string | null>(null);
  readonly dirty = input(false);
  readonly busy = input(false);
  /** The version the last save made. */
  readonly version = input<number | null>(null);
  readonly error = input<string | null>(null);
  readonly notice = input<string | null>(null);
  readonly publishable = input(false);
  /** It takes all the room there is on a wide screen. */
  readonly wide = input(false, { transform: booleanAttribute });
  readonly devices = input<readonly DesignDevice[]>([]);
  readonly device = model<DesignDevice>('desktop');
  /** The language it is drawn in; `null` for a thing with one language. */
  readonly language = model<'en' | 'ar' | null>(null);
  /** Whether the preview shows instead of the design; `null` for a designer without one. */
  readonly preview = model<boolean | null>(null);

  readonly save = output<void>();
  readonly publish = output<void>();

  protected readonly icons = DEVICE_ICONS;
  protected readonly panes = PANES;
  protected readonly pane = signal<(typeof PANES)[number]>('stage');

  protected readonly status = computed(() => {
    const version = this.version();
    const saved = this.busy() ? this.lang.translate('canvas.saving')
      : this.dirty() ? this.lang.translate('canvas.unsaved')
        : version !== null ? this.lang.translate('canvas.savedAs', { n: this.format.number(version) }) : '';
    return [this.lead(), saved].filter(Boolean).join(' · ');
  });

  protected onKey(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (this.dirty() && !this.busy()) this.save.emit();
    }
  }
}
