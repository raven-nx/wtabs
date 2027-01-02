import { browser } from 'wxt/browser';
import { isUiKit } from '../core/types';
import type {
  FieldDef,
  LocalSettings,
  RuntimeState,
  Session,
  TabGroup,
  TabRecord,
  Tombstone,
  TrashBatch,
} from '../core/types';
import { AUTO_SAVE_MISSING_POLICIES, DEFAULT_SETTINGS, SESSION_SWITCH_MODES } from '../shared/defaults';
import { getDb } from './db';

// --- Доменные репозитории (IndexedDB) ---

export async function getAllSessions(): Promise<Session[]> {
  return (await getDb()).getAll('sessions');
}

export async function getSession(id: string): Promise<Session | undefined> {
  return (await getDb()).get('sessions', id);
}

export async function putSession(session: Session): Promise<void> {
  await (await getDb()).put('sessions', session);
}

/** Диапазон составного индекса `bySessionSort` для сессии (все непустые `sortKey`). */
function sessionSortRange(sessionId: string): IDBKeyRange {
  return IDBKeyRange.bound([sessionId, ''], [sessionId, '\uffff']);
}

export async function getGroupsBySession(sessionId: string): Promise<TabGroup[]> {
  const db = await getDb();
  return db.getAllFromIndex('groups', 'bySessionSort', sessionSortRange(sessionId));
}

export async function getAllGroups(): Promise<TabGroup[]> {
  return (await getDb()).getAll('groups');
}

export async function putGroup(group: TabGroup): Promise<void> {
  await (await getDb()).put('groups', group);
}

export async function getTabsBySession(sessionId: string): Promise<TabRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('tabs', 'bySessionSort', sessionSortRange(sessionId));
}

/**
 * Число записей по сессиям за один readonly-проход по индексу `bySession`
 * (курсор по ключам, без чтения значений). Сессии без записей отсутствуют в результате.
 */
export async function getTabCountsBySession(): Promise<Record<string, number>> {
  const db = await getDb();
  const tx = db.transaction('tabs', 'readonly');
  const index = tx.store.index('bySession');
  const counts: Record<string, number> = {};
  let cursor = await index.openKeyCursor();
  while (cursor) {
    const sessionId = String(cursor.key);
    counts[sessionId] = (counts[sessionId] ?? 0) + 1;
    cursor = await cursor.continue();
  }
  await tx.done;
  return counts;
}

export async function getAllTabs(): Promise<TabRecord[]> {
  return (await getDb()).getAll('tabs');
}

export async function getTab(id: string): Promise<TabRecord | undefined> {
  return (await getDb()).get('tabs', id);
}

export async function putTab(tab: TabRecord): Promise<void> {
  await (await getDb()).put('tabs', tab);
}

export async function putTabs(tabs: readonly TabRecord[]): Promise<void> {
  if (tabs.length === 0) return;
  const db = await getDb();
  const tx = db.transaction('tabs', 'readwrite');
  for (const tab of tabs) void tx.store.put(tab);
  await tx.done;
}

export async function getAllFields(): Promise<FieldDef[]> {
  return (await getDb()).getAll('fields');
}

export async function putField(field: FieldDef): Promise<void> {
  await (await getDb()).put('fields', field);
}

export async function getAllTrash(): Promise<TrashBatch[]> {
  return (await getDb()).getAll('trash');
}

export async function putTrashBatch(batch: TrashBatch): Promise<void> {
  await (await getDb()).put('trash', batch);
}

export async function deleteTrashBatch(id: string): Promise<void> {
  await (await getDb()).delete('trash', id);
}

export async function getAllTombstones(): Promise<Tombstone[]> {
  return (await getDb()).getAll('tombstones');
}

// --- Локальные настройки (chrome.storage.local) ---

const SETTINGS_KEY = 'settings';
const ACTIVE_SESSION_KEY = 'activeSessionId';
const RUNTIME_KEY = 'runtime';

function sanitizeSettings(raw: unknown): LocalSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof LocalSettings, unknown>>;
  return {
    theme: src.theme === 'light' || src.theme === 'dark' || src.theme === 'system' ? src.theme : DEFAULT_SETTINGS.theme,
    uiKit: isUiKit(src.uiKit) ? src.uiKit : DEFAULT_SETTINGS.uiKit,
    sessionSwitchMode:
      typeof src.sessionSwitchMode === 'string' &&
      (SESSION_SWITCH_MODES as readonly string[]).includes(src.sessionSwitchMode)
        ? (src.sessionSwitchMode as LocalSettings['sessionSwitchMode'])
        : DEFAULT_SETTINGS.sessionSwitchMode,
    sessionDisplay: src.sessionDisplay === 'tabs' ? 'tabs' : 'list',
    paneLayout: src.paneLayout === 2 ? 2 : 1,
    confirmApply: typeof src.confirmApply === 'boolean' ? src.confirmApply : DEFAULT_SETTINGS.confirmApply,
    includeTrashInExport:
      typeof src.includeTrashInExport === 'boolean'
        ? src.includeTrashInExport
        : DEFAULT_SETTINGS.includeTrashInExport,
    compressExport:
      typeof src.compressExport === 'boolean' ? src.compressExport : DEFAULT_SETTINGS.compressExport,
    prettyExport:
      typeof src.prettyExport === 'boolean' ? src.prettyExport : DEFAULT_SETTINGS.prettyExport,
    autoSave: typeof src.autoSave === 'boolean' ? src.autoSave : DEFAULT_SETTINGS.autoSave,
    autoSaveMissingPolicy:
      typeof src.autoSaveMissingPolicy === 'string' &&
      (AUTO_SAVE_MISSING_POLICIES as readonly string[]).includes(src.autoSaveMissingPolicy)
        ? (src.autoSaveMissingPolicy as LocalSettings['autoSaveMissingPolicy'])
        : DEFAULT_SETTINGS.autoSaveMissingPolicy,
  };
}

export async function getSettings(): Promise<LocalSettings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  return sanitizeSettings(stored[SETTINGS_KEY]);
}

export async function saveSettings(patch: Partial<LocalSettings>): Promise<LocalSettings> {
  const next = sanitizeSettings({ ...(await getSettings()), ...patch });
  await browser.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getActiveSessionId(): Promise<string | null> {
  const stored = await browser.storage.local.get(ACTIVE_SESSION_KEY);
  const value = stored[ACTIVE_SESSION_KEY];
  return typeof value === 'string' && value ? value : null;
}

export async function setActiveSessionId(id: string | null): Promise<void> {
  if (id === null) await browser.storage.local.remove(ACTIVE_SESSION_KEY);
  else await browser.storage.local.set({ [ACTIVE_SESSION_KEY]: id });
}

// --- Runtime (chrome.storage.session) ---

export function emptyRuntime(): RuntimeState {
  return { managedWindowId: null, bindings: {}, groupBindings: {}, orphanBindings: {}, pendingAutoSavePrompt: null };
}

function sanitizeRuntime(raw: unknown): RuntimeState {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<RuntimeState>;
  const numericRecord = (value: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
      }
    }
    return out;
  };
  const pending = src.pendingAutoSavePrompt;
  const sanitizedPending =
    pending && typeof pending === 'object' && typeof (pending as { sessionId?: unknown }).sessionId === 'string'
      ? {
          sessionId: (pending as { sessionId: string }).sessionId,
          missing: Array.isArray((pending as { missing?: unknown }).missing)
            ? (pending as { missing: Array<{ recordId: string; title: string; url: string }> }).missing.filter(
                (m) => m && typeof m.recordId === 'string' && typeof m.title === 'string' && typeof m.url === 'string',
              )
            : [],
          createdAt: typeof (pending as { createdAt?: unknown }).createdAt === 'number' ? (pending as { createdAt: number }).createdAt : Date.now(),
        }
      : null;
  return {
    managedWindowId: typeof src.managedWindowId === 'number' ? src.managedWindowId : null,
    bindings: numericRecord(src.bindings),
    groupBindings: numericRecord(src.groupBindings),
    orphanBindings: numericRecord(src.orphanBindings),
    pendingAutoSavePrompt: sanitizedPending,
  };
}

export async function getRuntime(): Promise<RuntimeState> {
  const stored = await browser.storage.session.get(RUNTIME_KEY);
  return sanitizeRuntime(stored[RUNTIME_KEY]);
}

export async function saveRuntime(runtime: RuntimeState): Promise<void> {
  await browser.storage.session.set({ [RUNTIME_KEY]: runtime });
}
