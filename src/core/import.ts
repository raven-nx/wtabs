// Валидация и нормализация файла импорта WTabs. Чистое ядро: без браузерных API, DOM и IDB.
// Правила — docs/03-data-model.md §3.7, план оптимизации OPT-01.

import { createDefaultView, fallbackTitle, isFieldType, SYSTEM_FIELDS } from './fields';
import { assignSequentialKeys, compareBySortKey } from './order';
import {
  EXPORT_FORMAT,
  EXPORT_SCHEMA_VERSION,
  isGroupColor,
} from './types';
import type {
  ExportData,
  FieldDef,
  FieldValue,
  ImportReport,
  SelectOption,
  Session,
  TabGroup,
  TabRecord,
  Tombstone,
  TombstoneEntity,
  TrashBatch,
  ViewConfig,
} from './types';

export const MAX_IMPORT_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_ENTITIES = 200_000;

export type ImportErrorCode = 'IMPORT_INVALID' | 'IMPORT_VERSION';

export type NormalizedImport =
  | { ok: true; data: ExportData; report: ImportReport }
  | { ok: false; code: ImportErrorCode; message: string };

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Убирает пробелы и управляющие символы, приводит схему к нижнему регистру. */
function normalizeUrlForScheme(url: string): string {
  return url.replace(/[\s\u0000-\u001f\u007f]+/g, '').toLowerCase();
}

/** Запрещённые к хранению и открытию схемы (javascript:, data:). */
function isForbiddenUrl(url: string): boolean {
  const normalized = normalizeUrlForScheme(url);
  return normalized.startsWith('javascript:') || normalized.startsWith('data:');
}

function isDataUrl(url: string): boolean {
  return normalizeUrlForScheme(url).startsWith('data:');
}

/** Нормализация ViewConfig (общая для импорта и RPC updateView). */
export function normalizeView(raw: unknown, knownFieldIds?: ReadonlySet<string>): ViewConfig {
  const def = createDefaultView();
  const src = asObject(raw);
  const mode = src.mode === 'expanded' ? 'expanded' : 'compact';
  const urlDisplay =
    src.urlDisplay === 'hover' || src.urlDisplay === 'hidden' || src.urlDisplay === 'under-title'
      ? src.urlDisplay
      : def.urlDisplay;
  let visibleFields = Array.isArray(src.visibleFields)
    ? src.visibleFields.filter((x): x is string => typeof x === 'string')
    : def.visibleFields;
  if (knownFieldIds) {
    visibleFields = visibleFields.filter((id) => knownFieldIds.has(id));
  }
  const fieldWidths: Record<string, number> = {};
  if (src.fieldWidths && typeof src.fieldWidths === 'object') {
    for (const [key, val] of Object.entries(src.fieldWidths as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) fieldWidths[key] = val;
    }
  }
  let sort: ViewConfig['sort'] = null;
  if (src.sort && typeof src.sort === 'object') {
    const s = src.sort as Record<string, unknown>;
    if (isNonEmptyString(s.fieldId) && (s.direction === 'asc' || s.direction === 'desc')) {
      sort = { fieldId: s.fieldId, direction: s.direction };
    }
  }
  return {
    mode,
    urlDisplay,
    visibleFields,
    fieldWidths,
    sort,
    pinnedCollapsed: src.pinnedCollapsed === true,
  };
}

export function normalizeImportedSession(
  raw: unknown,
  knownFieldIds?: ReadonlySet<string>,
): Session | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id)) return null;
  const now = Date.now();
  return {
    id: o.id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Сессия',
    sortKey: isNonEmptyString(o.sortKey) ? o.sortKey : 'a0',
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
    lastCapturedAt:
      typeof o.lastCapturedAt === 'number' && Number.isFinite(o.lastCapturedAt)
        ? o.lastCapturedAt
        : null,
    lastAppliedAt:
      typeof o.lastAppliedAt === 'number' && Number.isFinite(o.lastAppliedAt)
        ? o.lastAppliedAt
        : null,
    view: normalizeView(o.view, knownFieldIds),
  };
}

export function normalizeImportedGroup(
  raw: unknown,
  sessionIds: ReadonlySet<string>,
): TabGroup | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.sessionId) || !sessionIds.has(o.sessionId)) {
    return null;
  }
  const now = Date.now();
  return {
    id: o.id,
    sessionId: o.sessionId,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Группа',
    color: isGroupColor(o.color) ? o.color : 'grey',
    collapsed: Boolean(o.collapsed),
    sortKey: isNonEmptyString(o.sortKey) ? o.sortKey : 'a0',
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
  };
}

function sanitizeFieldValue(value: unknown, field: FieldDef): FieldValue | undefined {
  switch (field.type) {
    case 'text':
      return typeof value === 'string' ? value : undefined;
    case 'url':
      return typeof value === 'string' && !isForbiddenUrl(value) ? value : undefined;
    case 'number':
    case 'date':
      if (value === null) return null;
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'checkbox':
      return typeof value === 'boolean' ? value : undefined;
    case 'select': {
      if (value === null) return null;
      if (typeof value === 'string' && field.options.some((o) => o.id === value)) return value;
      return undefined;
    }
    case 'multiSelect': {
      if (value === null) return null;
      if (!Array.isArray(value)) return undefined;
      const optionIds = new Set(field.options.map((o) => o.id));
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of value) {
        if (typeof item !== 'string' || !optionIds.has(item)) return undefined;
        if (!seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
      return out;
    }
  }
}

/**
 * Фильтрует `custom` записи: ключ должен существовать среди импортированных полей,
 * значение — соответствовать типу поля и допустимым опциям. Невалидное отбрасывается молча.
 */
export function sanitizeCustom(
  raw: unknown,
  fields: ReadonlyMap<string, FieldDef> = new Map(),
): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const field = fields.get(key);
    if (!field) continue;
    const clean = sanitizeFieldValue(value, field);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

export function normalizeImportedTab(
  raw: unknown,
  sessionIds: ReadonlySet<string>,
  groups: ReadonlyMap<string, TabGroup>,
  fields: ReadonlyMap<string, FieldDef> = new Map(),
): TabRecord | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.sessionId) || !sessionIds.has(o.sessionId)) {
    return null;
  }
  const url = typeof o.url === 'string' ? o.url : '';
  if (isForbiddenUrl(url)) return null;
  const now = Date.now();
  const title = typeof o.title === 'string' && o.title.trim() ? o.title : fallbackTitle(url);
  const originalTitle =
    typeof o.originalTitle === 'string' && o.originalTitle.trim() ? o.originalTitle : title;
  const pinned = Boolean(o.pinned);
  let groupId: string | null = null;
  if (!pinned && isNonEmptyString(o.groupId)) {
    const group = groups.get(o.groupId);
    if (group && group.sessionId === o.sessionId) groupId = group.id;
  }
  let faviconUrl: string | null = null;
  if (typeof o.faviconUrl === 'string' && o.faviconUrl && !isDataUrl(o.faviconUrl)) {
    faviconUrl = o.faviconUrl;
  }
  return {
    id: o.id,
    sessionId: o.sessionId,
    groupId,
    url,
    title,
    originalTitle,
    titleCustomized: Boolean(o.titleCustomized),
    faviconUrl,
    sortKey: isNonEmptyString(o.sortKey) ? o.sortKey : 'a0',
    pinned,
    favorite: Boolean(o.favorite),
    read: Boolean(o.read),
    custom: sanitizeCustom(o.custom, fields),
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
  };
}

export function normalizeImportedOptions(raw: unknown): SelectOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SelectOption[] = [];
  for (const item of raw) {
    const o = asObject(item);
    if (!isNonEmptyString(o.id) || !isNonEmptyString(o.name)) continue;
    const option: SelectOption = { id: o.id, name: o.name };
    if (typeof o.color === 'string' && o.color) option.color = o.color;
    out.push(option);
  }
  return out;
}

export function normalizeImportedField(raw: unknown): FieldDef | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.name) || !isFieldType(o.type)) return null;
  const now = Date.now();
  return {
    id: o.id,
    name: o.name.trim(),
    type: o.type,
    options: normalizeImportedOptions(o.options),
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
  };
}

const TOMBSTONE_TYPES: readonly TombstoneEntity[] = ['session', 'group', 'tab', 'field'];

export function normalizeImportedTombstone(raw: unknown): Tombstone | null {
  const o = asObject(raw);
  const entityType = o.entityType;
  if (
    typeof entityType !== 'string' ||
    !TOMBSTONE_TYPES.includes(entityType as TombstoneEntity) ||
    !isNonEmptyString(o.entityId) ||
    !isNonEmptyString(o.id)
  ) {
    return null;
  }
  if (o.id !== `${entityType}:${o.entityId}`) return null;
  return {
    id: o.id,
    entityType: entityType as TombstoneEntity,
    entityId: o.entityId,
    deletedAt: numberOr(o.deletedAt, Date.now()),
  };
}

/** Переиндексация ключей одного контейнера при дублях (сортировка sortKey, затем id). */
function dedupeContainerKeys(items: Array<{ id: string; sortKey: string }>): void {
  if (items.length < 2) return;
  const seen = new Set<string>();
  let hasDuplicate = false;
  for (const item of items) {
    if (seen.has(item.sortKey)) {
      hasDuplicate = true;
      break;
    }
    seen.add(item.sortKey);
  }
  if (!hasDuplicate) return;
  const sorted = [...items].sort(compareBySortKey);
  assignSequentialKeys(sorted);
}

/** Гарантирует уникальность sortKey в каждом контейнере (§3.4.4). */
function normalizeSortKeyContainers(
  groups: readonly TabGroup[],
  tabs: readonly TabRecord[],
): void {
  const groupsBySession = new Map<string, TabGroup[]>();
  for (const g of groups) {
    const list = groupsBySession.get(g.sessionId);
    if (list) list.push(g);
    else groupsBySession.set(g.sessionId, [g]);
  }
  const tabsBySession = new Map<string, TabRecord[]>();
  for (const t of tabs) {
    const list = tabsBySession.get(t.sessionId);
    if (list) list.push(t);
    else tabsBySession.set(t.sessionId, [t]);
  }
  const sessionIds = new Set<string>([...groupsBySession.keys(), ...tabsBySession.keys()]);
  for (const sessionId of sessionIds) {
    const sessionGroups = groupsBySession.get(sessionId) ?? [];
    const sessionTabs = tabsBySession.get(sessionId) ?? [];
    dedupeContainerKeys(sessionTabs.filter((t) => t.pinned));
    dedupeContainerKeys([
      ...sessionTabs.filter((t) => !t.pinned && t.groupId === null),
      ...sessionGroups,
    ]);
    for (const group of sessionGroups) {
      dedupeContainerKeys(sessionTabs.filter((t) => !t.pinned && t.groupId === group.id));
    }
  }
}

/** Нормализация пакета корзины; возвращает счётчик отброшенных сущностей (включая сам пакет). */
function normalizeTrashInternal(
  raw: unknown,
  fields: ReadonlyMap<string, FieldDef>,
): { batch: TrashBatch | null; skipped: number } {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.originSessionId)) {
    return { batch: null, skipped: 1 };
  }
  let skipped = 0;
  const sessionIds = new Set([o.originSessionId]);
  const groups: TabGroup[] = [];
  const groupMap = new Map<string, TabGroup>();
  if (Array.isArray(o.groups)) {
    for (const item of o.groups) {
      const g = normalizeImportedGroup(item, sessionIds);
      if (!g || groupMap.has(g.id)) {
        skipped += 1;
        continue;
      }
      groups.push(g);
      groupMap.set(g.id, g);
    }
  }
  const tabs: TabRecord[] = [];
  const tabIds = new Set<string>();
  if (Array.isArray(o.tabs)) {
    for (const item of o.tabs) {
      const t = normalizeImportedTab(item, sessionIds, groupMap, fields);
      if (!t || tabIds.has(t.id)) {
        skipped += 1;
        continue;
      }
      tabs.push(t);
      tabIds.add(t.id);
    }
  }
  normalizeSortKeyContainers(groups, tabs);
  return {
    batch: {
      id: o.id,
      createdAt: numberOr(o.createdAt, Date.now()),
      label: typeof o.label === 'string' && o.label.trim() ? o.label : 'Удалённые вкладки',
      originSessionId: o.originSessionId,
      originSessionName:
        typeof o.originSessionName === 'string' && o.originSessionName.trim()
          ? o.originSessionName
          : 'Сессия',
      groups,
      tabs,
    },
    skipped,
  };
}

export function normalizeImportedTrash(
  raw: unknown,
  fields: ReadonlyMap<string, FieldDef> = new Map(),
): TrashBatch | null {
  return normalizeTrashInternal(raw, fields).batch;
}

function countRawEntities(data: Record<string, unknown>): number {
  let total = 0;
  for (const key of ['sessions', 'groups', 'tabs', 'fields', 'trash', 'tombstones']) {
    const arr = data[key];
    if (Array.isArray(arr)) total += arr.length;
  }
  if (Array.isArray(data.trash)) {
    for (const rawBatch of data.trash) {
      const batch = asObject(rawBatch);
      if (Array.isArray(batch.groups)) total += batch.groups.length;
      if (Array.isArray(batch.tabs)) total += batch.tabs.length;
    }
  }
  return total;
}

/** Проверка конверта и нормализация всех сущностей файла экспорта. */
export function normalizeExportFile(raw: unknown): NormalizedImport {
  const file = asObject(raw);
  if (file.format !== EXPORT_FORMAT) {
    return { ok: false, code: 'IMPORT_INVALID', message: 'Файл не является резервной копией WTabs' };
  }
  if (file.schemaVersion !== EXPORT_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'IMPORT_VERSION',
      message: `Неподдерживаемая версия формата: ${String(file.schemaVersion)}. Ожидается ${EXPORT_SCHEMA_VERSION}.`,
    };
  }
  const data = asObject(file.data);
  if (
    !Array.isArray(data.sessions) ||
    !Array.isArray(data.tabs) ||
    !Array.isArray(data.groups)
  ) {
    return {
      ok: false,
      code: 'IMPORT_INVALID',
      message: 'Файл повреждён: отсутствуют обязательные разделы',
    };
  }
  if (countRawEntities(data) > MAX_IMPORT_ENTITIES) {
    return {
      ok: false,
      code: 'IMPORT_INVALID',
      message: `Файл слишком большой: больше ${MAX_IMPORT_ENTITIES} сущностей`,
    };
  }

  let skipped = 0;

  // Поля нормализуем первыми, чтобы фильтровать custom у записей и в корзине.
  const fields: FieldDef[] = [];
  const fieldIds = new Set<string>();
  if (Array.isArray(data.fields)) {
    for (const item of data.fields) {
      const f = normalizeImportedField(item);
      if (!f || fieldIds.has(f.id)) {
        skipped += 1;
        continue;
      }
      fields.push(f);
      fieldIds.add(f.id);
    }
  }
  const fieldMap = new Map(fields.map((f) => [f.id, f]));
  const knownViewFields = new Set<string>([
    ...SYSTEM_FIELDS.map((f) => f.id),
    ...fieldIds,
  ]);

  const sessions: Session[] = [];
  const sessionIds = new Set<string>();
  for (const item of data.sessions) {
    const s = normalizeImportedSession(item, knownViewFields);
    if (!s || sessionIds.has(s.id)) {
      skipped += 1;
      continue;
    }
    sessions.push(s);
    sessionIds.add(s.id);
  }

  const groups: TabGroup[] = [];
  const groupMap = new Map<string, TabGroup>();
  for (const item of data.groups) {
    const g = normalizeImportedGroup(item, sessionIds);
    if (!g || groupMap.has(g.id)) {
      skipped += 1;
      continue;
    }
    groups.push(g);
    groupMap.set(g.id, g);
  }

  const tabs: TabRecord[] = [];
  const tabIds = new Set<string>();
  for (const item of data.tabs) {
    const t = normalizeImportedTab(item, sessionIds, groupMap, fieldMap);
    if (!t || tabIds.has(t.id)) {
      skipped += 1;
      continue;
    }
    tabs.push(t);
    tabIds.add(t.id);
  }

  const trash: TrashBatch[] = [];
  const trashIds = new Set<string>();
  if (Array.isArray(data.trash)) {
    for (const item of data.trash) {
      const result = normalizeTrashInternal(item, fieldMap);
      skipped += result.skipped;
      if (!result.batch) continue;
      if (trashIds.has(result.batch.id)) {
        skipped += 1;
        continue;
      }
      trash.push(result.batch);
      trashIds.add(result.batch.id);
    }
  }

  const tombstones: Tombstone[] = [];
  const tombstoneIds = new Set<string>();
  if (Array.isArray(data.tombstones)) {
    for (const item of data.tombstones) {
      const t = normalizeImportedTombstone(item);
      if (!t || tombstoneIds.has(t.id)) {
        skipped += 1;
        continue;
      }
      tombstones.push(t);
      tombstoneIds.add(t.id);
    }
  }

  normalizeSortKeyContainers(groups, tabs);

  return {
    ok: true,
    data: { sessions, groups, tabs, fields, trash, tombstones },
    report: {
      sessions: sessions.length,
      groups: groups.length,
      tabs: tabs.length,
      fields: fields.length,
      trash: trash.length,
      skipped,
    },
  };
}
