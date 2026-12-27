import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { ApplyReport, Session, Snapshot, TrashBatch } from '../src/core/types';
import { WTabsService } from '../src/service/service';
import { getDb } from '../src/storage/db';
import * as repo from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { FakeAdapter } from './fake-adapter';
import { makeLive, makeSession, makeTab } from './helpers';

function makeBatch(id: string, createdAt: number, overrides: Partial<TrashBatch> = {}): TrashBatch {
  return {
    id,
    createdAt,
    label: `Пакет ${id}`,
    originSessionId: 's1',
    originSessionName: 'Основная',
    groups: [],
    tabs: [makeTab({ id: `tab-${id}`, url: `https://example.com/${id}` })],
    ...overrides,
  };
}

async function seedSessionAndTabs(): Promise<void> {
  await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
  await repo.putSession(makeSession({ id: 's2', sortKey: 'a1' }));
  await repo.setActiveSessionId('s1');
  await repo.putTabs([
    makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0' }),
    makeTab({ id: 't2', sessionId: 's1', sortKey: 'a1' }),
  ]);
}

describe('сервис: снимок и ленивая корзина', () => {
  let adapter: FakeAdapter;
  let service: WTabsService;

  beforeEach(() => {
    resetBrowserStorage();
    adapter = new FakeAdapter();
    service = new WTabsService(adapter);
  });

  it('getSnapshot отдаёт trashCount и счётчики сессий, но не список корзины', async () => {
    const recent = Date.now();
    await seedSessionAndTabs();
    await repo.putTrashBatch(makeBatch('b1', recent));
    await repo.putTrashBatch(makeBatch('b2', recent + 1000));

    const snap = (await service.handle('getSnapshot')) as Snapshot;

    expect(snap.trashCount).toBe(2);
    expect('trash' in snap).toBe(false);
    expect(snap.sessions.map((s) => [s.id, s.tabCount])).toEqual([
      ['s1', 2],
      ['s2', 0],
    ]);
    expect(snap.activeSessionId).toBe('s1');
  });

  it('getTrash возвращает пакеты по убыванию createdAt', async () => {
    const recent = Date.now();
    await seedSessionAndTabs();
    await repo.putTrashBatch(makeBatch('b1', recent));
    await repo.putTrashBatch(makeBatch('b3', recent + 2000));
    await repo.putTrashBatch(makeBatch('b2', recent + 1000));

    const batches = (await service.handle('getTrash')) as TrashBatch[];

    expect(batches.map((b) => b.id)).toEqual(['b3', 'b2', 'b1']);
    expect(batches.map((b) => b.createdAt)).toEqual([recent + 2000, recent + 1000, recent]);
  });

  it('удаление, восстановление и очистка обновляют trashCount и список', async () => {
    await seedSessionAndTabs();
    await service.handle('getSnapshot');

    await service.handle('deleteTabs', { ids: ['t1'] });
    let snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.trashCount).toBe(1);
    expect(snap.tabs.map((t) => t.id)).toEqual(['t2']);
    expect(snap.sessions.find((s) => s.id === 's1')?.tabCount).toBe(1);

    let batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches).toHaveLength(1);
    expect(batches[0]!.tabs.map((t) => t.id)).toEqual(['t1']);
    const batchId = batches[0]!.id;

    await service.handle('restoreTrash', { batchId });
    snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.trashCount).toBe(0);
    expect(snap.tabs.map((t) => t.id).sort()).toEqual(['t1', 't2']);
    expect(snap.sessions.find((s) => s.id === 's1')?.tabCount).toBe(2);
    batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches).toEqual([]);

    await service.handle('deleteTabs', { ids: ['t1'] });
    await service.handle('clearTrash');
    snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.trashCount).toBe(0);
    expect((await service.handle('getTrash')) as TrashBatch[]).toEqual([]);
    const db = await getDb();
    const tombstones = await db.getAll('tombstones');
    expect(tombstones.some((stone) => stone.id === 'tab:t1' && stone.entityType === 'tab')).toBe(true);
  });

  it('apply закрывает лишнюю live-вкладку в корзину и увеличивает trashCount', async () => {
    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    await repo.putTab(
      makeTab({ id: 't1', sessionId: 's1', url: 'https://example.com/keep', sortKey: 'a0' }),
    );
    adapter.liveTabs = [
      makeLive({ nativeId: 1, windowId: 1, index: 0, url: 'https://example.com/keep' }),
      makeLive({ nativeId: 2, windowId: 1, index: 1, url: 'https://example.com/extra' }),
    ];
    await service.handle('getSnapshot');

    const report = (await service.handle('apply', { addNewLive: false })) as ApplyReport;
    expect(report.closed).toBe(1);

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.trashCount).toBe(1);
    const batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches).toHaveLength(1);
    expect(batches[0]!.tabs.map((t) => t.url)).toEqual(['https://example.com/extra']);
  });

  it('автоочистка при первом handle удаляет старейший пакет и пишет tombstone', async () => {
    const recent = Date.now();
    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    for (let i = 0; i < 51; i += 1) {
      await repo.putTrashBatch(makeBatch(`b${String(i).padStart(2, '0')}`, recent + i * 1000));
    }

    const snap = (await service.handle('getSnapshot')) as Snapshot;

    expect(snap.trashCount).toBe(50);
    const batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches).toHaveLength(50);
    expect(batches[0]!.id).toBe('b50');
    expect(batches.some((b) => b.id === 'b00')).toBe(false);
    const db = await getDb();
    const tombstones = await db.getAll('tombstones');
    expect(tombstones.some((stone) => stone.id === 'tab:tab-b00')).toBe(true);
  });

  it('importData заменяет корзину и счётчик в снимке', async () => {
    await seedSessionAndTabs();
    const session: Session = makeSession({ id: 's-new', sortKey: 'a0' });
    const file = {
      format: 'wtabs-backup',
      schemaVersion: 2,
      exportedAt: Date.now(),
      appVersion: '0.2.3',
      meta: {
        includeTrash: true,
        counts: { sessions: 1, groups: 0, tabs: 0, fields: 0, trash: 1, tombstones: 0 },
      },
      data: {
        sessions: [session],
        groups: [],
        tabs: [],
        fields: [],
        trash: [makeBatch('imported', Date.now(), { originSessionId: 's-new' })],
        tombstones: [],
      },
    };

    await service.handle('importData', { file });

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.trashCount).toBe(1);
    const batches = (await service.handle('getTrash')) as TrashBatch[];
    expect(batches.map((b) => b.id)).toEqual(['imported']);
  });
});
