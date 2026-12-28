import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  countExportData,
  EXPORT_FORMAT,
  EXPORT_SCHEMA_VERSION,
  formatExportJson,
  migrateExport_1_to_2,
  migrateExportToCurrent,
} from '../src/core/export-format';
import type { ExportFileV1, ExportFileV2 } from '../src/core/export-format';
import { normalizeExportFile } from '../src/core/import';

function loadV1Fixture(): ExportFileV1 {
  const path = resolve(__dirname, 'fixtures/export-v1.json');
  return JSON.parse(readFileSync(path, 'utf8')) as ExportFileV1;
}

function makeV2(
  overrides: Record<string, unknown> = {},
  dataOverrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const data = {
    sessions: [],
    groups: [],
    tabs: [],
    fields: [],
    trash: [],
    tombstones: [],
    ...dataOverrides,
  };
  return {
    format: 'wtabs-backup',
    schemaVersion: 2,
    exportedAt: 1_700_000_000_000,
    appVersion: '0.2.3',
    meta: {
      includeTrash: true,
      counts: countExportData(data as ExportFileV2['data']),
    },
    data,
    ...overrides,
  };
}

function expectV2Migration(raw: unknown): ExportFileV2 {
  const result = migrateExportToCurrent(raw);
  if ('error' in result) throw new Error(`Ожидалась миграция, получено: ${result.error} ${result.message}`);
  return result;
}

describe('export-format: константы и миграция v1 → v2', () => {
  it('экспортирует константы формата v2', () => {
    expect(EXPORT_FORMAT).toBe('wtabs-backup');
    expect(EXPORT_SCHEMA_VERSION).toBe(2);
  });

  it('мигрирует фикстуру v1 → v2 без потерь данных', () => {
    const v1 = loadV1Fixture();
    const v2 = migrateExport_1_to_2(v1);
    expect(v2.format).toBe('wtabs-backup');
    expect(v2.schemaVersion).toBe(2);
    expect(v2.exportedAt).toBe(v1.exportedAt);
    expect(v2.appVersion).toBe(v1.appVersion);
    expect(v2.data).toEqual(v1.data);
    expect(v2.data).toBe(v1.data);
    expect(v2.meta).toEqual({
      includeTrash: true,
      counts: {
        sessions: 1,
        groups: 1,
        tabs: 1,
        fields: 1,
        trash: 1,
        tombstones: 1,
      },
    });
    expect(v2.meta.counts).toEqual(countExportData(v1.data));
  });

  it('migrateExportToCurrent проходит цепочку для v1 и совпадает с прямой миграцией', () => {
    const v1 = loadV1Fixture();
    const viaChain = expectV2Migration(v1);
    expect(viaChain).toEqual(migrateExport_1_to_2(v1));
  });

  it('v1 с пустой корзиной получает includeTrash: false', () => {
    const v1 = loadV1Fixture();
    const emptyTrash: ExportFileV1 = {
      ...v1,
      data: { ...v1.data, trash: [] },
    };
    const v2 = migrateExport_1_to_2(emptyTrash);
    expect(v2.meta.includeTrash).toBe(false);
    expect(v2.meta.counts.trash).toBe(0);
  });

  it('принимает v2 и идемпотентно возвращает его повторно', () => {
    const v2 = makeV2();
    const first = expectV2Migration(v2);
    const second = expectV2Migration(first);
    expect(first).toEqual(v2);
    expect(second).toEqual(first);
  });

  it('повторный импорт v1 и его миграции даёт одинаковые нормализованные данные', () => {
    const v1 = loadV1Fixture();
    const migrated = expectV2Migration(v1);
    const fromV1 = normalizeExportFile(v1);
    const fromV2 = normalizeExportFile(migrated);
    const fromV1Again = normalizeExportFile(v1);
    expect(fromV1.ok).toBe(true);
    expect(fromV2.ok).toBe(true);
    if (!fromV1.ok || !fromV2.ok || !fromV1Again.ok) return;
    expect(fromV1.data).toEqual(fromV2.data);
    expect(fromV1.report).toEqual(fromV2.report);
    expect(fromV1Again.data).toEqual(fromV1.data);
    expect(fromV1.file?.meta.counts).toEqual(fromV2.file?.meta.counts);
  });

  it('отклоняет schemaVersion > 2 и нечисловые версии с IMPORT_VERSION', () => {
    for (const schemaVersion of [3, 4, 0, -1, 1.5, '2', null, undefined, Number.NaN]) {
      const result = migrateExportToCurrent(makeV2({ schemaVersion }));
      expect('error' in result && result.error).toBe('IMPORT_VERSION');
    }
  });

  it('отклоняет неверный формат с IMPORT_INVALID', () => {
    for (const raw of [
      makeV2({ format: 'other' }),
      {},
      null,
      'text',
      [],
      makeV2({ format: undefined }),
    ]) {
      const result = migrateExportToCurrent(raw);
      expect('error' in result && result.error).toBe('IMPORT_INVALID');
    }
  });
});

describe('export-format: v2, includeTrash и валидация meta', () => {
  it('v2 с includeTrash: false и пустой корзиной импортируется без корзины, но с tombstones', () => {
    const file = makeV2(
      {
        meta: {
          includeTrash: false,
          counts: { sessions: 1, groups: 1, tabs: 2, fields: 1, trash: 0, tombstones: 1 },
        },
      },
      {
        sessions: [{ id: 's1', name: 'Сессия', sortKey: 'a0' }],
        groups: [{ id: 'g1', sessionId: 's1', name: 'Группа', sortKey: 'a0' }],
        tabs: [
          { id: 't1', sessionId: 's1', url: 'https://example.com/1', sortKey: 'a0' },
          { id: 't2', sessionId: 's1', url: 'https://example.com/2', sortKey: 'a1' },
        ],
        fields: [{ id: 'f1', name: 'Поле', type: 'text', options: [] }],
        trash: [],
        tombstones: [{ id: 'tab:dead1', entityType: 'tab', entityId: 'dead1', deletedAt: 1 }],
      },
    );
    const result = normalizeExportFile(file);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.trash).toEqual([]);
    expect(result.data.tombstones).toHaveLength(1);
    expect(result.data.sessions).toHaveLength(1);
    expect(result.data.groups).toHaveLength(1);
    expect(result.data.tabs).toHaveLength(2);
    expect(result.data.fields).toHaveLength(1);
    expect(result.file?.meta.includeTrash).toBe(false);
  });

  it('расхождение meta.counts с фактическими длинами массивов не является ошибкой', () => {
    const file = makeV2({
      meta: {
        includeTrash: true,
        counts: { sessions: 99, groups: 0, tabs: 0, fields: 0, trash: 0, tombstones: 0 },
      },
    });
    const migrated = expectV2Migration(file);
    expect(migrated.meta.counts.sessions).toBe(99);
    const result = normalizeExportFile(file);
    expect(result.ok).toBe(true);
  });

  it('v2 без meta отклоняется с IMPORT_INVALID', () => {
    const file = makeV2();
    delete file.meta;
    const result = normalizeExportFile(file);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
  });

  it('v2 с некорректным meta отклоняется с IMPORT_INVALID', () => {
    const badMetas: unknown[] = [
      null,
      'meta',
      [],
      {},
      { includeTrash: 'yes', counts: { sessions: 0, groups: 0, tabs: 0, fields: 0, trash: 0, tombstones: 0 } },
      { includeTrash: true },
      { includeTrash: true, counts: null },
      { includeTrash: true, counts: [] },
      { includeTrash: true, counts: { sessions: 0, groups: 0, tabs: 0, fields: 0, trash: 0 } },
      { includeTrash: true, counts: { sessions: '0', groups: 0, tabs: 0, fields: 0, trash: 0, tombstones: 0 } },
    ];
    for (const meta of badMetas) {
      const result = normalizeExportFile(makeV2({ meta }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
    }
  });
});

describe('export-format: formatExportJson (читаемый и компактный)', () => {
  it('pretty добавляет отступы и переносы строк, compact — без них', () => {
    const file = expectV2Migration(makeV2());
    const pretty = formatExportJson(file, true);
    const compact = formatExportJson(file, false);

    expect(pretty).toBe(JSON.stringify(file, null, 2));
    expect(pretty).toContain('\n  "format": "wtabs-backup"');
    expect(pretty).toContain('\n  "data": {');
    expect(pretty.split('\n').length).toBeGreaterThan(10);

    expect(compact).toBe(JSON.stringify(file));
    expect(compact).not.toContain('\n');
    expect(compact.length).toBeLessThan(pretty.length);
  });

  it('оба формата парсятся в один и тот же объект и не меняют схему v2', () => {
    const file = expectV2Migration(makeV2());
    const fromPretty: unknown = JSON.parse(formatExportJson(file, true));
    const fromCompact: unknown = JSON.parse(formatExportJson(file, false));

    expect(fromPretty).toEqual(file);
    expect(fromCompact).toEqual(file);
    expect(fromPretty).toEqual(fromCompact);
    expect((fromPretty as ExportFileV2).schemaVersion).toBe(2);
    expect(Object.keys(fromPretty as Record<string, unknown>)).toEqual(Object.keys(file));
  });
});
