import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
  type StoreNames,
} from 'idb';
import type {
  FieldDef,
  Session,
  TabGroup,
  TabRecord,
  Tombstone,
  TrashBatch,
} from '../core/types';

export interface MetaRecord {
  key: string;
  value: unknown;
}

export interface WTabsDB extends DBSchema {
  sessions: { key: string; value: Session };
  groups: {
    key: string;
    value: TabGroup;
    indexes: { bySession: string; bySessionSort: [string, string] };
  };
  tabs: {
    key: string;
    value: TabRecord;
    indexes: { bySession: string; bySessionSort: [string, string] };
  };
  fields: { key: string; value: FieldDef };
  trash: { key: string; value: TrashBatch };
  tombstones: { key: string; value: Tombstone };
  meta: { key: string; value: MetaRecord };
}

export const DB_NAME = 'wtabs';
export const DB_VERSION = 2;
export const CURRENT_SCHEMA_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<WTabsDB>> | null = null;

type UpgradeTransaction = IDBPTransaction<WTabsDB, StoreNames<WTabsDB>[], 'versionchange'>;

/** `data:`-favicon не храним в БД: проверка устойчива к регистру и пробелам/управляющим символам. */
function isDataFavicon(url: string | null): boolean {
  if (typeof url !== 'string') return false;
  return url.replace(/[\s\u0000-\u001f\u007f]+/g, '').toLowerCase().startsWith('data:');
}

/** Миграция 1 → 2: очистка `data:`-favicon в `tabs` и `trash` в той же транзакции upgrade. */
function migrateFaviconsV2(tx: UpgradeTransaction): void {
  const tabsMigration = (async () => {
    const store = tx.objectStore('tabs');
    let cursor = await store.openCursor();
    while (cursor) {
      const tab = cursor.value;
      if (isDataFavicon(tab.faviconUrl)) {
        tab.faviconUrl = null;
        await cursor.update(tab);
      }
      cursor = await cursor.continue();
    }
  })();

  const trashMigration = (async () => {
    const store = tx.objectStore('trash');
    let cursor = await store.openCursor();
    while (cursor) {
      const batch = cursor.value;
      let changed = false;
      for (const tab of batch.tabs) {
        if (isDataFavicon(tab.faviconUrl)) {
          tab.faviconUrl = null;
          changed = true;
        }
      }
      if (changed) await cursor.update(batch);
      cursor = await cursor.continue();
    }
  })();

  void Promise.all([tabsMigration, trashMigration]).catch((error: unknown) => {
    console.error('[WTabs] Ошибка миграции IndexedDB до версии 2:', error);
  });
}

function upgradeDatabase(
  db: IDBPDatabase<WTabsDB>,
  oldVersion: number,
  _newVersion: number | null,
  tx: UpgradeTransaction,
): void {
  if (oldVersion < 1) {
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
  if (oldVersion < 2) {
    tx.objectStore('groups').createIndex('bySessionSort', ['sessionId', 'sortKey']);
    tx.objectStore('tabs').createIndex('bySessionSort', ['sessionId', 'sortKey']);
    migrateFaviconsV2(tx);
  }
}

export function getDb(): Promise<IDBPDatabase<WTabsDB>> {
  if (!dbPromise) {
    dbPromise = openDB<WTabsDB>(DB_NAME, DB_VERSION, {
      upgrade: upgradeDatabase,
    }).catch((error: unknown) => {
      // Не кешируем отклонённый промис: следующий вызов должен повторить открытие.
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

/** Сброс кеша подключения — используется в тестах. */
export function resetDbCache(): void {
  dbPromise = null;
}

export async function ensureSchemaVersion(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('meta', 'readwrite');
  const currentRecord = await tx.store.get('schemaVersion');
  const current =
    typeof currentRecord?.value === 'number' && Number.isFinite(currentRecord.value)
      ? currentRecord.value
      : null;
  if (current !== null && current > CURRENT_SCHEMA_VERSION) {
    // Откат расширения: не перезаписываем более новую версию схемы.
    console.warn(
      `[WTabs] meta.schemaVersion (${current}) больше поддерживаемой (${CURRENT_SCHEMA_VERSION}): значение не перезаписывается.`,
    );
  } else if (current === null || current < CURRENT_SCHEMA_VERSION) {
    await tx.store.put({ key: 'schemaVersion', value: CURRENT_SCHEMA_VERSION });
  }
  const initialized = await tx.store.get('initializedAt');
  if (!initialized) {
    await tx.store.put({ key: 'initializedAt', value: Date.now() });
  }
  await tx.done;
}
