import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import type { ApiError } from '@attome/base';
import type { ConditionTree, EntityRecord, EntitySchema } from '@attome/xrm';
import { evaluateBusinessRuleCondition, fieldKindResolver } from '@attome/xrm/core/entity/rules';

import { PageDataService } from './page-data.service';
import { Device, PageNode, VisibilityContext, isVisible } from './page-model';

/**
 * T2-T2: what the parts of one page share: its record (on a record page),
 * the caller's roles, the screen size, the language, and what is known of the
 * record types they show. One per page, provided by whoever draws it.
 */
@Injectable()
export class PageContext {
  private readonly injector = inject(Injector);

  readonly entity = signal<string | null>(null);
  readonly recordId = signal<string | null>(null);
  /** The page's record; `null` until it is read. */
  readonly entry = signal<EntityRecord | null>(null);
  readonly roles = signal<readonly string[]>([]);
  readonly device = signal<Device>('desktop');
  readonly arabic = signal(false);
  /** F8-T10: the site the page is served on (a portal's keyword), for blocks that call its API. */
  readonly site = signal<string | null>(null);
  /**
   * The page is being designed: every part shows, whoever it is for, says why
   * it would stay out, and does nothing when it is pressed.
   */
  readonly designing = signal(false);
  /** The page is only looked at: it reads and shows as always, but leads nowhere and starts nothing. */
  readonly still = signal(false);
  /** Grows when what the page shows has to be read again. */
  readonly turn = signal(0);

  /** The values of the page's record. */
  readonly record = computed<Readonly<Record<string, unknown>> | null>(() => this.entry()?.data ?? null);

  /** The record types the parts show; `null` for one that is not installed or not this person's to read. */
  readonly types = signal<ReadonlyMap<string, EntitySchema | null>>(new Map());
  readonly schema = computed(() => this.types().get(this.entity() ?? '') ?? null);
  private readonly asked = new Set<string>();

  /** Parts whose records the server keeps from this person, by their id. */
  private readonly refused = signal<ReadonlySet<string>>(new Set());

  private readonly kinds = computed(() => fieldKindResolver(this.schema()?.fields ?? []));

  /** The visibility check's inputs, as they stand now. */
  readonly visibility = computed<VisibilityContext>(() => {
    const record = this.record();
    const kinds = this.kinds();
    return {
      roles: this.roles(),
      device: this.device(),
      holds: (when: ConditionTree) => (record ? evaluateBusinessRuleCondition(when, record, kinds) : null),
    };
  });

  /** Asks what a record type is, once. */
  learn(entity: string | null | undefined): void {
    if (!entity || this.asked.has(entity)) return;
    this.asked.add(entity);
    const know = (schema: EntitySchema | null) => this.types.update(known => new Map(known).set(entity, schema));
    this.injector.get(PageDataService).schema(entity).subscribe({
      next: know,
      error: ({ status }: ApiError) => {
        if (status === 403 || status === 404) know(null);
        else this.asked.delete(entity);
      },
    });
  }

  /** The names of the types and their fields again, in another language. */
  learnAgain(): void {
    const known = [...this.asked];
    this.asked.clear();
    for (const entity of known) this.learn(entity);
  }

  /** Whether a part is there for this person, on this screen and this record. A section is, when a part in it is. */
  shows(node: PageNode): boolean {
    if (this.designing()) return true;
    if (this.isMissing(node) || this.refused().has(node.id)) return false;
    try {
      if (!isVisible(node, this.visibility())) return false;
    } catch {
      return false;
    }
    return (node.type !== 'container' && node.type !== 'tabs') || (node.children ?? []).some(child => this.shows(child));
  }

  /** Whether the record type a part shows is not installed, or not this person's to read. */
  isMissing(node: PageNode): boolean {
    return !!node.binding?.entity && this.types().get(node.binding.entity) === null;
  }

  /** Leaves a part out: the server does not give its records to this person. */
  refuse(id: string): void {
    this.refused.update(known => new Set(known).add(id));
  }

  /** Reads everything the page shows once more. */
  again(): void {
    this.refused.set(new Set());
    this.turn.update(turn => turn + 1);
  }
}
