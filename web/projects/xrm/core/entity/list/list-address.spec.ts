import { DefaultUrlSerializer, convertToParamMap } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { NOTHING_ASKED, readAddress, readOrder, writeAddress } from './list-address';

const TAG = '0198c2a1-1f3e-7c8a-9b2d-4e5f60718293';

describe('a list in its page\'s address', () => {
  const serializer = new DefaultUrlSerializer();

  it('says only what somebody asked for, and leaves the rest of the address alone', () => {
    const tree = writeAddress(serializer.parse('/xrm/entity/deal/list?debug=1&page=4&view=old'), {
      ...NOTHING_ASKED, search: 'acme', sort: { field: 'close_date', descending: true },
    });
    expect(serializer.serialize(tree)).toBe('/xrm/entity/deal/list?debug=1&q=acme&sort=-close_date');
  });

  it('reads back what it wrote', () => {
    const asked = {
      view: 'v2', conditions: [{ field: 'stage', operator: 'eq', value: ['open'] }], tag: TAG, search: 'acme',
      sort: { field: 'name', descending: false }, page: 3, split: true,
    };
    const tree = writeAddress(serializer.parse('/xrm/entity/deal/list'), asked);
    expect(readAddress(serializer.parse(serializer.serialize(tree)).queryParamMap)).toEqual(asked);
  });

  it('tells "no conditions" from "those of the view"', () => {
    const none = writeAddress(serializer.parse('/list'), { ...NOTHING_ASKED, conditions: [] });
    expect(readAddress(none.queryParamMap).conditions).toEqual([]);
    expect(readAddress(convertToParamMap({})).conditions).toBeNull();
  });

  it('leaves out what makes no sense', () => {
    expect(readAddress(convertToParamMap({ page: '-2', tag: "'; drop", sort: 'a b', filters: 'x' }))).toEqual(NOTHING_ASKED);
    expect(readOrder(7)).toBeNull();
  });
});
