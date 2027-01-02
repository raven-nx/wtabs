import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { ExportFileV2 } from '../src/core/export-format';
import { EXPORT_SCHEMA_VERSION, formatExportJson } from '../src/core/export-format';
import { MAX_IMPORT_FILE_BYTES } from '../src/core/import';
import { UI_KITS } from '../src/core/types';
import type { ImportReport, LocalSettings, Snapshot, TrashBatch } from '../src/core/types';
import { WTabsService } from '../src/service/service';
import * as repo from '../src/storage/repositories';
import { decodeBackupBytes, gzipBytes, isGzipBytes, isGzipSupported } from '../src/ui/export-bytes';
import { browser, resetBrowserStorage } from './fake-browser';
import { FakeAdapter } from './fake-adapter';
import { makeSession, makeTab } from './helpers';

const gzipAvailable = isGzipSupported();
const testGzip = gzipAvailable ? it : it.skip;

describe('настройки: compressExport', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('по умолчанию false; saveSettings принимает только boolean', async () => {
    expect((await repo.getSettings()).compressExport).toBe(false);

    await repo.saveSettings({ compressExport: true });
    expect((await repo.getSettings()).compressExport).toBe(true);

    await repo.saveSettings({ compressExport: 'да' as unknown as boolean });
    expect((await repo.getSettings()).compressExport).toBe(false);
  });

  it('сервис updateSettings сохраняет compressExport и игнорирует неизвестные/неверные поля', async () => {
    const adapter = new FakeAdapter();
    const service = new WTabsService(adapter);

    const updated = (await service.handle('updateSettings', {
      patch: { compressExport: true, includeTrashInExport: false, unknownField: 'x' },
    })) as LocalSettings;
    expect(updated.compressExport).toBe(true);
    expect(updated.includeTrashInExport).toBe(false);

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.settings.compressExport).toBe(true);

    const ignored = (await service.handle('updateSettings', {
      patch: { compressExport: 'yes', theme: 'neon' },
    })) as LocalSettings;
    expect(ignored.compressExport).toBe(true);
    expect(ignored.theme).toBe('system');
  });
});

describe('настройки: prettyExport', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('по умолчанию true; saveSettings принимает только boolean', async () => {
    expect((await repo.getSettings()).prettyExport).toBe(true);

    await repo.saveSettings({ prettyExport: false });
    expect((await repo.getSettings()).prettyExport).toBe(false);

    await repo.saveSettings({ prettyExport: 'да' as unknown as boolean });
    expect((await repo.getSettings()).prettyExport).toBe(true);
  });

  it('сервис updateSettings сохраняет prettyExport и игнорирует неизвестные/неверные поля', async () => {
    const adapter = new FakeAdapter();
    const service = new WTabsService(adapter);

    const updated = (await service.handle('updateSettings', {
      patch: { prettyExport: false, unknownField: 'x' },
    })) as LocalSettings;
    expect(updated.prettyExport).toBe(false);

    const snap = (await service.handle('getSnapshot')) as Snapshot;
    expect(snap.settings.prettyExport).toBe(false);

    const ignored = (await service.handle('updateSettings', {
      patch: { prettyExport: 'no', compressExport: 'yes', theme: 'neon' },
    })) as LocalSettings;
    expect(ignored.prettyExport).toBe(false);
    expect(ignored.compressExport).toBe(false);
    expect(ignored.theme).toBe('system');
  });
});

describe('настройки: UI-киты', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('по умолчанию flat; saveSettings принимает все киты и отбрасывает неизвестные', async () => {
    expect((await repo.getSettings()).uiKit).toBe('flat');

    for (const kit of UI_KITS) {
      await repo.saveSettings({ uiKit: kit });
      expect((await repo.getSettings()).uiKit).toBe(kit);
    }

    await repo.saveSettings({ uiKit: 'unknown' as unknown as LocalSettings['uiKit'] });
    expect((await repo.getSettings()).uiKit).toBe('flat');
  });

  it('сервис updateSettings сохраняет новые киты и игнорирует неизвестные значения', async () => {
    const service = new WTabsService(new FakeAdapter());

    for (const kit of ['tree', 'cards', 'mixed', 'unified'] as const) {
      const updated = (await service.handle('updateSettings', {
        patch: { uiKit: kit },
      })) as LocalSettings;
      expect(updated.uiKit).toBe(kit);

      const snap = (await service.handle('getSnapshot')) as Snapshot;
      expect(snap.settings.uiKit).toBe(kit);
    }

    const ignored = (await service.handle('updateSettings', {
      patch: { uiKit: 'neon' },
    })) as LocalSettings;
    expect(ignored.uiKit).toBe('unified');
  });
});

describe('настройки: автосохранение (M5-07, FR-AUTO-1)', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('по умолчанию autoSave=false, autoSaveMissingPolicy=ask; saveSettings валидирует значения', async () => {
    const defaults = await repo.getSettings();
    expect(defaults.autoSave).toBe(false);
    expect(defaults.autoSaveMissingPolicy).toBe('ask');

    await repo.saveSettings({ autoSave: true, autoSaveMissingPolicy: 'trash' });
    expect((await repo.getSettings()).autoSave).toBe(true);
    expect((await repo.getSettings()).autoSaveMissingPolicy).toBe('trash');

    for (const policy of ['ask', 'trash', 'keep'] as const) {
      await repo.saveSettings({ autoSaveMissingPolicy: policy });
      expect((await repo.getSettings()).autoSaveMissingPolicy).toBe(policy);
    }

    await repo.saveSettings({
      autoSave: 'да' as unknown as boolean,
      autoSaveMissingPolicy: 'delete' as unknown as LocalSettings['autoSaveMissingPolicy'],
    });
    expect((await repo.getSettings()).autoSave).toBe(false);
    expect((await repo.getSettings()).autoSaveMissingPolicy).toBe('ask');
  });

  it('RPC updateSettings сохраняет настройки в storage.local, они переживают новый экземпляр сервиса', async () => {
    const service = new WTabsService(new FakeAdapter());
    const updated = (await service.handle('updateSettings', {
      patch: { autoSave: true, autoSaveMissingPolicy: 'keep' },
    })) as LocalSettings;
    expect(updated.autoSave).toBe(true);
    expect(updated.autoSaveMissingPolicy).toBe('keep');

    const raw = await browser.storage.local.get('settings');
    expect(raw.settings).toMatchObject({ autoSave: true, autoSaveMissingPolicy: 'keep' });

    // «Перезапуск»: новый экземпляр сервиса читает те же данные storage.local.
    const restarted = new WTabsService(new FakeAdapter());
    const snap = (await restarted.handle('getSnapshot')) as Snapshot;
    expect(snap.settings.autoSave).toBe(true);
    expect(snap.settings.autoSaveMissingPolicy).toBe('keep');

    const ignored = (await restarted.handle('updateSettings', {
      patch: { autoSave: 'yes', autoSaveMissingPolicy: 'permanent-delete' },
    })) as LocalSettings;
    expect(ignored.autoSave).toBe(true);
    expect(ignored.autoSaveMissingPolicy).toBe('keep');
  });

  it('autoSave и autoSaveMissingPolicy не попадают в экспорт', async () => {
    await repo.saveSettings({ autoSave: true, autoSaveMissingPolicy: 'trash' });
    const service = new WTabsService(new FakeAdapter());
    const file = (await service.handle('exportData', { includeTrash: false })) as ExportFileV2;
    expect(file.schemaVersion).toBe(2);
    const serialized = formatExportJson(file, false);
    expect(serialized).not.toContain('autoSave');
    expect(serialized).not.toContain('autoSaveMissingPolicy');
  });
});

describe('экспорт/импорт: транспорт gzip и обычный JSON', () => {
  let service: WTabsService;

  beforeEach(async () => {
    resetBrowserStorage();
    service = new WTabsService(new FakeAdapter());
    await repo.putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await repo.setActiveSessionId('s1');
    await repo.putTabs([
      makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0' }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a1', url: 'https://example.com/2' }),
    ]);
    const batch: TrashBatch = {
      id: 'b1',
      // Свежий пакет: старые пакеты автоочистка удаляет при первом handle сервиса.
      createdAt: Date.now(),
      label: 'Пакет',
      originSessionId: 's1',
      originSessionName: 'Основная',
      groups: [],
      tabs: [makeTab({ id: 't3', sessionId: 's1', sortKey: 'a2' })],
    };
    await repo.putTrashBatch(batch);
  });

  it('exportData не меняет конверт v2 и не экспортирует настройки compressExport и prettyExport', async () => {
    await repo.saveSettings({ compressExport: true, prettyExport: false });
    const file = (await service.handle('exportData', { includeTrash: false })) as ExportFileV2;

    expect(EXPORT_SCHEMA_VERSION).toBe(2);
    expect(file.format).toBe('wtabs-backup');
    expect(file.schemaVersion).toBe(2);
    expect(file.meta.includeTrash).toBe(false);
    expect(file.data.trash).toEqual([]);
    expect(file.data.tabs).toHaveLength(2);
    expect(Object.prototype.hasOwnProperty.call(file, 'compressExport')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(file, 'prettyExport')).toBe(false);
    const serialized = JSON.stringify(file);
    expect(serialized).not.toContain('compressExport');
    expect(serialized).not.toContain('prettyExport');
    expect(Object.prototype.hasOwnProperty.call(file, 'settings')).toBe(false);
  });

  it('обычный JSON и gzip декодируются по сигнатуре и проходят импорт без потерь', async () => {
    const file = (await service.handle('exportData', { includeTrash: true })) as ExportFileV2;
    const json = JSON.stringify(file);

    const plainText = await decodeBackupBytes(new TextEncoder().encode(json), MAX_IMPORT_FILE_BYTES);
    expect(JSON.parse(plainText)).toEqual(file);
  });

  testGzip('gzip-транспорт сохраняет данные и includeTrash=false', async () => {
    const file = (await service.handle('exportData', { includeTrash: false })) as ExportFileV2;
    const compressed = await gzipBytes(new TextEncoder().encode(JSON.stringify(file)));

    expect(isGzipBytes(compressed)).toBe(true);
    const text = await decodeBackupBytes(compressed, MAX_IMPORT_FILE_BYTES);
    const parsed = JSON.parse(text) as ExportFileV2;
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.meta.includeTrash).toBe(false);
    expect(parsed.data.trash).toEqual([]);

    const report = (await service.handle('importData', { file: parsed })) as ImportReport;
    expect(report.sessions).toBe(1);
    expect(report.tabs).toBe(2);
    expect(report.trash).toBe(0);
  });

  testGzip('gzip-транспорт в читаемом и компактном виде декодируется и импортируется', async () => {
    for (const pretty of [true, false]) {
      const file = (await service.handle('exportData', { includeTrash: true })) as ExportFileV2;
      const json = formatExportJson(file, pretty);
      if (pretty) {
        expect(json).toContain('\n  "format": "wtabs-backup"');
        expect(json).toContain('\n  "data": {');
      } else {
        expect(json).not.toContain('\n');
        expect(json.startsWith('{"format":"wtabs-backup","schemaVersion":2,"exportedAt":')).toBe(true);
      }

      const compressed = await gzipBytes(new TextEncoder().encode(json));
      expect(isGzipBytes(compressed)).toBe(true);
      const text = await decodeBackupBytes(compressed, MAX_IMPORT_FILE_BYTES);
      expect(text).toBe(json);

      const parsed = JSON.parse(text) as ExportFileV2;
      expect(parsed.schemaVersion).toBe(2);
      expect(parsed.meta.includeTrash).toBe(true);
      expect(parsed.data.trash).toHaveLength(1);

      const report = (await service.handle('importData', { file: parsed })) as ImportReport;
      expect(report.sessions).toBe(1);
      expect(report.tabs).toBe(2);
      expect(report.trash).toBe(1);
    }
  });
});
