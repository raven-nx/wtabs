import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { RuntimeState, SessionDetails, Snapshot, TrashBatch } from '../src/core/types';
import { WTabsService } from '../src/service/service';
import * as repo from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { FakeAdapter } from './fake-adapter';
import { makeGroup, makeLive, makeSession, makeTab } from './helpers';

async function runtimeSnapshot(): Promise<RuntimeState> {
  return structuredClone(await repo.getRuntime());
}

async function seed(): Promise<void> {
  await repo.putSession(makeSession({ id: 's1', name: 'Основная', sortKey: 'a0' }));
  await repo.putSession(makeSession({ id: 's2', name: 'Работа', sortKey: 'a1' }));
  await repo.setActiveSessionId('s1');
  // Записи s2 кладём вразнобой, чтобы проверить сортировку в getSessionDetails.
  await repo.putTabs([
    makeTab({ id: 'b2', sessionId: 's2', url: 'https://viewed.example/2', title: 'B2', sortKey: 'a1' }),
    makeTab({ id: 'b1', sessionId: 's2', url: 'https://viewed.example/1', title: 'B1', sortKey: 'a0' }),
    makeTab({
      id: 'b3',
      sessionId: 's2',
      groupId: 'g2',
      url: 'https://viewed.example/3',
      title: 'B3',
      sortKey: 'a2',
    }),
    makeTab({
      id: 'a1',
      sessionId: 's1',
      url: 'https://active.example/1',
      title: 'A1',
      sortKey: 'a0',
    }),
    makeTab({
      id: 'a2',
      sessionId: 's1',
      url: 'https://active.example/2',
      title: 'A2',
      sortKey: 'a1',
    }),
  ]);
  await repo.putGroup(
    makeGroup({ id: 'g2', sessionId: 's2', name: 'Группа 2', sortKey: 'a3', updatedAt: 1 }),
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

describe('сервис: просматриваемая и активная сессии (M5-01)', () => {
  let adapter: FakeAdapter;
  let service: WTabsService;

  beforeEach(async () => {
    resetBrowserStorage();
    adapter = new FakeAdapter();
    service = new WTabsService(adapter);
    await seed();
    await seedRuntime();
    adapter.liveTabs = [
      makeLive({ nativeId: 11, windowId: 1, index: 0, url: 'https://active.example/1' }),
      makeLive({ nativeId: 12, windowId: 1, index: 1, url: 'https://active.example/2' }),
    ];
  });

  it('getSessionDetails возвращает состав по sortKey, не меняет БД/runtime и не шлёт state-changed', async () => {
    const runtimeBefore = await runtimeSnapshot();
    const activeBefore = await repo.getActiveSessionId();

    const details = (await service.handle('getSessionDetails', {
      sessionId: 's2',
    })) as SessionDetails;

    expect(details.session.id).toBe('s2');
    expect(details.tabs.map((tab) => tab.id)).toEqual(['b1', 'b2', 'b3']);
    expect(details.groups.map((group) => group.id)).toEqual(['g2']);
    expect(details.view?.mode).toBe('compact');
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
    expect(await repo.getActiveSessionId()).toBe(activeBefore);
    expect(await repo.getAllTrash()).toEqual([]);

    await expect(service.handle('getSessionDetails', { sessionId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('правка записи, флагов, группы и вида в неактивной сессии не меняет runtime активной', async () => {
    const runtimeBefore = await runtimeSnapshot();

    await service.handle('updateTab', { id: 'b1', patch: { title: 'Новое имя' } });
    await service.handle('setFlag', { ids: ['b2'], flag: 'favorite', value: true });
    await service.handle('updateGroup', { groupId: 'g2', patch: { name: 'Переименована' } });
    await service.handle('updateView', {
      patch: { mode: 'expanded', pinnedCollapsed: true },
      sessionId: 's2',
    });

    expect((await repo.getTab('b1'))?.title).toBe('Новое имя');
    expect((await repo.getTab('b2'))?.favorite).toBe(true);
    const s2Groups = await repo.getGroupsBySession('s2');
    expect(s2Groups.find((group) => group.id === 'g2')?.name).toBe('Переименована');
    const s2 = await repo.getSession('s2');
    expect(s2?.view.mode).toBe('expanded');
    expect(s2?.view.pinnedCollapsed).toBe(true);
    expect((await repo.getSession('s1'))?.view.mode).toBe('compact');
    expect((await repo.getTab('a1'))?.title).toBe('A1');

    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
    expect(await repo.getActiveSessionId()).toBe('s1');
  });

  it('updateView/moveTabs/deleteTabs по явному несуществующему sessionId — NOT_FOUND', async () => {
    await expect(
      service.handle('updateView', { patch: { mode: 'expanded' }, sessionId: 'nope' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.handle('moveTabs', {
        request: { kind: 'relative', ids: ['b1'], direction: 'up' },
        sessionId: 'nope',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.handle('deleteTabs', { ids: ['b1'], sessionId: 'nope' })).rejects.toMatchObject(
      { code: 'NOT_FOUND' },
    );
  });

  it('moveTabs в неактивной сессии меняет порядок только её записей и не трогает привязки активной', async () => {
    const runtimeBefore = await runtimeSnapshot();

    await service.handle('moveTabs', {
      request: { kind: 'relative', ids: ['b2'], direction: 'up' },
      sessionId: 's2',
    });

    const details = (await service.handle('getSessionDetails', {
      sessionId: 's2',
    })) as SessionDetails;
    expect(details.tabs.map((tab) => tab.id)).toEqual(['b2', 'b1', 'b3']);
    expect(details.tabs.find((tab) => tab.id === 'b2')!.sortKey < details.tabs.find((tab) => tab.id === 'b1')!.sortKey).toBe(true);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.tabs.map((tab) => tab.id)).toEqual(['a1', 'a2']);
    expect(snap.activeSessionId).toBe('s1');
  });

  it('deleteTabs в неактивной сессии кладёт запись в корзину без изменения runtime активной', async () => {
    const runtimeBefore = await runtimeSnapshot();

    await service.handle('deleteTabs', { ids: ['b1'], sessionId: 's2' });

    expect(await repo.getTab('b1')).toBeUndefined();
    expect(await repo.getTab('a1')).toBeDefined();
    const batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches).toHaveLength(1);
    expect(batches[0]!.originSessionId).toBe('s2');
    expect(batches[0]!.tabs.map((tab) => tab.id)).toEqual(['b1']);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.tabs.map((tab) => tab.id)).toEqual(['a1', 'a2']);
    expect(snap.trashCount).toBe(1);
  });

  it('deleteTabs активной сессии по-прежнему переносит привязку в orphanBindings', async () => {
    await service.handle('deleteTabs', { ids: ['a1'] });

    const runtime = await repo.getRuntime();
    expect(runtime.bindings).toEqual({ a2: 12 });
    expect(runtime.orphanBindings).toEqual({ a1: 11 });
  });

  it('deleteGroup в неактивной сессии удаляет группу и записи без изменения runtime активной', async () => {
    const runtimeBefore = await runtimeSnapshot();

    await service.handle('deleteGroup', { groupId: 'g2' });

    expect(await repo.getGroupsBySession('s2')).toEqual([]);
    expect(await repo.getTab('b3')).toBeUndefined();
    expect(await repo.getTab('b1')).toBeDefined();
    const batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches).toHaveLength(1);
    expect(batches[0]!.originSessionId).toBe('s2');
    expect(batches[0]!.groups.map((group) => group.id)).toEqual(['g2']);
    expect(batches[0]!.tabs.map((tab) => tab.id)).toEqual(['b3']);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
  });

  it('activateRecord из неактивной сессии активирует live-вкладку с тем же URL', async () => {
    const activateSpy = vi.spyOn(adapter, 'activateTab');
    adapter.liveTabs.push(
      makeLive({ nativeId: 21, windowId: 1, index: 2, url: 'https://viewed.example/1' }),
    );
    const runtimeBefore = await runtimeSnapshot();

    const result = (await service.handle('activateRecord', { id: 'b1' })) as { nativeId: number };

    expect(result.nativeId).toBe(21);
    expect(activateSpy).toHaveBeenCalledWith(21);
    expect(adapter.liveTabs).toHaveLength(3);
    expect(await runtimeSnapshot()).toEqual(runtimeBefore);
  });

  it('activateRecord из неактивной сессии открывает URL в новой вкладке, если live-вкладки нет', async () => {
    const activateSpy = vi.spyOn(adapter, 'activateTab');

    const result = (await service.handle('activateRecord', { id: 'b2' })) as { nativeId: number };

    expect(activateSpy).not.toHaveBeenCalled();
    const created = adapter.liveTabs.find((tab) => tab.nativeId === result.nativeId);
    expect(created?.url).toBe('https://viewed.example/2');
    expect(created?.active).toBe(true);
  });

  it('activateRecord неоткрываемого URL из неактивной сессии — VALIDATION', async () => {
    await repo.putTab(
      makeTab({
        id: 'b4',
        sessionId: 's2',
        url: 'chrome://settings',
        title: 'Настройки',
        sortKey: 'a4',
      }),
    );

    await expect(service.handle('activateRecord', { id: 'b4' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('activateRecord активной сессии использует привязку записи', async () => {
    const activateSpy = vi.spyOn(adapter, 'activateTab');

    const result = (await service.handle('activateRecord', { id: 'a1' })) as { nativeId: number };

    expect(result.nativeId).toBe(11);
    expect(activateSpy).toHaveBeenCalledWith(11);
  });
});
