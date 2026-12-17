import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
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
  groups: { key: string; value: TabGroup; indexes: { bySession: string } };
  tabs: { key: string; value: TabRecord; indexes: { bySession: string } };
  fields: { key: string; value: FieldDef };
  trash: { key: string; value: TrashBatch };
  tombstones: { key: string; value: Tombstone };
  meta: { key: string; value: MetaRecord };
}

export const DB_NAME = 'wtabs';
export const DB_VERSION = 1;
export const CURRENT_SCHEMA_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<WTabsDB>> | null = null;

export function getDb(): Promise<IDBPDatabase<WTabsDB>> {
  if (!dbPromise) {
    dbPromise = openDB<WTabsDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion) {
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
      },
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
  const current = await db.get('meta', 'schemaVersion');
  if (!current) {
    await db.put('meta', { key: 'schemaVersion', value: CURRENT_SCHEMA_VERSION });
  }
  const initialized = await db.get('meta', 'initializedAt');
  if (!initialized) {
    await db.put('meta', { key: 'initializedAt', value: Date.now() });
  }
}
