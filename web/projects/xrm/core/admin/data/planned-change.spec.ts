import { describe, expect, it } from 'vitest';
import { changeParts } from './planned-change';

describe('changeParts', () => {
  const parts = (op: string, target: Record<string, unknown>) => changeParts({ op, target }, entity => entity.toUpperCase());

  it('names what a change is about, and the record type it belongs to', () => {
    expect(parts('create_entity', { entity: 'visit' })).toEqual({ kind: 'entity', name: 'VISIT', of: '' });
    expect(parts('add_field', { entity: 'visit', field: 'seen_on' })).toEqual({ kind: 'attribute', name: 'Seen on', of: 'VISIT' });
    expect(parts('upsert_view', { entity: 'visit', view: 'All visits' })).toEqual({ kind: 'view', name: 'All visits', of: 'VISIT' });
    expect(parts('upsert_state_transition', { entity: 'visit', transition: 'open->done' })).toEqual({ kind: 'state_transition', name: 'Open → Done', of: 'VISIT' });
    expect(parts('grant_role_privilege', { role: 'Nurse', privilege: 'visit.read' })).toEqual({ kind: 'role', name: 'Nurse', of: '' });
    expect(parts('set_label', { locale: 'ar', object_kind: 'attribute', object_key: 'visit.seen_on' })).toEqual({ kind: 'label', name: 'Seen on', of: 'VISIT' });
    expect(parts('upsert_sidebar_item', { path: 'Care/Visits' })).toEqual({ kind: 'sidebar_item', name: 'Visits', of: '' });
    expect(parts('upsert_record', { entity: 'tone', key: { name: 'Casual' } })).toEqual({ kind: 'record', name: 'Casual', of: 'TONE' });
  });
});
