import {
  ChangeDetectionStrategy, Component, Injectable, Injector, booleanAttribute, computed, inject, input, signal,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { LangService, SdkService, TranslatePipe, inRow, initialsOf } from '@attome/base';
import { plainName } from '@attome/xrm';
import { filter, firstValueFrom } from 'rxjs';

/** The record type of staff accounts. */
export const PERSON = 'user_account';

/** A record type's name in the reader's language, and the name it was given. */
export interface TypeName { name: string; given_name: string }

interface NamesAnswer {
  names: { entity: string; id: string; name?: string | null }[];
  types: Record<string, TypeName>;
}

/** Most names in one request (the server's limit). */
const BATCH = 500;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Names for the ids and codes a page holds: people, records and record types.
 * Everything wanted in the same moment goes out as one request, and a name is
 * asked for once. The server names only what the reader may see.
 */
@Injectable({ providedIn: 'root' })
export class RecordNames {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly injector = inject(Injector);
  private readonly records = signal<ReadonlyMap<string, string | null>>(new Map());
  private readonly types = signal<ReadonlyMap<string, TypeName | null>>(new Map());
  private readonly asked = new Set<string>();
  private refs: { entity: string; id: string }[] = [];
  private typeRefs: string[] = [];

  /**
   * What a record is called: undefined while the answer is on its way, an
   * empty text when it has no name, null when there is nothing to show (it is
   * gone, or this person may not see it).
   */
  record(entity: string | null | undefined, id: string | null | undefined): string | null | undefined {
    if (!entity || !id || !ID.test(id)) return null;
    const key = `${entity}:${id.toLowerCase()}`;
    if (this.want(key)) this.refs.push({ entity, id });
    return this.records().get(key);
  }

  /** What a record type is called: undefined while on its way, null when there is no such type. */
  type(entity: string): TypeName | null | undefined {
    const key = `${this.lang.current()}:${entity}`;
    if (this.want(key)) this.typeRefs.push(entity);
    return this.types().get(key);
  }

  /** Record types with how many of each, in one line of words: "Contact (3), Quote (1)". */
  async countedTypes(rows: readonly { entity: string; count: number }[]): Promise<string> {
    const known = computed(() => rows.every(row => this.type(row.entity) !== undefined));
    await firstValueFrom(toObservable(known, { injector: this.injector }).pipe(filter(Boolean)));
    return inRow(rows.map(row => `${this.type(row.entity)?.name ?? row.entity} (${row.count})`), this.lang);
  }

  /** True the first time `key` is wanted; the request leaves when the page is drawn. */
  private want(key: string): boolean {
    if (this.asked.has(key)) return false;
    this.asked.add(key);
    if (!this.refs.length && !this.typeRefs.length) queueMicrotask(() => this.ask());
    return true;
  }

  private ask(): void {
    const refs = this.refs.splice(0);
    const types = this.typeRefs.splice(0);
    const lang = this.lang.current();
    for (let at = 0; at < Math.max(refs.length, types.length); at += BATCH) {
      this.askFor(refs.slice(at, at + BATCH), types.slice(at, at + BATCH), lang);
    }
  }

  private askFor(refs: { entity: string; id: string }[], types: string[], lang: string): void {
    const settle = (answer: NamesAnswer | null) => {
      if (refs.length) {
        const found = new Map(answer?.names.map(n => [`${n.entity}:${n.id}`, n.name ?? '']));
        this.records.update(known => new Map([...known, ...refs.map(r => {
          const key = `${r.entity}:${r.id.toLowerCase()}`;
          return [key, found.get(key) ?? null] as const;
        })]));
      }
      if (types.length) {
        this.types.update(known => new Map([...known, ...types.map(t => {
          const type = answer?.types[t];
          return [`${lang}:${t}`, type ? { ...type, name: plainName(type.name) } : null] as const;
        })]));
      }
    };
    this.sdk.post<NamesAnswer>('/api/v1/names', { query: { locale: this.lang.intlLocale() }, body: { refs, types } }).subscribe({
      next: settle,
      error: () => {
        settle(null);
        // Whoever wants them next may ask again.
        for (const r of refs) this.asked.delete(`${r.entity}:${r.id.toLowerCase()}`);
        for (const t of types) this.asked.delete(`${lang}:${t}`);
      },
    });
  }
}

/**
 * A person or a record by its name, for places that hold only its id:
 * `<xrm-record-name entity="account" [id]="row.record_id" link />`.
 */
@Component({
  selector: 'xrm-record-name',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, TranslatePipe],
  template: `
    @if (avatar() && text()) { <span class="avatar" aria-hidden="true">{{ initials() }}</span> }
    @if (!id()) { <span class="muted">—</span> }
    @else if (text(); as shown) {
      @if (link()) { <a class="cell-link" [routerLink]="['/xrm/entity', entity(), 'form']" [queryParams]="{ id: id() }">{{ shown }}</a> }
      @else { {{ shown }} }
    } @else if (found() === undefined) { <span class="skeleton name-loading"></span> }
    @else { <span class="muted">{{ missing() | translate }}</span> }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: .5rem; min-inline-size: 0; }
    .name-loading { display: inline-block; inline-size: 6rem; }
  `,
})
export class RecordNameComponent {
  private readonly names = inject(RecordNames);

  readonly entity = input<string | null | undefined>(PERSON);
  readonly id = input.required<string | null | undefined>();
  /** The name when the page knows it already. */
  readonly name = input<string | null | undefined>('');
  /** Makes the name a link to the record. */
  readonly link = input(false, { transform: booleanAttribute });
  /** Puts the first letters in a circle before the name. */
  readonly avatar = input(false, { transform: booleanAttribute });

  protected readonly found = computed(() => this.name() || this.names.record(this.entity(), this.id()));
  protected readonly text = computed(() => this.found() ?? '');
  protected readonly initials = computed(() => initialsOf(this.text()));
  protected readonly missing = computed(() =>
    this.found() === '' ? 'names.unnamed' : this.entity() === PERSON ? 'names.person' : 'names.record');
}
