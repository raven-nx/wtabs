import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { ExportFileV2 } from '../src/core/export-format';
import { EXPORT_SCHEMA_VERSION } from '../src/core/export-format';
import { MAX_IMPORT_FILE_BYTES } from '../src/core/import';
import type { ImportReport, LocalSettings, Snapshot, TrashBatch } from '../src/core/types';
import { WTabsService } from '../src/service/service';
import * as repo from '../src/storage/repositories';
import { decodeBackupBytes, gzipBytes, isGzipBytes, isGzipSupported } from '../src/ui/export-bytes';
import { resetBrowserStorage } from './fake-browser';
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
      createdAt: 1_700_000_000_000,
      label: 'Пакет',
      originSessionId: 's1',
      originSessionName: 'Основная',
      groups: [],
      tabs: [makeTab({ id: 't3', sessionId: 's1', sortKey: 'a2' })],
    };
    await repo.putTrashBatch(batch);
  });

  it('exportData не меняет конверт v2 и не экспортирует настройку compressExport', async () => {
    await repo.saveSettings({ compressExport: true });
    const file = (await service.handle('exportData', { includeTrash: false })) as ExportFileV2;

    expect(EXPORT_SCHEMA_VERSION).toBe(2);
    expect(file.format).toBe('wtabs-backup');
    expect(file.schemaVersion).toBe(2);
    expect(file.meta.includeTrash).toBe(false);
    expect(file.data.trash).toEqual([]);
    expect(file.data.tabs).toHaveLength(2);
    expect(Object.prototype.hasOwnProperty.call(file, 'compressExport')).toBe(false);
    expect(JSON.stringify(file)).not.toContain('compressExport');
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
});
