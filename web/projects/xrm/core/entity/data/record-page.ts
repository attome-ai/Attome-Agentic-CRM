import { InjectionToken, Signal } from '@angular/core';
import type { EntitySchema } from '@attome/xrm';
import type { Observable } from 'rxjs';

/** What a record holds, by field. */
export type RecordValues = Readonly<Record<string, unknown>>;

/**
 * Something on a record's page that is no field of it and is saved with it:
 * the lines of a quote. The page's Save stores the record first and then
 * this; Cancel puts both back.
 */
export interface SavedWithRecord {
  /** It is not as it is stored. */
  readonly changed: Signal<boolean>;
  /** Whether it can be saved. What is wrong is said at its own place, and nothing is sent. */
  fits(): boolean;
  /** Stores it for the record, which is saved by now. A refusal is said at its own place as well. */
  save(recordId: string): Observable<unknown>;
  /** Back to what is stored. */
  undo(): void;
}

/** The record page that something stands on. */
export interface RecordPage {
  /** None while a new record is filled in. */
  readonly id: Signal<string | null>;
  readonly schema: Signal<EntitySchema | null>;
  /** The record as it was loaded or last saved. */
  readonly savedValues: Signal<RecordValues>;
  /** The record with what is typed so far. */
  readonly recordValue: Signal<RecordValues>;
  /** Grows with every change that is stored. */
  readonly loadedVersion: Signal<number | null>;
  /** It is read, and nobody pressed "Edit" yet. */
  readonly reading: Signal<boolean>;
  /** This person cannot change it. */
  readonly viewOnly: Signal<boolean>;
  /** It is on its way to the server, with everything that is saved with it. */
  readonly saving: Signal<boolean>;
  edit(): void;
  /** Reads the record again, unless somebody is changing it. */
  refresh(): void;
  /** Saves `part` with the record from now on, until the answer is called. */
  saveWith(part: SavedWithRecord): () => void;
}

/** The page around whatever injects it. It is a function because the page has its form a moment after its parts exist. */
export const RECORD_PAGE = new InjectionToken<() => RecordPage>('RECORD_PAGE');
