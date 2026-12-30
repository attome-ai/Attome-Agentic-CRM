import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordContextFromUrl, saidAbout } from './record-context';

const ID = '01900000-0000-7000-8000-0000000000a1';

describe('recordContextFromUrl', () => {
  it('reads the entity and record from an entity form URL', () => {
    expect(recordContextFromUrl(`/xrm/entity/contact/form?id=${ID}`)).toEqual({
      entity: 'contact',
      record_id: ID,
    });
    expect(recordContextFromUrl(`/xrm/entity/entity_info/form?id=${ID}&tab=2`)).toEqual({
      entity: 'entity_info',
      record_id: ID,
    });
    // A short pack route reads its segments as one underscored name.
    expect(recordContextFromUrl(`/xrm/cost/center/form?id=${ID}`)).toEqual({
      entity: 'cost_center',
      record_id: ID,
    });
  });

  it('is null anywhere that is not a saved record form', () => {
    for (const url of [
      '/xrm/entity/contact/list',
      '/xrm/entity/contact/form',
      `/xrm/entity/contact/form?id=not-a-uuid`,
      `/admin/form?id=${ID}`,
      `/xrm/entity/Contact/form?id=${ID}`,
      '/',
    ]) {
      expect(recordContextFromUrl(url), url).toBeNull();
    }
  });
});

describe('saidAbout', () => {
  it('parts what somebody wrote from the record it was about', () => {
    expect(saidAbout(`[record context: entity=contact record_id=${ID}]\n\nwho is this?`)).toEqual({
      text: 'who is this?', about: { entity: 'contact', record_id: ID },
    });
    for (const plain of ['who is this?', '[record context: something else]', `Look: [record context: entity=contact record_id=${ID}]`]) {
      expect(saidAbout(plain)).toEqual({ text: plain, about: null });
    }
  });

  it('knows the line the way the server writes it', () => {
    const server = readFileSync(resolve(process.cwd(), '../crates/engine/attome-ai/src/chat_view.rs'), 'utf-8');
    expect(server).toContain('RECORD_CONTEXT_PREFIX: &str = "[record context: entity=";');
    expect(server).toContain('"{RECORD_CONTEXT_PREFIX}{} record_id={}]\\n\\n{text}"');
  });
});
