import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MenuComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { apiName, humanise } from '@attome/xrm/core/admin/data';
import { FieldNamePipe } from '@attome/xrm/core/entity/data';
import { ChoicePillComponent } from '@attome/xrm/core/generic/components';
import { EntityNamePipe } from '@attome/xrm/core/shipped-names';

import { type DefinitionChoice, DefinitionListComponent } from '../definition-list.component';
import { DefinitionPage } from '../definition-page';
import type { ObjectVersion } from '../model.service';
import { type OptionRow, type OptionValue, codeFor, moved, nextColour, problemOf, rowsOf, valuesOf } from './option-rows';

/**
 * A5-T4: the option lists, choices that fields of several record types share.
 * A choice has a name in both languages, a colour if it wants one, a place in
 * the list and a code that records keep: once the list is in use a choice can
 * be taken off the forms, but neither it nor its code goes. Saving puts the
 * list in use at once.
 */
@Component({
  selector: 'xrm-option-set-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ChoicePillComponent, DefinitionListComponent, EntityNamePipe, FieldNamePipe, MenuComponent, MessageComponent, PageHeaderComponent, RouterLink, StatusComponent, TranslatePipe,
  ],
  templateUrl: './option-set-editor.component.html',
  styles: `
    td > input:is([type='text']) { min-inline-size: 9rem; }
    .grip { display: inline-grid; place-items: center; inline-size: 1.5rem; color: var(--color-text-secondary); cursor: grab; }
    .colour > input { flex: none; }
    [data-over='before'] > td { box-shadow: inset 0 2px var(--color-accent); }
    [data-over='after'] > td { box-shadow: inset 0 -2px var(--color-accent); }
  `,
})
export class OptionSetEditorComponent extends DefinitionPage {
  readonly choices = computed<DefinitionChoice[]>(() => (this.all() ?? []).map(one => ({
    id: one.id, name: this.nameOf(one.name), note: one.published === false ? this.lang.translate('optionSets.draft') : '',
  })));

  readonly rows = signal<readonly OptionRow[]>([]);
  readonly uses = signal<readonly { entity: string; field: string }[] | null>(null);
  /** What a field's options say to use this list. */
  readonly connection = computed(() => JSON.stringify({ option_set: this.name() }));

  private keys = 0;
  /** The row that is carried, and the one it is held over. */
  private readonly carried = signal<number | null>(null);
  private readonly over = signal<number | null>(null);

  protected readonly kind = 'option_set';

  /** Names are API names; a person reads them as words. */
  protected nameOf(name: string): string { return humanise(name); }

  protected written(): string { return JSON.stringify(valuesOf(this.rows())); }

  protected show(object: ObjectVersion | null): void {
    this.uses.set(null);
    if (!object) {
      this.rows.set([]);
      this.add();
      return;
    }
    const values = (object.doc as { values?: OptionValue[] } | null)?.values ?? [];
    const known = this.all()?.find(one => one.id === object.id)?.published ?? object.state === 'published';
    this.rows.set(rowsOf(values, known));
    this.keys = values.length;
    this.model.impact('option_set', object.id).subscribe({
      next: report => { if (this.wanted() === object.id) this.uses.set(report.fields ?? []); },
      error: () => { if (this.wanted() === object.id) this.uses.set([]); },
    });
  }

  protected override used(): void {
    this.rows.update(rows => rows.map(row => ({ ...row, kept: true, follows: false })));
  }

  protected tidyName(): void { this.name.update(name => apiName(name) || name); }

  add(): void {
    this.done.set(false);
    this.rows.update(rows => [...rows, { key: this.keys++, code: '', english: '', arabic: '', colour: '', offered: true, kept: false, follows: true }]);
  }

  set(row: OptionRow, part: Partial<OptionRow>): void {
    this.done.set(false);
    this.rows.update(rows => rows.map(one => (one.key === row.key ? { ...one, ...part } : one)));
  }

  /** A new choice takes its code from its English name until somebody writes one. */
  rename(row: OptionRow, english: string): void {
    const code = row.kept || !row.follows ? row.code : codeFor(english, this.rows().filter(one => one.key !== row.key));
    this.set(row, { english, code });
  }

  paint(row: OptionRow): void { this.set(row, { colour: nextColour(this.rows()) }); }

  remove(row: OptionRow): void {
    this.done.set(false);
    this.rows.update(rows => rows.filter(one => one.key !== row.key));
  }

  move(from: number, to: number): void {
    this.done.set(false);
    this.rows.update(rows => moved(rows, from, to));
  }

  protected lift(event: DragEvent, index: number): void {
    // Firefox only carries something that has data.
    event.dataTransfer?.setData('text/plain', this.rows()[index].code);
    const row = (event.target as HTMLElement).closest('tr');
    if (row) event.dataTransfer?.setDragImage(row, 0, 0);
    this.carried.set(index);
  }

  protected hover(event: DragEvent, index: number): void {
    if (this.carried() === null) return;
    event.preventDefault();
    this.over.set(index);
  }

  /** On which side of a row the carried one would come down. */
  protected edge(index: number): 'before' | 'after' | null {
    const from = this.carried();
    if (from === null || from === index || this.over() !== index) return null;
    return from < index ? 'after' : 'before';
  }

  protected drop(to: number): void {
    const from = this.carried();
    if (from !== null && from !== to) this.move(from, to);
    this.lay();
  }

  protected lay(): void {
    this.carried.set(null);
    this.over.set(null);
  }

  save(): void {
    const wrong = problemOf(this.rows());
    if (wrong) this.refuse(wrong.key, wrong.about);
    else this.put([{ op: 'set', path: '/values', value: valuesOf(this.rows()) }]);
  }
}
