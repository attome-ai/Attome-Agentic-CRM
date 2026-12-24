import { Injectable, inject } from '@angular/core';
import { definitionAddress } from '@attome/xrm/core/admin/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

/** A view, a flow, a widget or another definition, as the catalogue and the lineage name it. */
export interface NamedDefinition {
  kind: string;
  id: string;
  label: string;
  /** The record type a view or a form is for, the dashboard a widget is on. */
  part_of: { kind: string; ref: string; name: string } | null;
}

/** What definitions are called in the reader's language, and where each opens. */
@Injectable({ providedIn: 'root' })
export class DefinitionNames {
  private readonly types = inject(EntityNames);

  name({ label, part_of }: Pick<NamedDefinition, 'label' | 'part_of'>): string { return this.types.shipped(label, part_of?.kind === 'entity' ? part_of.ref : null); }
  /** The record type or the dashboard it belongs to. */
  place({ part_of }: Pick<NamedDefinition, 'part_of'>): string { return this.types.shipped(part_of?.name); }
  /** A widget opens with its dashboard, a record type in the catalogue. */
  address({ kind, id, part_of }: Omit<NamedDefinition, 'label'>): string | null {
    if (kind === 'entity') return `/xrm/admin/data/catalog?entity=${id}`;
    return definitionAddress(kind, part_of?.kind === 'dashboard' ? part_of.ref : id);
  }
}
