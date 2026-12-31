import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, output,
  signal, viewChild,
} from '@angular/core';
import { ApiError, LangService, TranslatePipe, apiErrorOf, newId } from '@attome/base';
import { ScanService } from '@attome/base/scan';
import { ModalComponent } from '@attome/base/ui';
import { Subscription } from 'rxjs';

import { EntityService } from '@attome/xrm/core/entity/data';

/** A repeat of the same code within this time is the camera seeing it again, not a new scan. */
export const SAME_SCAN_MS = 1500;
/** The most lines stored with one request. */
export const SCAN_BATCH = 20;

/** One code scanned in this session and how many lines it added. */
export interface ScannedLine { value: string; count: number; }

/** A parent link every line carries (`field = value`), as the related grid has it. */
export interface ScanLineLink { field: string; value: string; }

/** The lines with one less of a code that was not taken. */
const oneLess = (lines: readonly ScannedLine[], { value }: { value: string }): readonly ScannedLine[] =>
  lines.map(line => (line.value === value ? { value, count: line.count - 1 } : line)).filter(line => line.count > 0);

/**
 * B16-T10: continuous scanning into a related grid's lines. The camera
 * stays on; each code read adds a line of the grid's entity with the code
 * in `valueField` and the grid's parent links set, with a short beep. The
 * camera seeing the same code again within 1.5 s is ignored; a code already
 * added asks whether to add it again or skip. Lines are stored 20 at a
 * time, each on its own, and the rest with "Done": it closes once all of
 * them are, and names what was refused. A USB or Bluetooth scanner types into
 * the field and ends with Enter.
 */
@Component({
  selector: 'xrm-continuous-scan-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal [open]="true" [heading]="'relatedGrid.scan.title' | translate" [lead]="'relatedGrid.scan.count' | translate: { count: accepted() }" testId="continuous-scan" (closed)="close()">
      <div class="field-stack">
        @if (cameraOff()) {
          <p class="notice" data-tone="warning" role="status" data-testid="scan-camera-off"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'relatedGrid.scan.cameraDenied' | translate }}</p>
        } @else { <video #video playsinline muted></video> }
        <label class="field">
          <span>{{ 'relatedGrid.scan.typeOrScan' | translate }}</span>
          <input #code dir="ltr" autocomplete="off" (keydown.enter)="$event.preventDefault(); typedIn(code)">
        </label>
        @if (duplicate(); as again) {
          <div class="notice" data-tone="warning" role="alert" data-testid="scan-duplicate">
            <i class="las la-exclamation-triangle" aria-hidden="true"></i>
            <p>{{ 'relatedGrid.scan.duplicate' | translate: { value: again } }}</p>
            <button type="button" class="btn btn-sm" data-testid="scan-add-again" (click)="addAgain()">{{ 'relatedGrid.scan.addAgain' | translate }}</button>
            <button type="button" class="btn btn-sm" (click)="skip()">{{ 'relatedGrid.scan.skip' | translate }}</button>
          </div>
        }
        @if (error(); as why) { <p class="notice" data-tone="danger" role="alert" data-testid="scan-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ why }}</p> }
        @if (refused().length) {
          <div class="notice" data-tone="danger" role="alert" data-testid="scan-refused">
            <i class="las la-exclamation-circle" aria-hidden="true"></i>
            <div>
              <p>{{ 'relatedGrid.scan.refused' | translate }}</p>
              <ul>@for (one of refused(); track $index) { <li><bdi dir="ltr">{{ one.value }}</bdi>: {{ one.why }}</li> }</ul>
            </div>
          </div>
        }
        @if (lines().length) {
          <ul class="row-list">
            @for (line of lines(); track line.value) { <li><bdi class="row-text" dir="ltr">{{ line.value }}</bdi><span class="count">{{ line.count }}</span></li> }
          </ul>
        }
        <p class="hint" role="status" aria-live="polite" data-testid="scan-count">{{ 'relatedGrid.scan.written' | translate: { count: written(), pending: pendingCount() } }}</p>
      </div>
      @if (error() && pendingCount()) {
        <button modalActions type="button" class="btn" data-testid="scan-leave" (click)="closed.emit(written())">{{ 'relatedGrid.scan.leave' | translate }}</button>
      }
      <button modalActions type="button" class="btn-primary" data-testid="scan-close" [disabled]="leaving()" (click)="done(code)">
        {{ (error() && pendingCount() ? 'ui.tryAgain' : 'relatedGrid.scan.done') | translate }}
      </button>
    </base-modal>
  `,
  styles: `
    video { inline-size: 100%; border-radius: var(--radius); background: var(--color-surface-muted); }
    .row-list { max-block-size: 12rem; margin-inline: -1rem; overflow: auto; }
    .row-list > li { padding-block: .375rem; }
    .notice p, .notice ul { margin: 0; }
  `,
})
export class ContinuousScanDialogComponent {
  private readonly scanner = inject(ScanService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);

  /** The lines' entity (the related grid's). */
  readonly entityName = input.required<string>();
  /** The field each code goes into. */
  readonly valueField = input.required<string>();
  /** That field takes a number. */
  readonly numeric = input(false);
  /** The parent links each line carries. */
  readonly links = input<readonly ScanLineLink[]>([]);
  /** Closed: how many lines were written. */
  readonly closed = output<number>();

  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  /** There is no camera, or it may not be used: a scanner and the keyboard still work. */
  readonly cameraOff = signal(false);
  readonly lines = signal<readonly ScannedLine[]>([]);
  readonly accepted = signal(0);
  readonly written = signal(0);
  readonly duplicate = signal<string | null>(null);
  /** Why the last request failed; what it carried is still waiting. */
  readonly error = signal<string | null>(null);
  /** The codes that were not taken, and why. */
  readonly refused = signal<readonly { value: string; why: string }[]>([]);
  /** The codes that are not stored yet, one line each. */
  private readonly pending = signal<readonly string[]>([]);
  readonly pendingCount = computed(() => this.pending().length);
  /** "Done" was pressed: it closes when everything is stored. */
  readonly leaving = signal(false);
  /** How many refusals somebody could read before they pressed it. */
  private known = 0;
  private sending = false;
  /** The part that goes to the server, under its own key until there is an answer: trying again stores nothing twice. */
  private part: { key: string; codes: readonly string[] } | null = null;
  private last: { value: string; at: number } | null = null;
  private camera: Subscription | null = null;
  private audio: AudioContext | null = null;

  constructor() {
    afterNextRender(() => this.startCamera());
    inject(DestroyRef).onDestroy(() => this.stopCamera());
  }

  /** One code read: ignored when the camera just saw it, held for a choice when already added. */
  onScan(raw: string): void {
    const value = raw.trim();
    if (!value || this.leaving()) return;
    const now = Date.now();
    if (this.last && this.last.value === value && now - this.last.at < SAME_SCAN_MS) {
      this.last = { value, at: now };
      return;
    }
    this.last = { value, at: now };
    if (this.numeric() && !/^\d+$/.test(value)) {
      this.refused.update(all => [...all, { value, why: this.lang.translate('fieldInput.scan.notANumber') }]);
      return;
    }
    if (this.lines().some(l => l.value === value)) {
      this.duplicate.set(value);
      return;
    }
    this.accept(value);
  }

  protected typedIn(code: HTMLInputElement): void {
    this.onScan(code.value);
    code.value = '';
  }

  protected addAgain(): void {
    const value = this.duplicate();
    this.duplicate.set(null);
    if (value) this.accept(value);
  }

  protected skip(): void {
    this.duplicate.set(null);
  }

  /** "Done", with what still stands in the box. A code that is there already is asked about first. */
  protected done(code: HTMLInputElement): void {
    const asked = this.duplicate();
    this.typedIn(code);
    if (this.duplicate() === asked) this.close();
  }

  /** Closes when everything is stored. What is refused then keeps it open, to be read; so does a failure. */
  close(): void {
    if (this.leaving()) return;
    this.known = this.refused().length;
    this.leaving.set(true);
    this.store();
  }

  /** Stores what waits, a part at a time. */
  private store(): void {
    if (this.sending) return;
    this.part ??= this.pending().length ? { key: newId(), codes: this.pending().slice(0, SCAN_BATCH) } : null;
    if (!this.part) {
      if (!this.leaving()) return;
      if (this.refused().length > this.known) this.leaving.set(false);
      else this.closed.emit(this.written());
      return;
    }
    const { key, codes } = this.part;
    this.sending = true;
    this.error.set(null);
    this.entities.saveEach(codes.map((code, at) => ({ ref: `l${at}`, method: 'create', entity: this.entityName(), body: this.lineOf(code) })), key).subscribe({
      next: ({ results }) => {
        this.sending = false;
        this.part = null;
        const refused = results.flatMap(({ status, error }, at) =>
          (status >= 400 ? [{ value: codes[at], why: this.lang.errorText(apiErrorOf(status, error, null)) }] : []));
        this.refused.update(all => [...all, ...refused]);
        this.lines.update(all => refused.reduce(oneLess, all));
        this.pending.update(all => all.slice(codes.length));
        this.written.update(n => n + codes.length - refused.length);
        if (this.leaving() || this.pending().length >= SCAN_BATCH) this.store();
      },
      error: (what: ApiError) => {
        this.sending = false;
        this.leaving.set(false);
        this.error.set(this.lang.errorText(what));
      },
    });
  }

  private lineOf(code: string): Record<string, unknown> {
    const links = Object.fromEntries(this.links().map(({ field, value }) => [field, value]));
    return { ...links, [this.valueField()]: this.numeric() ? Number(code) : code };
  }

  private accept(value: string): void {
    this.lines.update(all => (all.some(line => line.value === value)
      ? all.map(line => (line.value === value ? { value, count: line.count + 1 } : line))
      : [...all, { value, count: 1 }]));
    this.pending.update(list => [...list, value]);
    this.accepted.update(n => n + 1);
    this.beep();
    // After a failure only "Try again" sends: the next code would fail the same way.
    if (this.pending().length >= SCAN_BATCH && !this.error()) this.store();
  }

  /** A short tone for each accepted scan; silent where audio is unavailable. */
  private beep(): void {
    try {
      const Ctx = (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
      if (!Ctx) return;
      this.audio ??= new Ctx();
      const osc = this.audio.createOscillator();
      const gain = this.audio.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.1;
      osc.connect(gain).connect(this.audio.destination);
      osc.start();
      osc.stop(this.audio.currentTime + 0.08);
    } catch {
      // No sound is not an error.
    }
  }

  private startCamera(): void {
    const video = this.video()?.nativeElement;
    if (!video) return;
    this.camera = this.scanner.startCamera(video, { continuous: true }).subscribe({
      next: read => this.onScan(read.rawValue),
      error: () => this.cameraOff.set(true),
    });
  }

  private stopCamera(): void {
    this.camera?.unsubscribe();
    this.camera = null;
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
  }
}
