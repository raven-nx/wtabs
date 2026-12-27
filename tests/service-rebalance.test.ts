import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import { MAX_SORT_KEY_LENGTH } from '../src/core/order';
import { buildFlatOrder } from '../src/core/plan';
import type { CaptureReport, MoveReport } from '../src/core/types';
import { WTabsService } from '../src/service/service';
import * as repo from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { FakeAdapter } from './fake-adapter';
import { makeGroup, makeSession, makeTab, NOW } from './helpers';

function uniqueKeys(items: readonly { sortKey: string }[]): boolean {
  return new Set(items.map((item) => item.sortKey)).size === items.length;
}

describe('сервис: перебалансировка fractional-ключей', () => {
  let adapter: FakeAdapter;
  let service: WTabsService;

  beforeEach(() => {
    resetBrowserStorage();
    adapter = new FakeAdapter();
    service = new WTabsService(adapter);
  });

  it('moveTabs перебалансирует длинные и дублирующиеся ключи, сохраняя порядок и флаги', async () => {
    const longPinned = `a0${'0'.repeat(40)}`;
    const longTop = `a1${'9'.repeat(40)}`;
    const longGroupChild = `a0${'0'.repeat(40)}`;

    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    await repo.putGroup(makeGroup({ id: 'g1', sessionId: 's1', sortKey: 'a1', updatedAt: NOW }));
    await repo.putTabs([
      makeTab({ id: 'p1', sessionId: 's1', pinned: true, sortKey: longPinned, updatedAt: NOW }),
      makeTab({ id: 'p2', sessionId: 's1', pinned: true, sortKey: 'a1', updatedAt: NOW }),
      makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a1', updatedAt: NOW }),
      makeTab({ id: 't3', sessionId: 's1', sortKey: longTop, updatedAt: NOW }),
      makeTab({ id: 'c1', sessionId: 's1', groupId: 'g1', sortKey: longGroupChild, updatedAt: NOW }),
      makeTab({ id: 'c2', sessionId: 's1', groupId: 'g1', sortKey: longGroupChild, updatedAt: NOW }),
    ]);

    const report = (await service.handle('moveTabs', {
      request: { kind: 'relative', ids: ['t2'], direction: 'down' },
    })) as MoveReport;
    expect(report.moved).toBe(1);

    const tabs = await repo.getTabsBySession('s1');
    const groups = await repo.getGroupsBySession('s1');
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    const group = groups[0]!;

    expect(tabs.every((tab) => tab.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(group.sortKey.length).toBeLessThanOrEqual(MAX_SORT_KEY_LENGTH);
    const pinnedTabs = tabs.filter((tab) => tab.pinned);
    const topTabs = tabs.filter((tab) => !tab.pinned && tab.groupId === null);
    const groupTabs = tabs.filter((tab) => !tab.pinned && tab.groupId === 'g1');
    expect(uniqueKeys(pinnedTabs)).toBe(true);
    expect(uniqueKeys([...topTabs, group])).toBe(true);
    expect(uniqueKeys(groupTabs)).toBe(true);

    expect(buildFlatOrder(tabs, groups).map((tab) => tab.id)).toEqual([
      'p1',
      'p2',
      't1',
      'c1',
      'c2',
      't3',
      't2',
    ]);

    expect(byId.get('p1')).toMatchObject({ pinned: true, groupId: null });
    expect(byId.get('p2')).toMatchObject({ pinned: true, groupId: null });
    expect(byId.get('c1')).toMatchObject({ pinned: false, groupId: 'g1' });
    expect(byId.get('c2')).toMatchObject({ pinned: false, groupId: 'g1' });
    expect(byId.get('t1')).toMatchObject({ pinned: false, groupId: null });

    // Затронутые перебалансировкой сущности получили новый updatedAt.
    expect(byId.get('p1')!.updatedAt).toBeGreaterThan(NOW);
    expect(byId.get('t3')!.updatedAt).toBeGreaterThan(NOW);
    expect(byId.get('c1')!.updatedAt).toBeGreaterThan(NOW);
    expect(byId.get('c2')!.updatedAt).toBeGreaterThan(NOW);
    // Ключи этих сущностей не изменились — updatedAt и сам ключ не тронуты.
    expect(byId.get('p2')!.sortKey).toBe('a1');
    expect(byId.get('p2')!.updatedAt).toBe(NOW);
    expect(byId.get('t1')!.sortKey).toBe('a0');
    expect(byId.get('t1')!.updatedAt).toBe(NOW);
    expect(group.sortKey).toBe('a1');
    expect(group.updatedAt).toBe(NOW);
  });

  it('captureInternal (Pull) нормализует длинные ключи и сохраняет порядок и группы', async () => {
    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    await repo.putGroup(makeGroup({ id: 'g1', sessionId: 's1', sortKey: 'b1', updatedAt: NOW }));
    await repo.putTabs([
      makeTab({ id: 'p1', sessionId: 's1', pinned: true, sortKey: `a0${'0'.repeat(40)}`, updatedAt: NOW }),
      makeTab({ id: 'p2', sessionId: 's1', pinned: true, sortKey: 'b0', updatedAt: NOW }),
      makeTab({ id: 't1', sessionId: 's1', sortKey: `a1${'1'.repeat(40)}`, updatedAt: NOW }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'c1', updatedAt: NOW }),
      makeTab({ id: 'c1', sessionId: 's1', groupId: 'g1', sortKey: `a2${'2'.repeat(40)}`, updatedAt: NOW }),
      makeTab({ id: 'c2', sessionId: 's1', groupId: 'g1', sortKey: 'b2', updatedAt: NOW }),
    ]);
    adapter.liveTabs = [];

    const report = (await service.handle('capture')) as CaptureReport;
    expect(report).toMatchObject({ added: 0, updated: 0, liveCount: 0, missingCount: 6 });

    const tabs = await repo.getTabsBySession('s1');
    const groups = await repo.getGroupsBySession('s1');
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    const group = groups[0]!;

    expect(tabs.every((tab) => tab.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(group.sortKey.length).toBeLessThanOrEqual(MAX_SORT_KEY_LENGTH);
    const pinnedTabs = tabs.filter((tab) => tab.pinned);
    const topTabs = tabs.filter((tab) => !tab.pinned && tab.groupId === null);
    const groupTabs = tabs.filter((tab) => !tab.pinned && tab.groupId === 'g1');
    expect(uniqueKeys(pinnedTabs)).toBe(true);
    expect(uniqueKeys([...topTabs, group])).toBe(true);
    expect(uniqueKeys(groupTabs)).toBe(true);

    expect(buildFlatOrder(tabs, groups).map((tab) => tab.id)).toEqual([
      'p1',
      'p2',
      't1',
      'c1',
      'c2',
      't2',
    ]);
    expect(byId.get('p1')).toMatchObject({ pinned: true, groupId: null });
    expect(byId.get('p2')).toMatchObject({ pinned: true, groupId: null });
    expect(byId.get('c1')).toMatchObject({ pinned: false, groupId: 'g1' });
    expect(byId.get('c2')).toMatchObject({ pinned: false, groupId: 'g1' });
  });

  it('при коротких уникальных ключах перебалансировка ничего не пишет (no-op)', async () => {
    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    await repo.putGroup(makeGroup({ id: 'g1', sessionId: 's1', sortKey: 'a2', updatedAt: NOW }));
    await repo.putTabs([
      makeTab({ id: 'p1', sessionId: 's1', pinned: true, sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 'p2', sessionId: 's1', pinned: true, sortKey: 'a1', updatedAt: NOW }),
      makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a1', updatedAt: NOW }),
      makeTab({ id: 'c1', sessionId: 's1', groupId: 'g1', sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 'c2', sessionId: 's1', groupId: 'g1', sortKey: 'a1', updatedAt: NOW }),
    ]);

    // Перемещение в начало, где запись уже стоит, — no-op для moveTabs.
    const report = (await service.handle('moveTabs', {
      request: { kind: 'relative', ids: ['t1'], direction: 'up' },
    })) as MoveReport;
    expect(report.moved).toBe(0);

    const tabs = await repo.getTabsBySession('s1');
    const groups = await repo.getGroupsBySession('s1');
    const keys = new Map(tabs.map((tab) => [tab.id, tab.sortKey]));
    expect(keys).toEqual(
      new Map([
        ['p1', 'a0'],
        ['p2', 'a1'],
        ['t1', 'a0'],
        ['t2', 'a1'],
        ['c1', 'a0'],
        ['c2', 'a1'],
      ]),
    );
    expect(tabs.every((tab) => tab.updatedAt === NOW)).toBe(true);
    expect(groups[0]!.sortKey).toBe('a2');
    expect(groups[0]!.updatedAt).toBe(NOW);
  });

  it('moveTabs с короткими ключами не трогает записи вне перемещения', async () => {
    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    await repo.putGroup(makeGroup({ id: 'g1', sessionId: 's1', sortKey: 'a2', updatedAt: NOW }));
    await repo.putTabs([
      makeTab({ id: 'p1', sessionId: 's1', pinned: true, sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a1', updatedAt: NOW }),
      makeTab({ id: 'c1', sessionId: 's1', groupId: 'g1', sortKey: 'a0', updatedAt: NOW }),
      makeTab({ id: 'c2', sessionId: 's1', groupId: 'g1', sortKey: 'a1', updatedAt: NOW }),
    ]);

    const report = (await service.handle('moveTabs', {
      request: { kind: 'relative', ids: ['t2'], direction: 'down' },
    })) as MoveReport;
    expect(report.moved).toBe(1);

    const tabs = await repo.getTabsBySession('s1');
    const groups = await repo.getGroupsBySession('s1');
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    expect(buildFlatOrder(tabs, groups).map((tab) => tab.id)).toEqual([
      'p1',
      't1',
      'c1',
      'c2',
      't2',
    ]);
    expect(tabs.every((tab) => tab.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(byId.get('t2')!.updatedAt).toBeGreaterThan(NOW);
    for (const id of ['p1', 't1', 'c1', 'c2']) {
      expect(byId.get(id)!.sortKey).not.toBe('');
      expect(byId.get(id)!.updatedAt).toBe(NOW);
    }
    expect(groups[0]!.updatedAt).toBe(NOW);
  });
});
