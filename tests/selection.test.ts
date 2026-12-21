import { describe, expect, it } from 'vitest';
import {
  clearSelection,
  clickSelect,
  invertSelection,
  isMarqueeTooSmall,
  marqueeSelect,
  normalizeRect,
  rectsIntersect,
  selectAll,
} from '../src/core/selection';

const order = ['a', 'b', 'c', 'd', 'e'];

describe('выделение кликом', () => {
  it('обычный клик выбирает только одну запись', () => {
    const s = clickSelect(new Set(['a', 'b']), 'a', 'c', order);
    expect([...s.selected]).toEqual(['c']);
    expect(s.anchorId).toBe('c');
  });

  it('Ctrl переключает запись и переносит якорь', () => {
    const s1 = clickSelect(new Set(['a']), 'a', 'c', order, { ctrl: true });
    expect([...s1.selected].sort()).toEqual(['a', 'c']);
    expect(s1.anchorId).toBe('c');
    const s2 = clickSelect(s1.selected, s1.anchorId, 'a', order, { ctrl: true });
    expect([...s2.selected]).toEqual(['c']);
  });

  it('Shift выделяет диапазон от якоря, якорь не меняется', () => {
    const s = clickSelect(new Set(['a']), 'b', 'd', order, { shift: true });
    expect([...s.selected]).toEqual(['b', 'c', 'd']);
    expect(s.anchorId).toBe('b');
    const back = clickSelect(s.selected, s.anchorId, 'a', order, { shift: true });
    expect([...back.selected]).toEqual(['a', 'b']);
  });

  it('Ctrl+Shift добавляет диапазон к текущему выделению', () => {
    const s = clickSelect(new Set(['e']), 'a', 'c', order, { ctrl: true, shift: true });
    expect([...s.selected].sort()).toEqual(['a', 'b', 'c', 'e']);
    expect(s.anchorId).toBe('a');
  });

  it('Shift без якоря ведёт себя как обычный клик', () => {
    const s = clickSelect(new Set(), null, 'c', order, { shift: true });
    expect([...s.selected]).toEqual(['c']);
    expect(s.anchorId).toBe('c');
  });
});

describe('выделение прямоугольником', () => {
  it('rectsIntersect учитывает только пересечение', () => {
    const a = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(rectsIntersect(a, { left: 5, top: 5, right: 20, bottom: 20 })).toBe(true);
    expect(rectsIntersect(a, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(false);
    expect(rectsIntersect(a, { left: 11, top: 11, right: 20, bottom: 20 })).toBe(false);
  });

  it('normalizeRect и порог малого прямоугольника', () => {
    const r = normalizeRect(10, 20, 0, 5);
    expect(r).toEqual({ left: 0, top: 5, right: 10, bottom: 20 });
    expect(isMarqueeTooSmall(normalizeRect(0, 0, 3, 3))).toBe(true);
    expect(isMarqueeTooSmall(normalizeRect(0, 0, 3, 100))).toBe(false);
    expect(isMarqueeTooSmall(normalizeRect(0, 0, 5, 1))).toBe(false);
  });

  it('marqueeSelect заменяет или дополняет выделение', () => {
    const items = [
      { id: 'a', rect: { left: 0, top: 0, right: 100, bottom: 20 } },
      { id: 'b', rect: { left: 0, top: 20, right: 100, bottom: 40 } },
      { id: 'c', rect: { left: 0, top: 40, right: 100, bottom: 60 } },
    ];
    const marquee = { left: 50, top: 10, right: 60, bottom: 45 };
    expect([...marqueeSelect(items, marquee)].sort()).toEqual(['a', 'b', 'c']);
    const only = { left: 50, top: 25, right: 60, bottom: 35 };
    expect([...marqueeSelect(items, only, new Set(['c']))].sort()).toEqual(['b', 'c']);
  });

  it('selectAll и clearSelection', () => {
    expect([...selectAll(order).selected]).toEqual(order);
    expect(clearSelection().selected.size).toBe(0);
    expect(clearSelection().anchorId).toBeNull();
  });

  it('invertSelection инвертирует только видимые записи и сбрасывает якорь', () => {
    const inv = invertSelection(new Set(['b', 'd', 'hidden']), order);
    expect([...inv.selected].sort()).toEqual(['a', 'c', 'e']);
    expect(inv.anchorId).toBeNull();
    const all = invertSelection(new Set(order), order);
    expect(all.selected.size).toBe(0);
  });
});
