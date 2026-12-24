import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { renderCode, type CodeKind } from '@attome/base/scan';
import { ModalComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';

/** The link a record's QR code carries: entity and id only, so it grants nothing. Pure. */
export function recordLink(origin: string, entity: string, id: string): string {
  return `${origin.replace(/\/+$/, '')}/r/${encodeURIComponent(entity)}/${encodeURIComponent(id)}`;
}

/**
 * B16-T11: "QR code" from a record's More menu. It draws a QR code of the
 * record's link (`/r/{entity}/{id}`; whoever scans it signs in and the
 * record's own access decides what they see), or a barcode of one of the
 * record's text or number values, as an SVG picture to download or print.
 */
@Component({
  selector: 'xrm-record-code',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal [open]="open()" [heading]="'recordCode.title' | translate" testId="record-code-panel" (closed)="closed.emit()">
      <div class="field-stack">
        @if (image(); as src) {
          <img class="code" data-testid="record-code-image" [src]="src" [attr.alt]="'recordCode.alt' | translate" />
        }
        @if (failed()) {
          <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'recordCode.cannot' | translate }}</p>
        }
        @if (!source()) { <p class="hint">{{ 'recordCode.linkHint' | translate }}</p> }
        @if (valueFields().length) {
          <label class="field">
            <span>{{ 'recordCode.what' | translate }}</span>
            <select (change)="source.set($any($event.target).value)">
              <option value="" [selected]="!source()">{{ 'recordCode.link' | translate }}</option>
              @for (field of valueFields(); track field.name) {
                <option [value]="field.name" [selected]="field.name === source()">{{ field.display_name || field.name }}</option>
              }
            </select>
          </label>
        }
        @if (source()) {
          <label class="field">
            <span>{{ 'recordCode.kind' | translate }}</span>
            <select (change)="kind.set($any($event.target).value)">
              @for (option of kinds; track option) {
                <option [value]="option" [selected]="option === kind()">{{ 'recordCode.kinds.' + option | translate }}</option>
              }
            </select>
          </label>
        }
      </div>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button>
        @if (image(); as src) {
          <a class="btn-primary" [href]="src" [attr.download]="fileName()">{{ 'recordCode.download' | translate }}</a>
        }
      </ng-container>
    </base-modal>
  `,
  // A camera reads dark on light only, so the code keeps its white paper in the dark look.
  styles: '.code { align-self: center; inline-size: min(100%, 15rem); padding: .75rem; border-radius: var(--radius); background: var(--color-paper); }',
})
export class RecordCodeComponent {
  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  /** The record's fields and current values, for a barcode of a value. */
  readonly fields = input<readonly FieldSchema[]>([]);
  readonly values = input<Readonly<Record<string, unknown>>>({});
  readonly open = input(false);
  readonly closed = output<void>();

  readonly kinds: readonly CodeKind[] = ['qr', 'code128', 'ean13', 'datamatrix'];
  /** `''` is the record's link; else a field name. */
  readonly source = signal('');
  readonly kind = signal<CodeKind>('code128');
  readonly image = signal<string | null>(null);
  readonly failed = signal(false);

  readonly valueFields = computed(() => this.fields().filter(({ name, field_type }) =>
    (field_type === 'text' || field_type === 'number') && String(this.values()[name] ?? '') !== ''));
  readonly fileName = computed(() => `${this.entity()}-${this.source() || 'link'}.svg`);

  constructor() {
    effect(() => {
      if (!this.open()) return;
      const field = this.source();
      const kind = field ? this.kind() : 'qr';
      const text = field
        ? String(this.values()[field] ?? '')
        : recordLink(globalThis.location?.origin ?? '', this.entity(), this.recordId());
      untracked(() => void this.draw(kind, text));
    });
  }

  private async draw(kind: CodeKind, text: string): Promise<void> {
    try {
      const svg = await renderCode(kind, text);
      this.image.set(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      this.failed.set(false);
    } catch {
      this.image.set(null);
      this.failed.set(true);
    }
  }
}
