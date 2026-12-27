import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { IDBPDatabase } from 'idb';
import type {
  FieldDef,
  Session,
  TabGroup,
  TabRecord,
  Tombstone,
  TrashBatch,
} from '../src/core/types';
import {
  CURRENT_SCHEMA_VERSION,
  DB_NAME,
  DB_VERSION,
  ensureSchemaVersion,
  getDb,
  resetDbCache,
  type MetaRecord,
  type WTabsDB,
} from '../src/storage/db';
import {
  getGroupsBySession,
  getTabsBySession,
  putGroup,
  putSession,
  putTabs,
} from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { NOW, makeGroup, makeSession, makeTab } from './helpers';

interface V1Seed {
  sessions?: Session[];
  groups?: TabGroup[];
  tabs?: TabRecord[];
  fields?: FieldDef[];
  trash?: TrashBatch[];
  tombstones?: Tombstone[];
  meta?: MetaRecord[];
}

function createV1Schema(db: IDBDatabase): void {
  db.createObjectStore('sessions', { keyPath: 'id' });
  const groups = db.createObjectStore('groups', { keyPath: 'id' });
  groups.createIndex('bySession', 'sessionId');
  const tabs = db.createObjectStore('tabs', { keyPath: 'id' });
  tabs.createIndex('bySession', 'sessionId');
  db.createObjectStore('fields', { keyPath: 'id' });
  db.createObjectStore('trash', { keyPath: 'id' });
  db.createObjectStore('tombstones', { keyPath: 'id' });
  db.createObjectStore('meta', { keyPath: 'key' });
}

/** Ручное создание БД v1 со старой схемой и наполнение данными (как в старом `db.ts`). */
function seedV1(seed: V1Seed): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => createV1Schema(request.result);
    request.onerror = () => reject(request.error ?? new Error('Не удалось открыть тестовую БД v1'));
    request.onsuccess = () => {
      const db = request.result;
      let finished = false;
      const finish = (error?: unknown): void => {
        if (finished) return;
        finished = true;
        db.close();
        if (error) reject(error);
        else resolve();
      };
      const tx = db.transaction(
        ['sessions', 'groups', 'tabs', 'fields', 'trash', 'tombstones', 'meta'],
        'readwrite',
      );
      for (const session of seed.sessions ?? []) tx.objectStore('sessions').put(session);
      for (const group of seed.groups ?? []) tx.objectStore('groups').put(group);
      for (const tab of seed.tabs ?? []) tx.objectStore('tabs').put(tab);
      for (const field of seed.fields ?? []) tx.objectStore('fields').put(field);
      for (const batch of seed.trash ?? []) tx.objectStore('trash').put(batch);
      for (const tombstone of seed.tombstones ?? []) tx.objectStore('tombstones').put(tombstone);
      for (const record of seed.meta ?? []) tx.objectStore('meta').put(record);
      tx.oncomplete = () => finish();
      tx.onerror = () => finish(tx.error ?? new Error('Ошибка записи в тестовую БД v1'));
      tx.onabort = () => finish(tx.error ?? new Error('Запись в тестовую БД v1 прервана'));
    };
  });
}

/** Создать пустую БД указанной версии (без хранилищ) — например, для проверки ошибки отката версии. */
function openEmptyVersion(version: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, version);
    request.onerror = () => reject(request.error ?? new Error('Не удалось открыть БД версии'));
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
}

/** Удалить тестовую БД вне `idb-setup.ts` (для проверки повторного открытия после сбоя). */
function deleteTestDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Не удалось удалить тестовую БД'));
    request.onblocked = () => resolve();
  });
}

function makeBatch(overrides: Partial<TrashBatch> = {}): TrashBatch {
  return {
    id: 'b1',
    createdAt: NOW,
    label: 'Пакет',
    originSessionId: 's1',
    originSessionName: 'Основная',
    groups: [],
    tabs: [],
    ...overrides,
  };
}

function checkV2Indexes(db: IDBPDatabase<WTabsDB>): void {
  const tx = db.transaction(['tabs', 'groups'], 'readonly');
  const tabsStore = tx.objectStore('tabs');
  const groupsStore = tx.objectStore('groups');
  for (const store of [tabsStore, groupsStore]) {
    expect(Array.from(store.indexNames)).toEqual(
      expect.arrayContaining(['bySession', 'bySessionSort']),
    );
    const index = store.index('bySessionSort');
    expect(index.keyPath).toEqual(['sessionId', 'sortKey']);
    expect(index.multiEntry).toBe(false);
  }
  expect(tabsStore.index('bySession').keyPath).toBe('sessionId');
  expect(groupsStore.index('bySession').keyPath).toBe('sessionId');
}

describe('IndexedDB v2: миграция v1 → v2', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('мигрирует существующую БД v1, создаёт индексы и очищает data:-favicon в tabs и trash', async () => {
    const session = makeSession({ id: 's1', name: 'Основная' });
    const group = makeGroup({ id: 'g1', sessionId: 's1', sortKey: 'a0' });
    const dataFaviconTab = makeTab({
      id: 't1',
      sessionId: 's1',
      groupId: 'g1',
      title: 'Тяжёлая иконка',
      url: 'https://example.com/1',
      faviconUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
      sortKey: 'a1',
    });
    const normalFaviconTab = makeTab({
      id: 't2',
      sessionId: 's1',
      title: 'Обычная иконка',
      url: 'https://example.com/2',
      faviconUrl: 'https://example.com/favicon.ico',
      sortKey: 'a2',
    });
    const trashDataTab = makeTab({
      id: 'tt1',
      sessionId: 's1',
      title: 'В корзине с data-иконкой',
      faviconUrl: '  DATA:image/png;base64,AAAA',
      sortKey: 'a0',
    });
    const trashNormalTab = makeTab({
      id: 'tt2',
      sessionId: 's1',
      title: 'В корзине с обычной иконкой',
      faviconUrl: 'https://example.com/favicon.ico',
      sortKey: 'a1',
    });
    const trashGroup = makeGroup({ id: 'tg1', sessionId: 's1', sortKey: 'a0' });
    const batch = makeBatch({
      id: 'b1',
      label: 'Удалённые вкладки',
      createdAt: NOW + 100,
      groups: [trashGroup],
      tabs: [trashDataTab, trashNormalTab],
    });
    const tombstone: Tombstone = {
      id: 'tab:t-old',
      entityType: 'tab',
      entityId: 't-old',
      deletedAt: NOW,
    };

    await seedV1({
      sessions: [session],
      groups: [group],
      tabs: [dataFaviconTab, normalFaviconTab],
      trash: [batch],
      tombstones: [tombstone],
      meta: [{ key: 'schemaVersion', value: 1 }],
    });
    resetDbCache();

    const db = await getDb();
    expect(DB_VERSION).toBe(2);
    expect(db.version).toBe(DB_VERSION);
    checkV2Indexes(db);

    const [tabs, groups, sessions, trash, tombstones] = await Promise.all([
      db.getAll('tabs'),
      db.getAll('groups'),
      db.getAll('sessions'),
      db.getAll('trash'),
      db.getAll('tombstones'),
    ]);

    const tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
    expect(tabsById.get('t1')!.faviconUrl).toBeNull();
    expect(tabsById.get('t2')!.faviconUrl).toBe('https://example.com/favicon.ico');
    // Остальные поля записей не потеряны.
    expect(tabsById.get('t1')!.title).toBe('Тяжёлая иконка');
    expect(tabsById.get('t1')!.url).toBe('https://example.com/1');
    expect(tabsById.get('t1')!.groupId).toBe('g1');
    expect(tabsById.get('t2')!.sortKey).toBe('a2');
    expect(groups).toEqual([group]);
    expect(sessions).toEqual([session]);
    expect(tombstones).toEqual([tombstone]);

    expect(trash).toHaveLength(1);
    const batchAfter = trash[0]!;
    expect(batchAfter.id).toBe('b1');
    expect(batchAfter.label).toBe('Удалённые вкладки');
    expect(batchAfter.createdAt).toBe(NOW + 100);
    expect(batchAfter.groups).toEqual([trashGroup]);
    expect(batchAfter.tabs.map((tab) => [tab.id, tab.faviconUrl])).toEqual([
      ['tt1', null],
      ['tt2', 'https://example.com/favicon.ico'],
    ]);

    await ensureSchemaVersion();
    expect((await db.get('meta', 'schemaVersion'))?.value).toBe(CURRENT_SCHEMA_VERSION);
    expect((await db.get('meta', 'schemaVersion'))?.value).toBe(2);
    const initializedAt = await db.get('meta', 'initializedAt');
    expect(typeof initializedAt?.value).toBe('number');
    expect(initializedAt?.value).toBeGreaterThan(0);
  });

  it('повторное открытие уже v2 не ломает данные и индексы', async () => {
    const db1 = await getDb();
    const session = makeSession({ id: 'keep-me', name: 'Сохранить' });
    await db1.put('sessions', session);
    db1.close();
    resetDbCache();

    const db2 = await getDb();
    expect(db2.version).toBe(2);
    checkV2Indexes(db2);
    expect(await db2.get('sessions', 'keep-me')).toEqual(session);
  });

  it('ошибка открытия не кешируется: после сбоя следующий getDb() открывает БД заново', async () => {
    // БД версии 3 новее кода: открытие версии 2 падает с VersionError.
    await openEmptyVersion(3);
    resetDbCache();
    await expect(getDb()).rejects.toThrow();

    await deleteTestDb();
    const db = await getDb();
    expect(db.version).toBe(DB_VERSION);
    checkV2Indexes(db);
  });
});

describe('репозиторий: выборка по сессии через bySessionSort', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('getTabsBySession возвращает вкладки сессии в порядке sortKey', async () => {
    await putSession(makeSession({ id: 's1' }));
    await putSession(makeSession({ id: 's2' }));
    await putTabs([
      makeTab({ id: 't-a', sessionId: 's1', sortKey: 'a2' }),
      makeTab({ id: 't-z', sessionId: 's1', sortKey: 'a0' }),
      makeTab({ id: 't-m', sessionId: 's1', sortKey: 'a1' }),
      makeTab({ id: 't-other', sessionId: 's2', sortKey: 'a0' }),
    ]);

    const tabs = await getTabsBySession('s1');
    expect(tabs.map((tab) => tab.id)).toEqual(['t-z', 't-m', 't-a']);
    expect(tabs.map((tab) => tab.sortKey)).toEqual(['a0', 'a1', 'a2']);
    await expect(getTabsBySession('empty-session')).resolves.toEqual([]);
  });

  it('getGroupsBySession возвращает группы сессии в порядке sortKey', async () => {
    await putSession(makeSession({ id: 's1' }));
    await putSession(makeSession({ id: 's2' }));
    await putGroup(makeGroup({ id: 'g-a', sessionId: 's1', sortKey: 'a2' }));
    await putGroup(makeGroup({ id: 'g-z', sessionId: 's1', sortKey: 'a0' }));
    await putGroup(makeGroup({ id: 'g-m', sessionId: 's1', sortKey: 'a1' }));
    await putGroup(makeGroup({ id: 'g-other', sessionId: 's2', sortKey: 'a0' }));

    const groups = await getGroupsBySession('s1');
    expect(groups.map((group) => group.id)).toEqual(['g-z', 'g-m', 'g-a']);
    expect(groups.map((group) => group.sortKey)).toEqual(['a0', 'a1', 'a2']);
    await expect(getGroupsBySession('empty-session')).resolves.toEqual([]);
  });
});

describe('ensureSchemaVersion', () => {
  it('обновляет meta.schemaVersion с 1 на 2 и сохраняет initializedAt', async () => {
    const db = await getDb();
    await db.put('meta', { key: 'schemaVersion', value: 1 });
    await db.put('meta', { key: 'initializedAt', value: 123456 });

    await ensureSchemaVersion();

    expect((await db.get('meta', 'schemaVersion'))?.value).toBe(CURRENT_SCHEMA_VERSION);
    expect((await db.get('meta', 'initializedAt'))?.value).toBe(123456);
  });

  it('не перезаписывает schemaVersion больше текущей и выводит предупреждение', async () => {
    const db = await getDb();
    await db.put('meta', { key: 'schemaVersion', value: 99 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await ensureSchemaVersion();

      expect((await db.get('meta', 'schemaVersion'))?.value).toBe(99);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('99');
      const initializedAt = await db.get('meta', 'initializedAt');
      expect(typeof initializedAt?.value).toBe('number');
    } finally {
      warn.mockRestore();
    }
  });
});
