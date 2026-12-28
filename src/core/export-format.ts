// Формат файла резервной копии WTabs и цепочка миграций. Чистое ядро:
// без браузерных API, DOM и IDB. См. docs/03-data-model.md §3.7.

import type { ExportData } from './types';

export const EXPORT_FORMAT = 'wtabs-backup' as const;
export const EXPORT_SCHEMA_VERSION = 2 as const;

export type ImportErrorCode = 'IMPORT_INVALID' | 'IMPORT_VERSION';

export interface ExportCounts {
  sessions: number;
  groups: number;
  tabs: number;
  fields: number;
  trash: number;
  tombstones: number;
}

export interface ExportFileV1 {
  format: 'wtabs-backup';
  schemaVersion: 1;
  exportedAt: number;
  appVersion: string;
  data: ExportData;
}

export interface ExportFileV2 {
  format: 'wtabs-backup';
  schemaVersion: 2;
  exportedAt: number;
  appVersion: string;
  meta: {
    includeTrash: boolean;
    counts: ExportCounts;
  };
  data: ExportData;
}

/** Совместимый алиас: текущий формат экспорта — v2. */
export type ExportFile = ExportFileV2;

/**
 * Сериализует файл резервной копии в JSON.
 * `pretty = true` — с отступами в 2 пробела и переносами строк (читаемый вид);
 * `pretty = false` — компактно, без лишних пробелов. Схема и состав файла не меняются.
 */
export function formatExportJson(file: ExportFile, pretty: boolean): string {
  return pretty ? JSON.stringify(file, null, 2) : JSON.stringify(file);
}

export interface ExportMigrationError {
  error: ImportErrorCode;
  message: string;
}

const COUNT_KEYS: readonly (keyof ExportCounts)[] = [
  'sessions',
  'groups',
  'tabs',
  'fields',
  'trash',
  'tombstones',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function countsOf(value: unknown): ExportCounts {
  const data = isRecord(value) ? value : {};
  return {
    sessions: arrayLength(data.sessions),
    groups: arrayLength(data.groups),
    tabs: arrayLength(data.tabs),
    fields: arrayLength(data.fields),
    trash: arrayLength(data.trash),
    tombstones: arrayLength(data.tombstones),
  };
}

/** Фактические счётчики по массивам `data`. */
export function countExportData(data: ExportData): ExportCounts {
  return countsOf(data);
}

/** Миграция v1 → v2: данные не меняются, добавляется блок `meta`. */
export function migrateExport_1_to_2(file: ExportFileV1): ExportFileV2 {
  const data = file.data;
  const counts = countsOf(data);
  return {
    format: EXPORT_FORMAT,
    schemaVersion: 2,
    exportedAt: file.exportedAt,
    appVersion: file.appVersion,
    meta: {
      includeTrash: counts.trash > 0,
      counts,
    },
    data,
  };
}

function validateMeta(raw: unknown): string | null {
  if (!isRecord(raw)) {
    return 'Файл повреждён: отсутствует или некорректен блок meta';
  }
  if (typeof raw.includeTrash !== 'boolean') {
    return 'Файл повреждён: некорректное поле meta.includeTrash';
  }
  const counts = raw.counts;
  if (!isRecord(counts)) {
    return 'Файл повреждён: некорректный блок meta.counts';
  }
  for (const key of COUNT_KEYS) {
    const value = counts[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `Файл повреждён: некорректный счётчик meta.counts.${key}`;
    }
  }
  return null;
}

/**
 * Приводит файл любой поддерживаемой версии к текущей (v2).
 * Неподдерживаемая/нечисловая версия → IMPORT_VERSION,
 * неверный формат или некорректный meta у v2 → IMPORT_INVALID.
 */
export function migrateExportToCurrent(
  raw: unknown,
): ExportFileV2 | ExportMigrationError {
  if (!isRecord(raw) || raw.format !== EXPORT_FORMAT) {
    return { error: 'IMPORT_INVALID', message: 'Файл не является резервной копией WTabs' };
  }
  const version = raw.schemaVersion;
  if (typeof version !== 'number' || !Number.isFinite(version)) {
    return {
      error: 'IMPORT_VERSION',
      message: `Неподдерживаемая версия формата: ${String(version)}. Ожидается ${EXPORT_SCHEMA_VERSION}.`,
    };
  }
  if (version === 1) {
    return migrateExport_1_to_2(raw as unknown as ExportFileV1);
  }
  if (version !== EXPORT_SCHEMA_VERSION) {
    return {
      error: 'IMPORT_VERSION',
      message: `Неподдерживаемая версия формата: ${String(version)}. Ожидается ${EXPORT_SCHEMA_VERSION}.`,
    };
  }
  const metaError = validateMeta(raw.meta);
  if (metaError) return { error: 'IMPORT_INVALID', message: metaError };
  return raw as unknown as ExportFileV2;
}

export function isExportMigrationError(
  value: ExportFileV2 | ExportMigrationError,
): value is ExportMigrationError {
  return 'error' in value;
}
