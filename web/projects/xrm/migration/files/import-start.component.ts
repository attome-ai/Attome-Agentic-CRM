import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LocalFormat, TranslatePipe, saveFile } from '@attome/base';
import { FileDropComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { firstValueFrom } from 'rxjs';

import { csvLine, takesCells } from './import-fields';
import { ImportJobsService } from './import-jobs.service';
import { ImportWords } from './import-words';

/** The text encodings a CSV file is saved in, besides the one it shows itself. */
const ENCODINGS = ['utf-8', 'windows-1256', 'windows-1252', 'utf-16le'] as const;
const FILE = /\.(?:csv|xlsx)$/i;

/** The first step of an import: what the rows become, and the file. */
@Component({
  selector: 'xrm-import-start',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FileDropComponent, TranslatePipe, TypePickerComponent],
  template: `
    <form class="card field-stack" data-testid="import-start" (submit)="$event.preventDefault(); read()">
      <div class="field"><label for="import-type">{{ 'imports.into' | translate }}</label>
        <xrm-type-picker required inputId="import-type" testId="import-type" [value]="entity()" (valueChange)="entity.set($event)" />
        @if (entity()) { <span class="hint"><button type="button" class="btn-link" data-template [disabled]="busy()" (click)="template()">{{ 'imports.template' | translate }}</button></span> }
      </div>
      @if (file(); as chosen) {
        <div class="file-row" data-file>
          <i class="las la-file-alt" aria-hidden="true"></i><span class="file-name" dir="auto">{{ chosen.name }}</span><span class="muted">{{ format.bytes(chosen.size) }}</span>
          <button type="button" class="icon-btn icon-btn-small" data-other [attr.aria-label]="'imports.otherFile' | translate" [disabled]="busy()" (click)="file.set(null)"><i class="las la-times" aria-hidden="true"></i></button>
        </div>
        @if (isWorkbook()) {
          <label class="field"><span>{{ 'imports.sheet' | translate }}</span>
            <input maxlength="100" dir="auto" autocomplete="off" data-sheet [value]="sheet()" (input)="sheet.set($any($event.target).value)" /><span class="hint">{{ 'imports.sheetHint' | translate }}</span></label>
        } @else {
          <label class="field"><span>{{ 'imports.encoding' | translate }}</span>
            <select data-encoding (change)="encoding.set($any($event.target).value)">
              <option value="" [selected]="!encoding()">{{ 'imports.encodings.auto' | translate }}</option>
              @for (one of encodings; track one) { <option [value]="one" [selected]="encoding() === one">{{ words.say('encodings.' + one) }}</option> }
            </select><span class="hint">{{ 'imports.encodingHint' | translate }}</span></label>
        }
      } @else {
        <base-file-drop accept=".csv,.xlsx" testId="import-file" [label]="'imports.drop' | translate" [hint]="'imports.dropHint' | translate" (files)="take($event[0])" />
      }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <div class="btn-row-inline"><button type="submit" class="btn btn-primary" data-read [disabled]="busy() || !entity() || !file()">{{ 'imports.read' | translate }}</button></div>
    </form>
  `,
  styles: ':host { display: block; max-inline-size: 44rem; }',
})
export class ImportStartComponent {
  private readonly service = inject(ImportJobsService);
  private readonly entities = inject(EntityService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(ImportWords);

  /** The record type the page was opened for. */
  readonly type = input<string | null>(null);

  protected readonly encodings = ENCODINGS;
  protected readonly entity = linkedSignal<string | null>(() => this.type());
  protected readonly file = signal<File | null>(null);
  protected readonly isWorkbook = computed(() => /\.xlsx$/i.test(this.file()?.name ?? ''));
  protected readonly encoding = signal('');
  protected readonly sheet = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected take(file: File): void {
    const readable = FILE.test(file.name);
    this.file.set(readable ? file : null);
    this.failed.set(readable ? null : this.words.say('notAFile'));
  }

  /** Sends the file; its columns are matched to fields on the import's own page. */
  protected async read(): Promise<void> {
    const entity = this.entity();
    const file = this.file();
    if (this.busy() || !entity || !file) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      const sheet = this.isWorkbook() ? this.sheet().trim() : '';
      const encoding = this.isWorkbook() ? '' : this.encoding();
      const { job_id, existing } = await firstValueFrom(this.service.upload(entity, file, { ...(sheet && { sheet }), ...(encoding && { encoding }) }));
      await this.router.navigate([], { relativeTo: this.route, queryParams: { type: entity, id: job_id, again: existing ? 1 : null } });
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }

  /** A file with the headings of every field that can be filled, for somebody who starts from nothing. */
  protected async template(): Promise<void> {
    const entity = this.entity();
    if (!entity) return;
    this.busy.set(true);
    try {
      const { fields } = await firstValueFrom(this.entities.getSchema(entity));
      const headings = fields.filter(takesCells).map(field => field.display_name || field.name);
      // The mark at its start tells Excel that the letters are Unicode.
      saveFile(`${entity}.csv`, `\uFEFF${csvLine(headings)}\r\n`, 'text/csv');
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }
}
