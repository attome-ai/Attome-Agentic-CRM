import { describe, expect, it } from 'vitest';

import { type AppNode, type Found, type Navigation, checkApp, commandsOf, entriesOf, fits, fromDesign, seenBy, startsOf, toDesign } from './app-doc';

const PAGE = '11111111-1111-4111-8111-111111111111';
const MENU: Navigation = {
  groups: [
    { label: 'Desk', items: [{ label: 'Service desk', kind: 'page', target: PAGE, roles: ['manager'], badge: 'open' }, { label: 'Queues', kind: 'url', url: '/xrm/service/queues' }] },
    { label: 'Later', items: [{ label: 'Help', kind: 'url', url: 'https://help.example' }] },
  ],
  landing: [{ role: 'agent', item: 'Desk/Queues' }, { role: 'gone', item: 'Desk/Nothing' }],
  settings: { name: 'Service', icon: 'las la-life-ring', languages: ['en', 'ar'], simple: true },
};
const there = (): Found => 'there';

describe('an app\'s menu and its parts (A21-T3)', () => {
  it('comes back whole, with the settings this page does not show', () => {
    const design = toDesign(MENU, 'service');
    expect(design.root.props).toMatchObject({ name: 'Service', icon: 'las la-life-ring' });
    expect(fromDesign(design, MENU.settings)).toEqual({ ...MENU, landing: [{ role: 'agent', item: 'Desk/Queues' }] });
    expect(toDesign({ groups: [] }, 'service').root.props['name']).toBe('service');
  });

  // regression: an entry that got another name was no longer anybody's first page.
  it('keeps where a role starts when an entry or its group is renamed, and forgets it when the entry goes', () => {
    const design = toDesign(MENU, 'service');
    const [desk] = design.root.children!;
    desk.props['label'] = ' Front desk ';
    desk.children![1].props['label'] = 'Waiting';
    expect(fromDesign(design).landing).toEqual([{ role: 'agent', item: 'Front desk/Waiting' }]);
    desk.children!.pop();
    expect(fromDesign(design).landing).toBeUndefined();
    expect(startsOf(design)).toHaveLength(1);
  });

  it('knows what goes where', () => {
    expect(fits({ type: 'group' }, { type: 'app' })).toBe(true);
    expect(fits({ type: 'item' }, { type: 'group' })).toBe(true);
    expect(fits({ type: 'item' }, { type: 'app' })).toBe(false);
    expect(fits({ type: 'group' }, { type: 'group' })).toBe(false);
  });

  it('shows a role what is for everybody and for it, and an administrator everything', () => {
    const design = toDesign(MENU, 'service');
    const names = (role: string | null) => seenBy(design, role).map(({ group, items }) => [group.props['label'], items.map(item => item.props['label'])]);
    expect(names('agent')).toEqual([['Desk', ['Queues']], ['Later', ['Help']]]);
    expect(names('manager')[0]).toEqual(['Desk', ['Service desk', 'Queues']]);
    expect(names(null)[0]).toEqual(['Desk', ['Service desk', 'Queues']]);
    design.root.children![1].children![0].props['roles'] = ['manager'];
    expect(names('agent')).toEqual([['Desk', ['Queues']]]);
  });

  // negative: what the server would refuse is said before it is sent, and where it is.
  it('says what is left to fix, and where', () => {
    const says = (menu: Navigation, find: (item: AppNode) => Found = there, name = 'Service') =>
      checkApp(toDesign(menu, name), find).map(({ level, key, path }) => [level, key, path]);
    expect(says(MENU)).toEqual([]);
    expect(says({ groups: [] }, there, '')).toEqual([['error', 'noName', undefined], ['warning', 'empty', undefined]]);
    expect(says({ groups: [
      { label: '', items: [{ label: 'A', kind: 'url', url: 'ftp://x' }, { label: 'A', kind: 'url', url: '' }, { label: ' ', kind: 'page', target: 'x' }] },
      { label: 'Empty', items: [] },
    ] })).toEqual([
      ['error', 'noLabel', '/root/children/0'], ['warning', 'emptyGroup', '/root/children/1'],
      ['error', 'badAddress', '/root/children/0/children/0'],
      ['error', 'duplicate', '/root/children/0/children/1'], ['error', 'nothing', '/root/children/0/children/1'],
      ['error', 'noLabel', '/root/children/0/children/2'], ['error', 'nothing', '/root/children/0/children/2'],
    ]);
    expect(says(MENU, item => (item.props['kind'] === 'page' ? 'gone' : 'waiting')).map(([, key]) => key)).toEqual(['gone', 'waiting', 'waiting']);
    const many = { label: 'All', items: Array.from({ length: 501 }, (_, i) => ({ label: `${i}`, kind: 'url' as const, url: '/x' })) };
    expect(says({ groups: [many] })).toEqual([['error', 'tooMany', undefined]]);
  });

  it('is stored as whole groups, and drops the first pages when none is left', () => {
    const design = toDesign(MENU, 'service');
    expect(commandsOf(fromDesign(design, MENU.settings), MENU).map(({ op, path }) => [op, path])).toEqual([['set', '/groups'], ['set', '/landing'], ['set', '/settings']]);
    design.root.props['starts'] = [];
    expect(commandsOf(fromDesign(design), MENU)[1]).toEqual({ op: 'remove', path: '/landing' });
    expect(commandsOf(fromDesign(design), {})).toHaveLength(2);
    expect(entriesOf(design).map(({ path }) => path)).toEqual(['/root/children/0/children/0', '/root/children/0/children/1', '/root/children/1/children/0']);
  });
});
