import { describe, expect, it } from 'vitest';
import {
  assignSequentialKeys,
  keyAfter,
  keyAtPosition,
  keyBefore,
  keyBetween,
  keysBetween,
  MAX_SORT_KEY_LENGTH,
  maxKey,
  needsRebalance,
  planRebalance,
  rebalanceKeys,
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

describe('needsRebalance и planRebalance', () => {
  it('needsRebalance определяет короткие, длинные и дублирующиеся ключи', () => {
    expect(MAX_SORT_KEY_LENGTH).toBe(32);
    expect(needsRebalance([])).toBe(false);
    expect(needsRebalance([{ sortKey: 'a0' }, { sortKey: 'a1' }])).toBe(false);
    expect(needsRebalance([{ sortKey: 'a'.repeat(MAX_SORT_KEY_LENGTH) }])).toBe(false);
    expect(needsRebalance([{ sortKey: 'a'.repeat(MAX_SORT_KEY_LENGTH + 1) }])).toBe(true);
    expect(needsRebalance([{ sortKey: 'a0' }, { sortKey: 'a0' }])).toBe(true);
    expect(needsRebalance([{ sortKey: 'a0' }, { sortKey: 'abcdef' }], 5)).toBe(true);
  });

  it('planRebalance возвращает пустой массив при отсутствии необходимости и не мутирует вход', () => {
    const items = [
      { id: 'a', sortKey: 'a0' },
      { id: 'b', sortKey: 'a1' },
    ];
    const snapshot = JSON.stringify(items);
    expect(planRebalance(items)).toEqual([]);
    expect(JSON.stringify(items)).toBe(snapshot);
  });

  it('planRebalance сохраняет порядок, сортирует дубли по id и возвращает только изменения', () => {
    const longKey = `a1${'9'.repeat(40)}`;
    const items = [
      { id: 't3', sortKey: longKey },
      { id: 't2', sortKey: 'a1' },
      { id: 't1', sortKey: 'a1' },
      { id: 't4', sortKey: 'a0' },
    ];
    const expectedOrder = sortByKey(items).map((item) => item.id);
    const changes = planRebalance(items);

    expect(new Set(changes.map((change) => change.id))).toEqual(new Set(['t2', 't3']));
    const changed = new Map(changes.map((change) => [change.id, change.sortKey]));
    const after = items.map((item) => ({
      id: item.id,
      sortKey: changed.get(item.id) ?? item.sortKey,
    }));
    expect(sortByKey(after).map((item) => item.id)).toEqual(expectedOrder);
    expect(after.every((item) => item.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(needsRebalance(after)).toBe(false);
    expect(items.find((item) => item.id === 't3')!.sortKey).toBe(longKey);
  });

  it('повторные вставки между соседями перебалансируются в короткие ключи без смены порядка', () => {
    const ordered: Array<{ id: string; sortKey: string }> = [
      { id: 'left', sortKey: 'a0' },
      { id: 'right', sortKey: 'a1' },
    ];
    let index = 0;
    while (!needsRebalance(ordered) && index < 300) {
      const rightIndex = ordered.findIndex((item) => item.id === 'right');
      const prev = rightIndex > 0 ? ordered[rightIndex - 1]!.sortKey : null;
      const next = rightIndex >= 0 ? ordered[rightIndex]!.sortKey : null;
      ordered.splice(rightIndex, 0, { id: `m${index}`, sortKey: keyBetween(prev, next) });
      index += 1;
    }
    expect(needsRebalance(ordered)).toBe(true);
    expect(ordered.some((item) => item.sortKey.length > MAX_SORT_KEY_LENGTH)).toBe(true);
    const expectedOrder = sortByKey(ordered).map((item) => item.id);
    const changes = planRebalance(ordered);
    const changed = new Map(changes.map((change) => [change.id, change.sortKey]));
    const after = ordered.map((item) => ({
      id: item.id,
      sortKey: changed.get(item.id) ?? item.sortKey,
    }));
    expect(after.every((item) => item.sortKey.length <= MAX_SORT_KEY_LENGTH)).toBe(true);
    expect(sortByKey(after).map((item) => item.id)).toEqual(expectedOrder);
    expect(needsRebalance(after)).toBe(false);
  });

  it('rebalanceKeys — алиас planRebalance', () => {
    expect(rebalanceKeys).toBe(planRebalance);
  });
});
