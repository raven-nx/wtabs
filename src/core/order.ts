import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/** Порог длины sortKey: при превышении или дубле контейнер перебалансируется. */
export const MAX_SORT_KEY_LENGTH = 32;

/** Сравнение по sortKey (стабильное: при равенстве — по id). */
export function compareBySortKey<T extends { sortKey: string; id?: string }>(a: T, b: T): number {
  if (a.sortKey < b.sortKey) return -1;
  if (a.sortKey > b.sortKey) return 1;
  if (a.id !== undefined && b.id !== undefined) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  return 0;
}

export function sortByKey<T extends { sortKey: string; id?: string }>(items: readonly T[]): T[] {
  return [...items].sort(compareBySortKey);
}

/** Ключ между a и b (null — граница). */
export function keyBetween(a: string | null, b: string | null): string {
  return generateKeyBetween(a, b);
}

/** Ключ после последнего элемента (или первый). */
export function keyAfter(prev: string | null): string {
  return generateKeyBetween(prev, null);
}

/** Ключ перед первым элементом. */
export function keyBefore(next: string | null): string {
  return generateKeyBetween(null, next);
}

/** n последовательных ключей между a и b. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  return generateNKeysBetween(a, b, n);
}

/** Максимальный sortKey в наборе или null. */
export function maxKey(items: readonly { sortKey: string }[]): string | null {
  let max: string | null = null;
  for (const item of items) {
    if (max === null || item.sortKey > max) max = item.sortKey;
  }
  return max;
}

/** Ключ в конец набора. */
export function keyAtEnd(items: readonly { sortKey: string }[]): string {
  return keyAfter(maxKey(items));
}

/**
 * Назначает последовательные ключи в пустом пространстве (null → …) в переданном порядке.
 */
export function assignSequentialKeys<T extends { sortKey: string }>(items: T[]): void {
  const keys = keysBetween(null, null, items.length);
  items.forEach((item, i) => {
    item.sortKey = keys[i]!;
  });
}

/** Ключ для вставки в позицию index среди siblings (уже отсортированных по sortKey). */
export function keyAtPosition(siblings: readonly { sortKey: string }[], index: number): string {
  const sorted = sortByKey(siblings);
  const clamped = Math.max(0, Math.min(index, sorted.length));
  const prev = clamped > 0 ? sorted[clamped - 1]!.sortKey : null;
  const next = clamped < sorted.length ? sorted[clamped]!.sortKey : null;
  return generateKeyBetween(prev, next);
}

/**
 * Нужна ли перебалансировка контейнера: есть дубль sortKey или длина ключа
 * больше `maxLength` (по умолчанию `MAX_SORT_KEY_LENGTH`).
 */
export function needsRebalance(
  items: readonly { sortKey: string }[],
  maxLength = MAX_SORT_KEY_LENGTH,
): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.sortKey.length > maxLength) return true;
    if (seen.has(item.sortKey)) return true;
    seen.add(item.sortKey);
  }
  return false;
}

/**
 * План перебалансировки контейнера (чистая функция, вход не изменяется).
 * Сортирует по `sortKey` (при равенстве — по `id`), назначает последовательные
 * короткие ключи через `keysBetween(null, null, n)` и возвращает только пары
 * `{ id, sortKey }`, у которых ключ изменился. Порядок элементов сохраняется.
 */
export function planRebalance<T extends { id: string; sortKey: string }>(
  items: readonly T[],
  maxLength = MAX_SORT_KEY_LENGTH,
): Array<{ id: string; sortKey: string }> {
  if (!needsRebalance(items, maxLength)) return [];
  const sorted = sortByKey(items);
  const keys = keysBetween(null, null, sorted.length);
  const changes: Array<{ id: string; sortKey: string }> = [];
  sorted.forEach((item, index) => {
    const sortKey = keys[index]!;
    if (sortKey !== item.sortKey) changes.push({ id: item.id, sortKey });
  });
  return changes;
}

/** Алиас `planRebalance` для совместимости с документацией. */
export const rebalanceKeys = planRebalance;
