// Чистые помощники для байтов резервной копии: gzip-сжатие и распаковка через Web Streams.
// Без DOM, `browser`/`chrome` и сетевых запросов. См. docs/03-data-model.md §3.7.

export type BackupBytesErrorCode = 'GZIP_INVALID' | 'TOO_LARGE';

export class BackupBytesError extends Error {
  readonly code: BackupBytesErrorCode;

  constructor(code: BackupBytesErrorCode, message: string) {
    super(message);
    this.name = 'BackupBytesError';
    this.code = code;
  }
}

function toArrayBufferView(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Доступны ли нативные Web Streams для gzip в текущем окружении. */
export function isGzipSupported(): boolean {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
}

/** Проверка сигнатуры gzip: первые два байта 0x1f 0x8b. */
export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Сжимает байты в gzip через `CompressionStream('gzip')`. */
export async function gzipBytes(data: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('CompressionStream недоступен в этом окружении');
  }
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const writeResult = writer
    .write(toArrayBufferView(data))
    .then(() => writer.close())
    .then(
      () => null,
      (error: unknown) => error,
    );
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const writeError = await writeResult;
  if (writeError !== null) {
    throw writeError instanceof Error ? writeError : new Error('Не удалось сжать данные gzip');
  }
  return concatChunks(chunks, total);
}

/**
 * Распаковывает gzip через `DecompressionStream('gzip')` с ограничением распакованного размера.
 * При превышении `maxBytes` чтение прерывается, не буферизуя данные сверх лимита.
 */
export async function gunzipBytes(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (!isGzipBytes(data)) {
    throw new BackupBytesError('GZIP_INVALID', 'Данные не являются gzip-файлом');
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream недоступен в этом окружении');
  }
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const writeResult = writer
    .write(toArrayBufferView(data))
    .then(() => writer.close())
    .then(
      () => null,
      (error: unknown) => error,
    );
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new BackupBytesError('TOO_LARGE', 'Распакованный файл превышает допустимый размер');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof BackupBytesError) throw error;
    throw new BackupBytesError('GZIP_INVALID', 'Не удалось распаковать gzip-файл');
  } finally {
    reader.releaseLock();
    void writeResult;
  }
  const writeError = await writeResult;
  if (writeError !== null) {
    throw new BackupBytesError('GZIP_INVALID', 'Не удалось распаковать gzip-файл');
  }
  return concatChunks(chunks, total);
}

/**
 * Декодирует содержимое резервной копии в UTF-8 текст.
 * Gzip определяется только по сигнатуре, а не по расширению файла.
 */
export async function decodeBackupBytes(data: Uint8Array, maxBytes: number): Promise<string> {
  if (isGzipBytes(data)) {
    const unpacked = await gunzipBytes(data, maxBytes);
    return new TextDecoder('utf-8').decode(unpacked);
  }
  if (data.byteLength > maxBytes) {
    throw new BackupBytesError('TOO_LARGE', 'Файл превышает допустимый размер');
  }
  return new TextDecoder('utf-8').decode(data);
}
