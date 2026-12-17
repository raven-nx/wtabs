import { describe, expect, it } from 'vitest';
import {
  assignSequentialKeys,
  keyAfter,
  keyAtPosition,
  keyBefore,
  keyBetween,
  keysBetween,
  maxKey,
  sortByKey,
} from '../src/core/order';

describe('order (fractional indexing)', () => {
  it('строит ключи между границами и сохраняет порядок', () => {
    const a = keyBetween(null, null);
    const b = keyAfter(a);
    const c = keyAfter(b);
    expect(a < b && b < c).toBe(true);

    const mid = keyBetween(a, c);
    expect(a < mid && mid < c).toBe(true);
  });

  it('keyBefore ставит ключ перед первым', () => {
    const first = keyBetween(null, null);
    const before = keyBefore(first);
    expect(before < first).toBe(true);
  });

  it('keysBetween возвращает n упорядоченных ключей', () => {
    const keys = keysBetween('a0', 'a1', 5);
    expect(keys).toHaveLength(5);
    expect(keys[0]! > 'a0').toBe(true);
    expect(keys[4]! < 'a1').toBe(true);
    for (let i = 1; i < keys.length; i += 1) expect(keys[i - 1]! < keys[i]!).toBe(true);
    expect(keysBetween(null, null, 0)).toEqual([]);
  });

  it('assignSequentialKeys нумерует в переданном порядке', () => {
    const items = [{ sortKey: 'zz' }, { sortKey: '' }, { sortKey: '' }];
    assignSequentialKeys(items);
    expect(items[0]!.sortKey < items[1]!.sortKey).toBe(true);
    expect(items[1]!.sortKey < items[2]!.sortKey).toBe(true);
  });

  it('keyAtPosition вставляет в начало, середину и конец', () => {
    const siblings = [{ sortKey: 'a0' }, { sortKey: 'a1' }];
    const start = keyAtPosition(siblings, 0);
    const middle = keyAtPosition(siblings, 1);
    const end = keyAtPosition(siblings, 2);
    expect(start < 'a0').toBe(true);
    expect(middle > 'a0' && middle < 'a1').toBe(true);
    expect(end > 'a1').toBe(true);
  });

  it('maxKey и sortByKey работают стабильно', () => {
    expect(maxKey([])).toBeNull();
    expect(maxKey([{ sortKey: 'a0' }, { sortKey: 'a2' }, { sortKey: 'a1' }])).toBe('a2');
    const sorted = sortByKey([
      { id: 'b', sortKey: 'a1' },
      { id: 'a', sortKey: 'a1' },
      { id: 'c', sortKey: 'a0' },
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
});
