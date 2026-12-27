import { describe, expect, it } from 'vitest';
import {
  BackupBytesError,
  decodeBackupBytes,
  gunzipBytes,
  gzipBytes,
  isGzipBytes,
  isGzipSupported,
} from '../src/ui/export-bytes';

const gzipAvailable = isGzipSupported();
const describeGzip = gzipAvailable ? describe : describe.skip;

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

async function expectBackupError(promise: Promise<unknown>, code: BackupBytesError['code']): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof BackupBytesError)) throw error;
    expect(error.code).toBe(code);
    return;
  }
  throw new Error('Ожидалась ошибка BackupBytesError');
}

describe('export-bytes: сигнатура gzip', () => {
  it('распознаёт сигнатуру 0x1f 0x8b', () => {
    expect(isGzipBytes(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]))).toBe(true);
  });

  it('не считает gzip пустые данные, один байт и обычный текст', () => {
    expect(isGzipBytes(new Uint8Array())).toBe(false);
    expect(isGzipBytes(new Uint8Array([0x1f]))).toBe(false);
    expect(isGzipBytes(utf8('{"format":"wtabs-backup"}'))).toBe(false);
  });
});

describeGzip('export-bytes: gzip/gunzip', () => {
  it('gzipBytes сжимает с сигнатурой, gunzipBytes возвращает исходные байты', async () => {
    const text = JSON.stringify({
      format: 'wtabs-backup',
      schemaVersion: 2,
      data: 'повторяющийся текст '.repeat(200),
    });
    const source = utf8(text);
    const compressed = await gzipBytes(source);

    expect(isGzipBytes(compressed)).toBe(true);
    expect(compressed.byteLength).toBeLessThan(source.byteLength);

    const unpacked = await gunzipBytes(compressed, source.byteLength + 10);
    expect(new TextDecoder().decode(unpacked)).toBe(text);
  });

  it('gunzipBytes принимает данные, равные лимиту распаковки', async () => {
    const source = utf8('a'.repeat(10_000));
    const compressed = await gzipBytes(source);
    const unpacked = await gunzipBytes(compressed, source.byteLength);
    expect(unpacked).toEqual(source);
  });

  it('decodeBackupBytes автоопределяет gzip и обычный JSON по сигнатуре', async () => {
    const text = '{"format":"wtabs-backup","schemaVersion":2}';
    const plain = utf8(text);
    const compressed = await gzipBytes(plain);

    await expect(decodeBackupBytes(plain, 1024)).resolves.toBe(text);
    await expect(decodeBackupBytes(compressed, 1024)).resolves.toBe(text);
  });

  it('отклоняет не-gzip данные', async () => {
    await expectBackupError(gunzipBytes(utf8('{"format":"wtabs-backup"}'), 1024), 'GZIP_INVALID');
  });

  it('отклоняет повреждённый gzip с валидной сигнатурой', async () => {
    await expectBackupError(
      gunzipBytes(new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x01, 0x02]), 1024),
      'GZIP_INVALID',
    );
  });

  it('прерывает распаковку при превышении лимита', async () => {
    const compressed = await gzipBytes(utf8('x'.repeat(300_000)));
    await expectBackupError(gunzipBytes(compressed, 1024), 'TOO_LARGE');
    await expectBackupError(decodeBackupBytes(compressed, 1024), 'TOO_LARGE');
  });

  it('decodeBackupBytes отклоняет обычный файл больше лимита', async () => {
    await expectBackupError(decodeBackupBytes(utf8('x'.repeat(2048)), 1024), 'TOO_LARGE');
  });
});
