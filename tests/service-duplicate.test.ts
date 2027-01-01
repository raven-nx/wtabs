import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { DuplicateGroupResult } from '../src/core/duplicate';
import { buildFlatOrder } from '../src/core/plan';
import type { RuntimeState, SessionDetails, Snapshot, TabRecord } from '../src/core/types';
import { WTabsService } from '../src/service/service';
import * as repo from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { FakeAdapter } from './fake-adapter';
import { makeGroup, makeLive, makeSession, makeTab, NOW } from './helpers';

async function runtimeSnapshot(): Promise<RuntimeState> {
  return structuredClone(await repo.getRuntime());
}

async function seed(): Promise<void> {
  await repo.putSession(makeSession({ id: 's1', name: 'Основная', sortKey: 'a0' }));
  await repo.putSession(makeSession({ id: 's2', name: 'Работа', sortKey: 'a1' }));
  await repo.setActiveSessionId('s1');
  await repo.putTabs([
    makeTab({ id: 'a1', sessionId: 's1', title: 'A1', sortKey: 'a0' }),
    makeTab({ id: 'a2', sessionId: 's1', title: 'A2', sortKey: 'a1' }),
    makeTab({ id: 'p1', sessionId: 's2', title: 'P1', sortKey: 'a0', pinned: true }),
    makeTab({
      id: 'b1',
      sessionId: 's2',
      title: 'B1',
      sortKey: 'a0',
      favorite: true,
      custom: { tags: ['x', 'y'], note: 'n' },
    }),
    makeTab({ id: 'b2', sessionId: 's2', title: 'B2', sortKey: 'a1' }),
    makeTab({ id: 'b3', sessionId: 's2', title: 'B3', sortKey: 'a0', groupId: 'g2' }),
    makeTab({ id: 'b4', sessionId: 's2', title: 'B4', sortKey: 'a1', groupId: 'g2', read: true }),
    makeTab({ id: 'b5', sessionId: 's2', title: 'B5', sortKey: 'a3' }),
  ]);
  await repo.putGroup(
    makeGroup({ id: 'g2', sessionId: 's2', name: 'Группа 2', color: 'green', collapsed: true, sortKey: 'a2' }),
  );
}

async function seedRuntime(): Promise<void> {
  await repo.saveRuntime({
    managedWindowId: 1,
    bindings: { a1: 11, a2: 12 },
    groupBindings: {},
    orphanBindings: {},
  });
}

function detailsOrder(details: SessionDetails): string[] {
  return buildFlatOrder(details.tabs, details.groups).map((tab) => tab.id);
}

describe('сервис: дублирование записей и групп (M5-04)', () => {
  let adapter: FakeAdapter;
  let service: WTabsService;

  beforeEach(async () => {
    resetBrowserStorage();
    adapter = new FakeAdapter();
    service = new WTabsService(adapter);
    await seed();
    await seedRuntime();
    adapter.liveTabs = [
      makeLive({ nativeId: 11, windowId: 1, index: 0, url: 'https://example.com/1' }),
      makeLive({ nativeId: 12, windowId: 1, index: 1, url: 'https://example.com/1' }),
    ];
  });

  it('duplicateTabs в неактивной сессии создаёт копии рядом с оригиналами, сохраняет их и не трогает runtime', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const beforeTs = Date.now();

    const created = (await service.handle('duplicateTabs', {
      ids: ['b3', 'b1', 'p1'],
      sessionId: 's2',
    })) as TabRecord[];

    // Порядок копий — как в плоском порядке выделенных записей: p1, b1, b3.
    expect(created).toHaveLength(3);
    expect(created.map((tab) => tab.id)).not.toContain('p1');
    expect(created.map((tab) => tab.id)).not.toContain('b1');
    expect(created.map((tab) => tab.id)).not.toContain('b3');
    expect(created.every((tab) => tab.sessionId === 's2')).toBe(true);
    expect(created[0]).toMatchObject({ title: 'P1', pinned: true, groupId: null });
    expect(created[1]).toMatchObject({ title: 'B1', pinned: false, groupId: null, favorite: true });
    expect(created[2]).toMatchObject({ title: 'B3', pinned: false, groupId: 'g2' });
    for (const copy of created) {
      expect(copy.createdAt).toBeGreaterThanOrEqual(beforeTs);
      expect(copy.updatedAt).toBeGreaterThanOrEqual(beforeTs);
    }

    // custom глубокой копией.
    const b1Copy = created[1]!;
    expect(b1Copy.custom).toEqual({ tags: ['x', 'y'], note: 'n' });
    (b1Copy.custom.tags as string[]).push('z');
    const storedB1 = await repo.getTab('b1');
    expect(storedB1!.custom).toEqual({ tags: ['x', 'y'], note: 'n' });
    expect(storedB1!.title).toBe('B1');
    expect(storedB1!.updatedAt).toBe(NOW);

    // Копии рядом с оригиналами в составе сессии; оригиналы и группы на месте.
    const details = (await service.handle('getSessionDetails', {
      sessionId: 's2',
    })) as SessionDetails;
    const ids = detailsOrder(details);
    const [pCopy, b1CopyId, b3Copy] = [created[0]!.id, created[1]!.id, created[2]!.id];
    expect(ids.indexOf(pCopy)).toBe(ids.indexOf('p1') + 1);
    expect(ids.indexOf(b1CopyId)).toBe(ids.indexOf('b1') + 1);
    expect(ids.indexOf(b3Copy)).toBe(ids.indexOf('b3') + 1);
    expect(ids).toEqual(['p1', pCopy, 'b1', b1CopyId, 'b2', 'b3', b3Copy, 'b4', 'b5']);

    // Runtime и активная сессия не изменились; у копий нет привязок.
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
    const runtime = await repo.getRuntime();
    for (const copy of created) {
      expect(runtime.bindings[copy.id]).toBeUndefined();
      expect(runtime.groupBindings[copy.id]).toBeUndefined();
      expect(runtime.orphanBindings[copy.id]).toBeUndefined();
    }
    expect((await repo.getTab('a1'))?.title).toBe('A1');
    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.activeSessionId).toBe('s1');
    expect(snap.tabs.map((tab) => tab.id)).toEqual(['a1', 'a2']);

    // После перезагрузки (новый экземпляр сервиса) дубликаты на месте.
    const reloaded = new WTabsService(adapter);
    const detailsAfter = (await reloaded.handle('getSessionDetails', {
      sessionId: 's2',
    })) as SessionDetails;
    expect(detailsOrder(detailsAfter)).toEqual(ids);
  });

  it('duplicateTabs активной сессии не создаёт новых runtime-привязок и виден в снимке', async () => {
    const runtimeBefore = await runtimeSnapshot();

    const created = (await service.handle('duplicateTabs', { ids: ['a1'] })) as TabRecord[];

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ sessionId: 's1', title: 'A1' });
    expect(created[0]!.id).not.toBe('a1');
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.tabs.map((tab) => tab.id)).toEqual(['a1', created[0]!.id, 'a2']);
    const runtime = await repo.getRuntime();
    expect(runtime.bindings[created[0]!.id]).toBeUndefined();
  });

  it('duplicateTabs: пустой набор — no-op, неизвестная сессия — NOT_FOUND', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const before = (await repo.getTabsBySession('s2')).length;

    expect(await service.handle('duplicateTabs', { ids: [], sessionId: 's2' })).toEqual([]);
    expect(await service.handle('duplicateTabs', { ids: ['missing'], sessionId: 's2' })).toEqual([]);
    expect((await repo.getTabsBySession('s2')).length).toBe(before);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);

    await expect(
      service.handle('duplicateTabs', { ids: ['b1'], sessionId: 'nope' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('duplicateGroup в неактивной сессии копирует группу с вкладками рядом и не трогает runtime', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const beforeTs = Date.now();

    const result = (await service.handle('duplicateGroup', { groupId: 'g2' })) as DuplicateGroupResult;

    expect(result.group.id).not.toBe('g2');
    expect(result.group).toMatchObject({
      sessionId: 's2',
      name: 'Группа 2',
      color: 'green',
      collapsed: true,
    });
    expect(result.group.createdAt).toBeGreaterThanOrEqual(beforeTs);
    expect(result.group.updatedAt).toBeGreaterThanOrEqual(beforeTs);
    expect(result.tabs.map((tab) => tab.title)).toEqual(['B3', 'B4']);
    expect(result.tabs.map((tab) => tab.groupId)).toEqual([
      result.group.id,
      result.group.id,
    ]);
    expect(result.tabs[0]!.sortKey < result.tabs[1]!.sortKey).toBe(true);
    expect(result.tabs.map((tab) => tab.id)).not.toContain('b3');
    expect(result.tabs.map((tab) => tab.id)).not.toContain('b4');
    expect(result.tabs[1]).toMatchObject({ read: true, pinned: false });

    const details = (await service.handle('getSessionDetails', {
      sessionId: 's2',
    })) as SessionDetails;
    const ids = detailsOrder(details);
    const [g1CopyTab, g2CopyTab] = result.tabs.map((tab) => tab.id);
    expect(details.groups.map((group) => group.id)).toEqual(['g2', result.group.id]);
    expect(ids).toEqual([
      'p1',
      'b1',
      'b2',
      'b3',
      'b4',
      g1CopyTab,
      g2CopyTab,
      'b5',
    ]);

    // Оригиналы не изменены.
    expect((await repo.getTab('b3'))?.groupId).toBe('g2');
    expect((await repo.getTab('b4'))?.groupId).toBe('g2');

    // Runtime активной сессии и активная сессия не изменились.
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
    const runtime = await repo.getRuntime();
    expect(runtime.groupBindings[result.group.id]).toBeUndefined();
    for (const tab of result.tabs) expect(runtime.bindings[tab.id]).toBeUndefined();
    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.groups).toEqual([]);
    expect(snap.tabs.map((tab) => tab.id)).toEqual(['a1', 'a2']);

    // После перезагрузки копия группы и вкладки сохраняются.
    const reloaded = new WTabsService(adapter);
    const detailsAfter = (await reloaded.handle('getSessionDetails', {
      sessionId: 's2',
    })) as SessionDetails;
    expect(detailsAfter.groups.map((group) => group.id)).toEqual(['g2', result.group.id]);
    expect(detailsOrder(detailsAfter)).toEqual(ids);
  });

  it('duplicateGroup активной сессии не создаёт привязок группы/вкладок к браузеру', async () => {
    await repo.putGroup(makeGroup({ id: 'g1', sessionId: 's1', name: 'Активная', sortKey: 'a2' }));
    await repo.putTab(makeTab({ id: 'a3', sessionId: 's1', title: 'A3', sortKey: 'a0', groupId: 'g1' }));
    const runtimeBefore = await runtimeSnapshot();

    const result = (await service.handle('duplicateGroup', { groupId: 'g1' })) as DuplicateGroupResult;

    expect(result.group.sessionId).toBe('s1');
    expect(result.tabs).toHaveLength(1);
    expect(result.tabs[0]!.groupId).toBe(result.group.id);
    expect(result.group.id).not.toBe('g1');
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
  });

  it('duplicateGroup: несуществующая группа — NOT_FOUND', async () => {
    await expect(service.handle('duplicateGroup', { groupId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
