import { computed, signal } from '@angular/core';
import type { EntitySchema } from '@attome/xrm';
import type { RecordPage, RecordValues, SavedWithRecord } from '@attome/xrm/core/entity/data';
import { vi } from 'vitest';

/** A stand-in for the record page around something that is saved with the record (`RECORD_PAGE`). */
export function testRecordPage(record: RecordValues, { fields = [], isNew = false }: { fields?: EntitySchema['fields']; isNew?: boolean } = {}) {
  const [editing, version] = [signal(isNew), signal(1)];
  let part: SavedWithRecord | null = null;
  return {
    id: signal(isNew ? null : 'q1'), schema: signal({ fields } as unknown as EntitySchema),
    savedValues: signal(record), recordValue: signal(record), loadedVersion: version, viewOnly: signal(false), saving: signal(false),
    reading: computed(() => !editing()), edit: vi.fn(() => editing.set(true)), refresh: vi.fn(),
    saveWith: (one: SavedWithRecord) => { part = one; return () => { part = null; }; },
    /** What is saved with the record. */
    part: (): SavedWithRecord => part!,
    /** Somebody pressed "Cancel", or the record was saved. */
    stop: () => editing.set(false), version,
  } satisfies RecordPage & Record<string, unknown>;
}
