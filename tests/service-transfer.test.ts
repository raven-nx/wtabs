import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import { MAX_SORT_KEY_LENGTH } from '../src/core/order';
import { buildFlatOrder } from '../src/core/plan';
import type { RuntimeState, SessionDetails, Snapshot, TransferReport } from '../src/core/types';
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
  await repo.putSession(makeSession({ id: 's3', name: 'Учёба', sortKey: 'a2' }));
  await repo.setActiveSessionId('s1');
  await repo.putTabs([
    makeTab({
      id: 'a1',
      sessionId: 's1',
      sortKey: 'a0',
      pinned: true,
      title: 'A1',
      url: 'https://example.com/1',
      custom: { tags: ['orig'], note: 'n' },
    }),
    makeTab({ id: 'a2', sessionId: 's1', sortKey: 'a0', title: 'A2', url: 'https://example.com/2' }),
    makeTab({ id: 'a3', sessionId: 's1', sortKey: 'a1', title: 'A3', url: 'https://example.com/3' }),
    makeTab({ id: 'ac1', sessionId: 's1', groupId: 'g1', sortKey: 'a0', title: 'AC1' }),
    makeTab({ id: 'ac2', sessionId: 's1', groupId: 'g1', sortKey: 'a1', title: 'AC2', read: true }),
    makeTab({ id: 'p2', sessionId: 's2', sortKey: 'a0', pinned: true, title: 'P2' }),
    makeTab({ id: 'b1', sessionId: 's2', sortKey: 'a0', title: 'B1' }),
    makeTab({ id: 'b2', sessionId: 's2', sortKey: 'a1', title: 'B2' }),
    makeTab({ id: 'b3', sessionId: 's2', sortKey: 'a2', title: 'B3' }),
    makeTab({ id: 'bc1', sessionId: 's2', groupId: 'g2', sortKey: 'a0', title: 'BC1' }),
    makeTab({ id: 'bc2', sessionId: 's2', groupId: 'g2', sortKey: 'a1', title: 'BC2' }),
    makeTab({ id: 'd1', sessionId: 's3', sortKey: 'a0', title: 'D1' }),
  ]);
  await repo.putGroup(
    makeGroup({ id: 'g1', sessionId: 's1', name: 'Активная группа', color: 'blue', sortKey: 'a2' }),
  );
  await repo.putGroup(
    makeGroup({ id: 'g2', sessionId: 's2', name: 'Целевая группа', color: 'green', sortKey: 'a3' }),
  );
}

async function seedRuntime(): Promise<void> {
  await repo.saveRuntime({
    managedWindowId: 1,
    bindings: { a1: 11, a2: 12, ac1: 13, ac2: 14 },
    groupBindings: { g1: 501 },
    orphanBindings: {},
  });
}

function spyAdapter(adapter: FakeAdapter) {
  return [
    vi.spyOn(adapter, 'getLastFocusedWindowId'),
    vi.spyOn(adapter, 'windowExists'),
    vi.spyOn(adapter, 'listTabs'),
    vi.spyOn(adapter, 'listGroups'),
    vi.spyOn(adapter, 'createTab'),
    vi.spyOn(adapter, 'updateTab'),
    vi.spyOn(adapter, 'removeTabs'),
    vi.spyOn(adapter, 'moveTab'),
    vi.spyOn(adapter, 'activateTab'),
    vi.spyOn(adapter, 'ungroupTabs'),
    vi.spyOn(adapter, 'groupTabs'),
  ];
}

function expectNoBrowserCalls(spies: ReturnType<typeof vi.spyOn>[]): void {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
}

async function details(service: WTabsService, sessionId: string): Promise<SessionDetails> {
  return (await service.handle('getSessionDetails', { sessionId })) as SessionDetails;
}

function flatIds(detailsValue: SessionDetails): string[] {
  return buildFlatOrder(detailsValue.tabs, detailsValue.groups).map((tab) => tab.id);
}

function uniqueKeys(items: readonly { sortKey: string }[]): boolean {
  return new Set(items.map((item) => item.sortKey)).size === items.length;
}

describe('сервис: перенос и копирование между сессиями (M5-05)', () => {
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
      makeLive({ nativeId: 12, windowId: 1, index: 1, url: 'https://example.com/2' }),
      makeLive({ nativeId: 13, windowId: 1, index: 2, url: 'https://example.com/3' }),
      makeLive({ nativeId: 14, windowId: 1, index: 3, url: 'https://example.com/4' }),
    ];
  });

  it('перенос вкладки из активной сессии в другую: ID сохранён, привязка удалена, остальные привязки на месте', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const liveBefore = structuredClone(adapter.liveTabs);
    const beforeTs = Date.now();
    const spies = spyAdapter(adapter);

    const report = (await service.handle('transferRecords', {
      mode: 'move',
      ids: ['a2'],
      targetSessionId: 's2',
      target: { kind: 'top', position: 'end' },
    })) as TransferReport;

    expect(report).toEqual({ tabs: 1, groups: 0, skipped: 0, reason: null });
    expectNoBrowserCalls(spies);
    expect(adapter.liveTabs).toEqual(liveBefore);

    const moved = (await repo.getTab('a2'))!;
    expect(moved).toMatchObject({
      id: 'a2',
      sessionId: 's2',
      groupId: null,
      pinned: false,
      title: 'A2',
      url: 'https://example.com/2',
      createdAt: NOW,
    });
    expect(moved.updatedAt).toBeGreaterThanOrEqual(beforeTs);
    const target = await details(service, 's2');
    expect(flatIds(target)).toEqual(['p2', 'b1', 'b2', 'b3', 'bc1', 'bc2', 'a2']);
    expect(moved.sortKey > 'a3').toBe(true);
    expect(flatIds(await details(service, 's1'))).toEqual(['a1', 'a3', 'ac1', 'ac2']);

    // Runtime активной сессии: удалена только привязка перенесённой записи.
    const runtime = await runtimeSnapshot();
    expect(runtime.bindings).toEqual({ a1: 11, ac1: 13, ac2: 14 });
    expect(runtime.groupBindings).toEqual(runtimeBefore.groupBindings);
    expect(runtime.orphanBindings).toEqual(runtimeBefore.orphanBindings);

    // Активная сессия не сменилась, запись исчезла из её снимка.
    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.activeSessionId).toBe('s1');
    expect(snap.tabs.map((tab) => tab.id)).not.toContain('a2');
    expect(snap.tabs.map((tab) => tab.id).sort()).toEqual(['a1', 'a3', 'ac1', 'ac2']);

    // После перезагрузки (новый экземпляр сервиса) изменения сохранены.
    const reloaded = new WTabsService(adapter);
    expect(await repo.getTab('a2')).toMatchObject({ sessionId: 's2' });
    expect(flatIds(await details(reloaded, 's2'))).toEqual([
      'p2',
      'b1',
      'b2',
      'b3',
      'bc1',
      'bc2',
      'a2',
    ]);
  });

  it('перенос группы из активной сессии целиком: группа и вкладки в целевой сессии, привязки и groupBindings удалены', async () => {
    const liveBefore = structuredClone(adapter.liveTabs);
    const spies = spyAdapter(adapter);

    const report = (await service.handle('transferRecords', {
      mode: 'move',
      ids: ['g1'],
      targetSessionId: 's2',
      target: { kind: 'top', position: 'end' },
    })) as TransferReport;

    expect(report).toEqual({ tabs: 2, groups: 1, skipped: 0, reason: null });
    expectNoBrowserCalls(spies);
    expect(adapter.liveTabs).toEqual(liveBefore);

    const group = (await repo.getGroupsBySession('s2')).find((item) => item.id === 'g1')!;
    expect(group).toMatchObject({
      sessionId: 's2',
      name: 'Активная группа',
      color: 'blue',
      createdAt: NOW,
    });
    expect(group.updatedAt).toBeGreaterThan(NOW);
    const target = await details(service, 's2');
    expect(flatIds(target)).toEqual([
      'p2',
      'b1',
      'b2',
      'b3',
      'bc1',
      'bc2',
      'ac1',
      'ac2',
    ]);
    const ac1 = (await repo.getTab('ac1'))!;
    const ac2 = (await repo.getTab('ac2'))!;
    expect(ac1).toMatchObject({ sessionId: 's2', groupId: 'g1', createdAt: NOW, read: false });
    expect(ac2).toMatchObject({ sessionId: 's2', groupId: 'g1', read: true });
    expect(ac1.updatedAt).toBeGreaterThan(NOW);
    expect(ac2.updatedAt).toBeGreaterThan(NOW);
    expect(ac1.sortKey < ac2.sortKey).toBe(true);

    expect(await details(service, 's1')).toMatchObject({ groups: [] });
    expect(flatIds(await details(service, 's1'))).toEqual(['a1', 'a2', 'a3']);

    const runtime = await runtimeSnapshot();
    expect(runtime.bindings).toEqual({ a1: 11, a2: 12 });
    expect(runtime.groupBindings).toEqual({});

    // Состояние сохраняется после перезагрузки.
    const reloaded = new WTabsService(adapter);
    expect(flatIds(await details(reloaded, 's2'))).toEqual([
      'p2',
      'b1',
      'b2',
      'b3',
      'bc1',
      'bc2',
      'ac1',
      'ac2',
    ]);
  });

  it('pasteTabs (копирование) из активной сессии: новые ID, custom скопирован, runtime не меняется', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const liveBefore = structuredClone(adapter.liveTabs);
    const spies = spyAdapter(adapter);

    const report = (await service.handle('pasteTabs', {
      ids: ['a1', 'a2'],
      targetSessionId: 's2',
      target: { kind: 'top', position: 'end' },
    })) as TransferReport;

    expect(report).toEqual({ tabs: 2, groups: 0, skipped: 0, reason: null });
    expectNoBrowserCalls(spies);
    expect(adapter.liveTabs).toEqual(liveBefore);

    const s1 = await details(service, 's1');
    const s2 = await details(service, 's2');
    expect(flatIds(s1)).toEqual(['a1', 'a2', 'a3', 'ac1', 'ac2']);
    expect(s2.tabs).toHaveLength(8);
    const copyOfA1 = s2.tabs.find((tab) => tab.title === 'A1' && tab.id !== 'a1')!;
    const copyOfA2 = s2.tabs.find((tab) => tab.title === 'A2' && tab.id !== 'a2')!;
    expect(copyOfA1).toBeDefined();
    expect(copyOfA2).toBeDefined();
    expect(copyOfA1!.id).not.toBe('a1');
    expect(copyOfA2!.id).not.toBe('a2');
    expect(flatIds(s2)).toEqual([
      'p2',
      copyOfA1!.id,
      'b1',
      'b2',
      'b3',
      'bc1',
      'bc2',
      copyOfA2!.id,
    ]);
    const createdIds = [copyOfA1!.id, copyOfA2!.id];

    const pinnedCopy = (await repo.getTab(copyOfA1!.id))!;
    const topCopy = (await repo.getTab(copyOfA2!.id))!;
    expect(pinnedCopy).toMatchObject({
      sessionId: 's2',
      pinned: true,
      groupId: null,
      title: 'A1',
      url: 'https://example.com/1',
      custom: { tags: ['orig'], note: 'n' },
    });
    expect(topCopy).toMatchObject({
      sessionId: 's2',
      pinned: false,
      groupId: null,
      title: 'A2',
      url: 'https://example.com/2',
    });
    expect(pinnedCopy.createdAt).toBeGreaterThan(NOW);
    expect(topCopy.createdAt).toBeGreaterThan(NOW);
    expect(pinnedCopy.id).not.toBe('a1');
    expect(topCopy.id).not.toBe('a2');
    // Закреплённая копия — в закреплённой зоне после p2.
    expect(pinnedCopy.sortKey > 'a0').toBe(true);
    // Обычная копия — в конце верхнего уровня (после группы g2 с ключом a3).
    expect(topCopy.sortKey > 'a3').toBe(true);

    // Оригиналы не изменились, runtime активной сессии не изменился.
    expect((await repo.getTab('a1'))!.sessionId).toBe('s1');
    expect((await repo.getTab('a2'))!.sessionId).toBe('s1');
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
    const runtime = await repo.getRuntime();
    for (const id of createdIds) {
      expect(runtime.bindings[id]).toBeUndefined();
      expect(runtime.groupBindings[id]).toBeUndefined();
      expect(runtime.orphanBindings[id]).toBeUndefined();
    }

    // После перезагрузки копии на месте.
    const reloaded = new WTabsService(adapter);
    expect(flatIds(await details(reloaded, 's2'))).toEqual(flatIds(s2));
  });

  it('pasteTabs копирует группу целиком: новая группа с новыми ID вкладок, оригинал и runtime не изменяются', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const spies = spyAdapter(adapter);

    const report = (await service.handle('pasteTabs', {
      ids: ['g1'],
      targetSessionId: 's2',
      target: { kind: 'top', position: 'end' },
    })) as TransferReport;

    expect(report).toEqual({ tabs: 2, groups: 1, skipped: 0, reason: null });
    expectNoBrowserCalls(spies);

    const sourceGroups = await repo.getGroupsBySession('s1');
    expect(sourceGroups.map((group) => group.id)).toEqual(['g1']);
    const targetGroups = await repo.getGroupsBySession('s2');
    const copy = targetGroups.find((group) => group.id !== 'g2')!;
    expect(copy).toBeDefined();
    expect(copy.id).not.toBe('g1');
    expect(copy).toMatchObject({
      sessionId: 's2',
      name: 'Активная группа',
      color: 'blue',
    });
    const children = (await repo.getTabsBySession('s2')).filter((tab) => tab.groupId === copy.id);
    expect(children.map((tab) => tab.title)).toEqual(['AC1', 'AC2']);
    expect(children.some((tab) => tab.id === 'ac1' || tab.id === 'ac2')).toBe(false);
    expect(children[1]).toMatchObject({ read: true, pinned: false });
    expect(children[0]!.sortKey < children[1]!.sortKey).toBe(true);
    expect((await repo.getTab('ac1'))!.sessionId).toBe('s1');
    expect((await repo.getTab('ac2'))!.sessionId).toBe('s1');
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
  });

  it('перенос из неактивной сессии и копирование в активную группу: runtime не меняется, привязки не создаются', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const liveBefore = structuredClone(adapter.liveTabs);
    const spies = spyAdapter(adapter);

    // Перенос b1 из неактивной s2 в неактивную s3.
    const moveReport = (await service.handle('transferRecords', {
      mode: 'move',
      sessionId: 's2',
      ids: ['b1'],
      targetSessionId: 's3',
      target: { kind: 'top', position: 'end' },
    })) as TransferReport;
    expect(moveReport).toEqual({ tabs: 1, groups: 0, skipped: 0, reason: null });
    expect((await repo.getTab('b1'))).toMatchObject({ sessionId: 's3', groupId: null });
    expect(flatIds(await details(service, 's3'))).toEqual(['d1', 'b1']);
    expect(flatIds(await details(service, 's2'))).toEqual([
      'p2',
      'b2',
      'b3',
      'bc1',
      'bc2',
    ]);

    // Копирование bc1 из неактивной s2 в группу g1 активной сессии s1.
    const copyReport = (await service.handle('pasteTabs', {
      sessionId: 's2',
      ids: ['bc1'],
      targetSessionId: 's1',
      target: { kind: 'group', groupId: 'g1', position: 'end' },
    })) as TransferReport;
    expect(copyReport).toEqual({ tabs: 1, groups: 0, skipped: 0, reason: null });
    expectNoBrowserCalls(spies);
    expect(adapter.liveTabs).toEqual(liveBefore);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);

    const s1 = await details(service, 's1');
    expect(flatIds(s1)).toHaveLength(6);
    expect(flatIds(s1).slice(-1)[0]).not.toBe('bc1');
    const copy = s1.tabs.find((tab) => tab.groupId === 'g1' && tab.id !== 'ac1' && tab.id !== 'ac2')!;
    expect(copy).toMatchObject({
      sessionId: 's1',
      groupId: 'g1',
      title: 'BC1',
      pinned: false,
    });
    expect(copy.sortKey > 'a1').toBe(true);
    const runtime = await runtimeSnapshot();
    expect(runtime.bindings[copy.id]).toBeUndefined();
    expect(runtime.groupBindings[copy.id]).toBeUndefined();
  });

  it('закреплённая вкладка не переносится в группу: цель запрещена, остальные записи переносятся', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const beforeS2 = await details(service, 's2');
    const spies = spyAdapter(adapter);

    const forbidden = (await service.handle('transferRecords', {
      mode: 'move',
      ids: ['a1'],
      targetSessionId: 's2',
      target: { kind: 'group', groupId: 'g2', position: 'end' },
    })) as TransferReport;
    expect(forbidden).toMatchObject({ tabs: 0, groups: 0, skipped: 1 });
    expect(forbidden.reason).toBeTruthy();
    expectNoBrowserCalls(spies);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
    expect(flatIds(await details(service, 's2'))).toEqual(flatIds(beforeS2));
    expect((await repo.getTab('a1'))!.sessionId).toBe('s1');

    const mixed = (await service.handle('transferRecords', {
      mode: 'move',
      ids: ['a1', 'a3'],
      targetSessionId: 's2',
      target: { kind: 'group', groupId: 'g2', position: 'end' },
    })) as TransferReport;
    expect(mixed).toMatchObject({ tabs: 1, groups: 0, skipped: 1, reason: null });
    expect((await repo.getTab('a1'))!.sessionId).toBe('s1');
    const moved = (await repo.getTab('a3'))!;
    expect(moved).toMatchObject({ sessionId: 's2', groupId: 'g2', pinned: false });
    const s2 = await details(service, 's2');
    expect(flatIds(s2)).toEqual(['p2', 'b1', 'b2', 'b3', 'bc1', 'bc2', 'a3']);
    expect(moved.sortKey > 'a1').toBe(true);
    // Привязка закреплённой a1 осталась; у перенесённой a3 привязки не было.
    const runtime = await runtimeSnapshot();
    expect(runtime.bindings.a1).toBe(11);
    expect(runtime.bindings.a3).toBeUndefined();
  });

  it('перенос в позицию между элементами и в группу целевой сессии', async () => {
    // a2 перед b2 в верхнем уровне s2.
    await service.handle('transferRecords', {
      mode: 'move',
      ids: ['a2'],
      targetSessionId: 's2',
      target: { kind: 'before', anchorId: 'b2' },
    });
    let s2 = await details(service, 's2');
    expect(flatIds(s2)).toEqual(['p2', 'b1', 'a2', 'b2', 'b3', 'bc1', 'bc2']);
    expect(s2.tabs.find((tab) => tab.id === 'a2')!.groupId).toBeNull();

    // a3 в начало группы g2.
    await service.handle('transferRecords', {
      mode: 'move',
      ids: ['a3'],
      targetSessionId: 's2',
      target: { kind: 'group', groupId: 'g2', position: 'start' },
    });
    s2 = await details(service, 's2');
    expect(flatIds(s2)).toEqual(['p2', 'b1', 'a2', 'b2', 'b3', 'a3', 'bc1', 'bc2']);
    expect(s2.tabs.find((tab) => tab.id === 'a3')!.groupId).toBe('g2');
    const groupKeys = s2.tabs
      .filter((tab) => !tab.pinned && tab.groupId === 'g2')
      .map((tab) => tab.sortKey);
    expect(uniqueKeys(groupKeys.map((sortKey) => ({ sortKey })))).toBe(true);
  });

  it('перебалансировка ключей целевой сессии выполняется при переносе (без длинных и дублирующихся ключей)', async () => {
    await repo.putSession(makeSession({ id: 's4', name: 'Длинные ключи', sortKey: 'a3' }));
    const longA = `a0${'0'.repeat(40)}`;
    const longGroup = `a2${'9'.repeat(40)}`;
    await repo.putGroup(
      makeGroup({ id: 'h4', sessionId: 's4', name: 'H4', sortKey: longGroup, updatedAt: NOW }),
    );
    await repo.putTabs([
      makeTab({ id: 'e1', sessionId: 's4', sortKey: longA, updatedAt: NOW }),
      makeTab({ id: 'e2', sessionId: 's4', sortKey: 'a1', updatedAt: NOW }),
      makeTab({ id: 'eh1', sessionId: 's4', groupId: 'h4', sortKey: longA, updatedAt: NOW }),
    ]);
    const spies = spyAdapter(adapter);

    const report = (await service.handle('pasteTabs', {
      ids: ['a2'],
      targetSessionId: 's4',
      target: { kind: 'before', anchorId: 'e2' },
    })) as TransferReport;
    expect(report).toEqual({ tabs: 1, groups: 0, skipped: 0, reason: null });
    expectNoBrowserCalls(spies);

    const s4 = await details(service, 's4');
    const tabs = await repo.getTabsBySession('s4');
    const groups = await repo.getGroupsBySession('s4');
    expect(tabs.every((tab) => tab.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(groups.every((group) => group.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(uniqueKeys(tabs.filter((tab) => tab.pinned))).toBe(true);
    expect(
      uniqueKeys([
        ...tabs.filter((tab) => !tab.pinned && tab.groupId === null),
        ...groups,
      ]),
    ).toBe(true);
    expect(uniqueKeys(tabs.filter((tab) => !tab.pinned && tab.groupId === 'h4'))).toBe(true);
    // Порядок сохранился: e1, копия a2, e2, группа h4 с eh1.
    const copy = s4.tabs.find((tab) => tab.title === 'A2' && tab.id !== 'a2')!;
    expect(copy).toBeDefined();
    expect(flatIds(s4)).toEqual(['e1', copy.id, 'e2', 'eh1']);
    const copyStored = (await repo.getTab(copy.id))!;
    expect(copyStored.updatedAt).toBeGreaterThan(NOW);
    expect(copyStored.sortKey.length).toBeLessThanOrEqual(MAX_SORT_KEY_LENGTH);
  });

  it('валидация запросов transferRecords/pasteTabs', async () => {
    await expect(
      service.handle('transferRecords', {
        mode: 'move',
        ids: ['a2'],
        targetSessionId: 'nope',
        target: { kind: 'top', position: 'end' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      service.handle('transferRecords', {
        mode: 'move',
        sessionId: 'nope',
        ids: ['a2'],
        targetSessionId: 's2',
        target: { kind: 'top', position: 'end' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      service.handle('transferRecords', {
        mode: 'move',
        ids: ['a2'],
        targetSessionId: 's1',
        target: { kind: 'top', position: 'end' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await expect(
      service.handle('transferRecords', {
        mode: 'move',
        ids: [],
        targetSessionId: 's2',
        target: { kind: 'top', position: 'end' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await expect(
      service.handle('transferRecords', {
        mode: 'move',
        ids: ['a2'],
        targetSessionId: 's2',
        target: { kind: 'group', groupId: 'g2' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await expect(
      service.handle('transferRecords', {
        mode: 'unknown',
        ids: ['a2'],
        targetSessionId: 's2',
        target: { kind: 'top', position: 'end' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    // Несуществующая группа/якорь цели — отчёт без изменений и с причиной.
    const missingGroup = (await service.handle('transferRecords', {
      mode: 'move',
      ids: ['a2'],
      targetSessionId: 's2',
      target: { kind: 'group', groupId: 'nope', position: 'end' },
    })) as TransferReport;
    expect(missingGroup).toMatchObject({ tabs: 0, groups: 0, skipped: 1 });
    expect(missingGroup.reason).toBeTruthy();
    expect((await repo.getTab('a2'))!.sessionId).toBe('s1');

    const missingAnchor = (await service.handle('pasteTabs', {
      ids: ['a2'],
      targetSessionId: 's2',
      target: { kind: 'after', anchorId: 'nope' },
    })) as TransferReport;
    expect(missingAnchor).toMatchObject({ tabs: 0, groups: 0, skipped: 1 });
    expect(missingAnchor.reason).toBeTruthy();
  });
});
