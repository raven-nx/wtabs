import { describe, expect, it } from 'vitest';
import { buildFlatOrder, groupChildren, isNewTabUrl, isOpenableUrl, isRestorableUrl, unrestorableReason } from '../src/core/plan';
import { makeGroup, makeTab } from './helpers';

describe('plan: плоский порядок', () => {
  it('собирает закреплённые, верхнеуровневые записи и группы по sortKey', () => {
    const tabs = [
      makeTab({ id: 'p1', pinned: true, sortKey: 'a0' }),
      makeTab({ id: 'p2', pinned: true, sortKey: 'a1' }),
      makeTab({ id: 'top1', sortKey: 'a0' }),
      makeTab({ id: 'g1-a', groupId: 'g1', sortKey: 'a1' }),
      makeTab({ id: 'g1-b', groupId: 'g1', sortKey: 'a0' }),
      makeTab({ id: 'top2', sortKey: 'a2' }),
      makeTab({ id: 'g2-a', groupId: 'g2', sortKey: 'a0' }),
    ];
    const groups = [
      makeGroup({ id: 'g2', sortKey: 'a1' }),
      makeGroup({ id: 'g1', sortKey: 'a3' }),
    ];
    expect(buildFlatOrder(tabs, groups).map((t) => t.id)).toEqual([
      'p1',
      'p2',
      'top1',
      'g2-a',
      'top2',
      'g1-b',
      'g1-a',
    ]);
  });

  it('запись с несуществующей группой считается верхнеуровневой', () => {
    const tabs = [makeTab({ id: 't', groupId: 'missing', sortKey: 'a0' })];
    expect(buildFlatOrder(tabs, []).map((t) => t.id)).toEqual(['t']);
  });

  it('groupChildren возвращает только незакреплённых детей группы', () => {
    const tabs = [
      makeTab({ id: 'a', groupId: 'g1', sortKey: 'a2' }),
      makeTab({ id: 'b', groupId: 'g1', sortKey: 'a1' }),
      makeTab({ id: 'c', groupId: 'g2' }),
      makeTab({ id: 'd', groupId: 'g1', pinned: true }),
    ];
    expect(groupChildren(tabs, 'g1').map((t) => t.id)).toEqual(['b', 'a']);
  });
});

describe('plan: классификация URL', () => {
  it('распознаёт новые вкладки', () => {
    expect(isNewTabUrl('')).toBe(true);
    expect(isNewTabUrl('chrome://newtab/')).toBe(true);
    expect(isNewTabUrl('about:newtab')).toBe(true);
    expect(isNewTabUrl('https://example.com')).toBe(false);
  });

  it('восстановимые URL: http(s), file, ftp, about:blank, data, новая вкладка', () => {
    expect(isRestorableUrl('https://example.com')).toBe(true);
    expect(isRestorableUrl('about:blank')).toBe(true);
    expect(isRestorableUrl('chrome://newtab')).toBe(true);
    expect(isRestorableUrl('chrome://settings')).toBe(false);
    expect(isRestorableUrl('javascript:alert(1)')).toBe(false);
    expect(isRestorableUrl('edge://extensions')).toBe(false);
  });

  it('unrestorableReason объясняет причину', () => {
    expect(unrestorableReason('https://example.com')).toBeNull();
    expect(unrestorableReason('chrome://settings')).toContain('chrome:');
  });

  it('открываемые по Enter URL безопаснее восстановимых', () => {
    expect(isOpenableUrl('https://example.com')).toBe(true);
    expect(isOpenableUrl('file:///C:/a.txt')).toBe(true);
    expect(isOpenableUrl('data:text/html,hi')).toBe(false);
    expect(isOpenableUrl('javascript:alert(1)')).toBe(false);
    expect(isOpenableUrl('chrome://settings')).toBe(false);
    expect(isOpenableUrl('chrome://newtab')).toBe(true);
  });
});
