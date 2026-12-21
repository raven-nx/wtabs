export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SelectionState {
  selected: Set<string>;
  anchorId: string | null;
}

export interface ClickModifiers {
  ctrl?: boolean;
  shift?: boolean;
}

/**
 * Выделение кликом.
 * - обычный клик: только эта запись, якорь = она;
 * - Ctrl: переключить запись, якорь = она;
 * - Shift: диапазон от якоря до кликнутой (заменяет выделение), якорь не меняется;
 * - Ctrl+Shift: добавить диапазон к текущему выделению, якорь не меняется.
 */
export function clickSelect(
  current: ReadonlySet<string>,
  anchorId: string | null,
  targetId: string,
  visibleOrder: readonly string[],
  modifiers: ClickModifiers = {},
): SelectionState {
  const ctrl = Boolean(modifiers.ctrl);
  const shift = Boolean(modifiers.shift);

  if (shift && anchorId !== null) {
    const a = visibleOrder.indexOf(anchorId);
    const b = visibleOrder.indexOf(targetId);
    if (a !== -1 && b !== -1) {
      const [from, to] = a <= b ? [a, b] : [b, a];
      const range = visibleOrder.slice(from, to + 1);
      if (ctrl) {
        const selected = new Set(current);
        for (const id of range) selected.add(id);
        return { selected, anchorId };
      }
      return { selected: new Set(range), anchorId };
    }
    // Якорь скрыт фильтром — ведём себя как без Shift.
  }

  if (ctrl) {
    const selected = new Set(current);
    if (selected.has(targetId)) selected.delete(targetId);
    else selected.add(targetId);
    return { selected, anchorId: targetId };
  }

  return { selected: new Set([targetId]), anchorId: targetId };
}

export function selectAll(visibleOrder: readonly string[], anchorId: string | null = null): SelectionState {
  return { selected: new Set(visibleOrder), anchorId };
}

export function clearSelection(): SelectionState {
  return { selected: new Set(), anchorId: null };
}

/** Инвертировать выделение среди видимых записей: скрытые фильтром сбрасываются. */
export function invertSelection(
  current: ReadonlySet<string>,
  visibleOrder: readonly string[],
): SelectionState {
  const selected = new Set<string>();
  for (const id of visibleOrder) {
    if (!current.has(id)) selected.add(id);
  }
  return { selected, anchorId: null };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Нормализованный прямоугольник из двух точек (например, при протяжке мышью). */
export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    right: Math.max(x1, x2),
    bottom: Math.max(y1, y2),
  };
}

export function isMarqueeTooSmall(rect: Rect, threshold = 4): boolean {
  return rect.right - rect.left < threshold && rect.bottom - rect.top < threshold;
}

/**
 * Выделение прямоугольником: записи, чьи прямоугольники пересекаются с рамкой.
 * base — если передан (Ctrl удерживается), результат добавляется к base, иначе заменяет.
 */
export function marqueeSelect(
  items: ReadonlyArray<{ id: string; rect: Rect }>,
  marquee: Rect,
  base?: ReadonlySet<string> | null,
): Set<string> {
  const selected = new Set<string>(base ?? []);
  for (const item of items) {
    if (rectsIntersect(item.rect, marquee)) selected.add(item.id);
  }
  return selected;
}
