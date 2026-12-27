// Общая настройка тестов с IndexedDB: подмена глобального indexedDB и чистая БД на каждый тест.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach } from 'vitest';
import { DB_NAME, getDb, resetDbCache } from '../src/storage/db';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Не удалось удалить тестовую БД'));
    request.onblocked = () => resolve();
  });
}

beforeEach(async () => {
  resetDbCache();
  await deleteDatabase();
});

afterEach(async () => {
  const db = await getDb();
  db.close();
  resetDbCache();
  await deleteDatabase();
});
