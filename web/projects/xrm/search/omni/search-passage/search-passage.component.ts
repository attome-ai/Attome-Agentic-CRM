import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LocalDatePipe, TranslatePipe } from '@attome/base';
import { SearchPassage } from '../search.service';

/** A stretch of a passage, and whether it is what was searched for. */
export interface PassagePiece {
  text: string;
  found: boolean;
}

/**
 * A passage cut where its marks begin and end. The server counts them in
 * UTF-16 units, as a JavaScript string does. Pure.
 */
export function passagePieces({ text, marks }: SearchPassage): PassagePiece[] {
  const pieces: PassagePiece[] = [];
  let at = 0;
  const add = (end: number, found: boolean) => {
    if (end <= at) return;
    pieces.push({ text: text.slice(at, end), found });
    at = end;
  };
  for (const mark of marks ?? []) {
    add(mark.start, false);
    add(mark.start + mark.length, true);
  }
  add(text.length, false);
  return pieces;
}

/** By the channel of a communication. Any other is a message. */
const COMMUNICATIONS: Record<string, string> = {
  email: 'omniSearch.source.email',
  call: 'omniSearch.source.call',
  meeting: 'omniSearch.source.meeting',
};

/** By the type of an activity. */
const ACTIVITIES: Record<string, string> = {
  task: 'omniSearch.source.task',
  phone_call: 'omniSearch.source.call',
  meeting: 'omniSearch.source.meeting',
  visit: 'omniSearch.source.visit',
};

/**
 * The catalog key that says what a passage is from: a note, an email, a page of
 * a file. `null` for a field of the record itself. Pure.
 */
export function passageSource(passage: SearchPassage): string | null {
  const kind = passage.source_kind ?? '';
  switch (passage.source_entity) {
    case 'note':
      return 'omniSearch.source.note';
    case 'note_reply':
      return 'omniSearch.source.reply';
    case 'communication':
      return COMMUNICATIONS[kind] ?? 'omniSearch.source.message';
    case 'activity':
      return ACTIVITIES[kind] ?? 'omniSearch.source.activity';
    default:
      return passage.page ? 'omniSearch.source.page' : null;
  }
}

/**
 * The text a result was found by, the words that were typed marked in it: where
 * it is from (`Email · 12 Mar 2026`), then the text.
 *
 * Each result is written in its own language, whatever the interface is in, so
 * the direction is the text's own and the label is isolated from it.
 */
@Component({
  selector: 'xrm-search-passage',
  standalone: true,
  imports: [LocalDatePipe, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { dir: 'auto' },
  styleUrls: ['./search-passage.component.css'],
  templateUrl: './search-passage.component.html',
})
export class SearchPassageComponent {
  readonly passage = input.required<SearchPassage>();

  protected readonly day: Intl.DateTimeFormatOptions = { dateStyle: 'medium' };
  protected readonly pieces = computed(() => passagePieces(this.passage()));
  protected readonly source = computed(() => passageSource(this.passage()));
}
