import { Injectable, inject, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { BulkJobRunner, isBulkTerminal } from '@attome/xrm/core/entity/shared';
import type { QueryFilter } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';
import { ListQuery, WHOLE_LIST } from './list-query';

export type ExportFormat = 'xlsx' | 'csv' | 'parquet';

/**
 * A list as a file. The server writes it, with the same rights as the screen.
 * It knows a list's conditions, but neither a search nor what a view leaves
 * out by itself; so up to `WHOLE_LIST` records it is told which records the
 * list shows, and for a longer list the person hears when the file differs.
 */
@Injectable()
export class ListExport {
  private readonly entities = inject(EntityService);
  private readonly jobs = inject(BulkJobRunner);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly busy = signal(false);

  /** Whether there is a list to write: a chart is none, and a joined question returns no records of one type. */
  offered(query: ListQuery): boolean { return query.kind() !== 'chart' && query.returned()?.ofOneType === true; }

  /** `translated`: the headings in the reader's language instead of the fields' technical names. */
  run(query: ListQuery, format: ExportFormat, translated: boolean): Promise<void> {
    return this.oneAtATime(async () => {
      const filters = await this.recordsOf(query);
      if (filters) await this.write(query.entity(), format, filters, translated, query.about() ? null : query.total());
    });
  }

  /** The records exactly these conditions name, `shown` of them on the screen. */
  save(entity: string, format: ExportFormat, filters: readonly QueryFilter[], shown: number): Promise<void> {
    return this.oneAtATime(() => this.write(entity, format, filters, true, shown));
  }

  private async oneAtATime(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await work();
    } catch (error) {
      this.fail(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }

  private async write(entity: string, format: ExportFormat, filters: readonly QueryFilter[], labels: boolean, shown: number | null): Promise<void> {
    const sent = await firstValueFrom(this.entities.exportRecords(entity, format, [], [...filters], { labels }));
    const file = await firstValueFrom(this.jobs.poll(() => this.entities.exportStatus(entity, sent.id), status => isBulkTerminal(status.status)));
    if (!isBulkTerminal(file.status)) return this.say('recordList.export.running');
    if (file.status !== 'completed' || !file.download_url) return this.say('recordList.export.failed');
    window.open(file.download_url, '_blank', 'noopener');
    const held = file.row_count ?? null;
    if (held !== null && shown !== null && held !== shown) {
      this.say('recordList.export.differs', { held: this.format.number(held), shown: this.format.number(shown) });
    }
  }

  /** Which records belong in the file; `null` when the person changed their mind. */
  private async recordsOf(query: ListQuery): Promise<QueryFilter[] | null> {
    if ((query.total() ?? Infinity) <= WHOLE_LIST) {
      const ids = (await firstValueFrom(query.all())).map(record => record.id);
      return ids.length ? [{ field: 'id', op: 'in', value: ids }] : null;
    }
    const search = query.asked().search.trim();
    if (search) {
      const sure = await this.dialogs.confirm({
        title: this.lang.translate('recordList.export.title'),
        message: this.lang.translate('recordList.export.withoutSearch', { search, most: this.format.number(WHOLE_LIST) }),
        confirmText: this.lang.translate('recordList.export.go'),
        variant: 'primary',
      });
      if (!sure) return null;
    }
    return [...query.filters()];
  }

  private say(key: string, values?: Record<string, string>): void { this.fail(this.lang.translate(key, values)); }

  private fail(message: string): void {
    void this.dialogs.error({ title: this.lang.translate('recordList.export.title'), message });
  }
}
