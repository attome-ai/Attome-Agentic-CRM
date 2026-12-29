import type { Signal } from '@angular/core';
import type { ComboOption } from '@attome/base/ui';
import type { Observable } from 'rxjs';

import type { RecordValues } from './record-page';

/** How a column of a line is called and read, where its field does not say it well. */
export interface LineColumn {
  /** Catalog key of its name. */
  readonly label?: string;
  /** Its number is an amount in the document's currency, though its field is a plain number. */
  readonly money?: boolean;
  /** It is what the line comes to. */
  readonly strong?: boolean;
  /** The value it shows, where that is not the field's own: what a line comes to before VAT. */
  value?(line: RecordValues): unknown;
  /** What stands in it, in words; nothing where the value itself says it. */
  text?(line: RecordValues): string;
  /** What can be chosen in it, instead of the field's own choices. */
  choices?(line: RecordValues): readonly { value: string; label: string }[];
  /** Finds what can be linked in it, where that is not every record of the type: the products of one price list. */
  find?(text: string): Observable<ComboOption[]>;
  /** Whether it says anything on this line, as it does without this: how long something is paid, unless that is once. */
  counts?(line: RecordValues): boolean;
}

/** One line under the table: a total of the document. */
export interface LineTotal {
  /** The document's field it is stored in. */
  readonly field: string;
  readonly amount: number;
  /** Catalog key of its name; without one it is called what its field is called. */
  readonly label?: string;
  /** The one percent behind it, when all lines have the same: "VAT 15%". */
  readonly percent?: number | null;
  /** It is only worth a line when it is not zero: what shipping costs. */
  readonly optional?: boolean;
}

/** A line of `WholeLines`; one that is not stored yet has no `id`. */
export interface LineRecord { readonly id: string | null; readonly values: RecordValues }

/** Lines that are read and stored all together, with what belongs to all of them: a deal's, with its price list. */
export interface WholeLines {
  /** Something that is stored with them is not as it is stored. */
  readonly changed: Signal<boolean>;
  /** Whether what is typed there can be stored; goes to the first box where it cannot. */
  fits(): boolean;
  read(document: string): Observable<readonly LineRecord[]>;
  /**
   * Stores them as they stand on the screen, for the document at `version`,
   * and answers them as they are stored. A refusal names a line by its place:
   * `lines[2].product_ref`.
   */
  save(document: string, lines: readonly LineRecord[], version: number | null): Observable<readonly LineRecord[]>;
  /** What is stored with them is as it was again. */
  undo(): void;
}

/** What the server knows about a line. */
export interface LineAnswer {
  readonly values: RecordValues;
  /** Fields it could not fill, each with the code the server refuses them with. */
  readonly missing?: Readonly<Record<string, string>>;
}

/**
 * What one type of document line knows that its fields do not say. The table
 * draws any lines; these are its prices and its sums. They repeat what the
 * server does, so that a person sees while typing what will be stored; the
 * server works everything out again.
 */
export interface LineRules {
  /** Catalog key: why the document's lines no longer change, once its quote is sent; null while they do. */
  readonly closed: Signal<string | null>;
  /** The field for a record, and the one for words, that share a column: "Type a product or a description". */
  readonly item?: { readonly record: string; readonly words: string };
  /** What stands quietly beside a linked record: its `sku`, by the field that links it. */
  readonly beside?: Readonly<Record<string, string>>;
  readonly columns?: Readonly<Record<string, LineColumn>>;
  /** Fields that are no column and are needed to work a line out. */
  readonly reads?: readonly string[];
  /** What a new line begins with, as soon as something is typed in it. */
  readonly begins?: RecordValues;
  /** The fields the server fills in itself: they are shown and never sent. */
  readonly workedOut: readonly string[];
  /** Those fields, worked out for `line`. */
  workOut(line: RecordValues): RecordValues;
  /** What the lines come to; each is given as `workOut` left it. */
  totals(lines: readonly RecordValues[]): readonly LineTotal[];
  /** Asks the server for what it knows about a line once it has a product: its price, its VAT. */
  readonly known?: {
    /** With another value here, everything the answer fills in is asked for again. */
    readonly field: string;
    /** The fields it fills in. What a person typed in them stays. */
    readonly fills: readonly string[];
    /** Fields that may bring another answer: the more, the cheaper. */
    readonly also: readonly string[];
    /** What else the answer depends on: whose prices, in which currency. */
    readonly about: Signal<unknown>;
    ask(line: RecordValues): Observable<LineAnswer>;
  };
  /** The lines are no records of their own. */
  readonly whole?: WholeLines;
}

/** Makes the rules for one table. It is called where `inject()` works; `document` follows what stands on the page. */
export type LineRulesFactory = (document: Signal<RecordValues>) => LineRules;
