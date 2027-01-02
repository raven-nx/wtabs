import { describe, expect, it } from 'vitest';
import { isValidDndDrop, zoneContainer, zoneToMoveRequest, zoneToTransferTarget } from '../src/core/dnd';
import type { DndItems, DndSessionData, DndZone } from '../src/core/dnd';
import { planTransfer } from '../src/core/transfer';
import { makeGroup, makeTab, NOW } from './helpers';

function sessionA(): DndSessionData {
  return {
    sessionId: 's1',
    groups: [makeGroup({ id: 'g1', sessionId: 's1', sortKey: 'a1' })],
    tabs: [
      makeTab({ id: 'p1', sessionId: 's1', pinned: true, sortKey: 'a0', title: 'P1' }),
      makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0', title: 'T1' }),
      makeTab({ id: 'c1', sessionId: 's1', groupId: 'g1', sortKey: 'a0', title: 'C1' }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a2', title: 'T2' }),
    ],
  };
}

function sessionB(): DndSessionData {
  return {
    sessionId: 's2',
    groups: [makeGroup({ id: 'h1', sessionId: 's2', sortKey: 'b1' })],
    tabs: [
      makeTab({ id: 'q1', sessionId: 's2', pinned: true, sortKey: 'b0', title: 'Q1' }),
      makeTab({ id: 'b1', sessionId: 's2', sortKey: 'b0', title: 'B1' }),
      makeTab({ id: 'hc1', sessionId: 's2', groupId: 'h1', sortKey: 'b0', title: 'HC1' }),
    ],
  };
}

function items(overrides: Partial<DndItems> = {}): DndItems {
  return { sessionId: 's1', tabIds: ['t1'], groupIds: [], ...overrides };
}

function check(drag: DndItems, zone: DndZone, source = sessionA(), target = sessionB()): boolean {
  return isValidDndDrop(drag, zone, source, target);
}

describe('ядро: валидация drop-зон DnD (FR-DND-4, FR-XFER-4)', () => {
  it('определяет контейнер по заголовку сессии, группе и якорю', () => {
    const target = sessionB();
    expect(zoneContainer({ kind: 'session', sessionId: 's2' }, target)).toEqual({ kind: 'top' });
    expect(zoneContainer({ kind: 'group', sessionId: 's2', groupId: 'h1' }, target)).toEqual({
      kind: 'group',
      groupId: 'h1',
    });
    expect(zoneContainer({ kind: 'before', sessionId: 's2', anchorId: 'q1' }, target)).toEqual({
      kind: 'pinned',
    });
    expect(zoneContainer({ kind: 'after', sessionId: 's2', anchorId: 'hc1' }, target)).toEqual({
      kind: 'group',
      groupId: 'h1',
    });
    expect(zoneContainer({ kind: 'before', sessionId: 's2', anchorId: 'b1' }, target)).toEqual({
      kind: 'top',
    });
    expect(zoneContainer({ kind: 'after', sessionId: 's2', anchorId: 'h1' }, target)).toEqual({
      kind: 'top',
    });
    expect(zoneContainer({ kind: 'before', sessionId: 's2', anchorId: 'missing' }, target)).toBeNull();
    expect(zoneContainer({ kind: 'group', sessionId: 's2', groupId: 'missing' }, target)).toBeNull();
  });

  it('разрешает перенос вкладки между сессиями во все зоны верхнего уровня и в группу', () => {
    expect(check(items(), { kind: 'session', sessionId: 's2' })).toBe(true);
    expect(check(items(), { kind: 'group', sessionId: 's2', groupId: 'h1' })).toBe(true);
    expect(check(items(), { kind: 'before', sessionId: 's2', anchorId: 'b1' })).toBe(true);
    expect(check(items(), { kind: 'after', sessionId: 's2', anchorId: 'h1' })).toBe(true);
    expect(check(items(), { kind: 'after', sessionId: 's2', anchorId: 'hc1' })).toBe(true);
  });

  it('запрещает закреплённую вкладку в группу и обычную в закреплённую зону', () => {
    expect(check(items({ tabIds: ['p1'] }), { kind: 'group', sessionId: 's2', groupId: 'h1' })).toBe(false);
    expect(check(items({ tabIds: ['p1'] }), { kind: 'after', sessionId: 's2', anchorId: 'hc1' })).toBe(false);
    expect(check(items(), { kind: 'before', sessionId: 's2', anchorId: 'q1' })).toBe(false);
    expect(check(items({ tabIds: ['p1'] }), { kind: 'session', sessionId: 's2' })).toBe(true);
    expect(check(items({ tabIds: ['p1'] }), { kind: 'after', sessionId: 's2', anchorId: 'q1' })).toBe(true);
  });

  it('переносит группу целиком только на верхний уровень другой сессии', () => {
    const drag = items({ tabIds: [], groupIds: ['g1'] });
    expect(check(drag, { kind: 'session', sessionId: 's2' })).toBe(true);
    expect(check(drag, { kind: 'before', sessionId: 's2', anchorId: 'h1' })).toBe(true);
    expect(check(drag, { kind: 'group', sessionId: 's2', groupId: 'h1' })).toBe(false);
    expect(check(drag, { kind: 'before', sessionId: 's2', anchorId: 'q1' })).toBe(false);
    expect(check(drag, { kind: 'after', sessionId: 's2', anchorId: 'hc1' })).toBe(false);
  });

  it('внутри одной сессии запрещает self-drop и перемещение групп, разрешает reorder вкладок', () => {
    const same = sessionA();
    expect(check(items(), { kind: 'before', sessionId: 's1', anchorId: 't1' }, same, same)).toBe(false);
    expect(check(items({ tabIds: [], groupIds: ['g1'] }), { kind: 'session', sessionId: 's1' }, same, same)).toBe(
      false,
    );
    expect(check(items(), { kind: 'after', sessionId: 's1', anchorId: 't2' }, same, same)).toBe(true);
    expect(check(items(), { kind: 'group', sessionId: 's1', groupId: 'g1' }, same, same)).toBe(true);
    expect(check(items(), { kind: 'session', sessionId: 's1' }, same, same)).toBe(true);
    expect(check(items({ tabIds: ['p1'] }), { kind: 'session', sessionId: 's1' }, same, same)).toBe(false);
    expect(check(items(), { kind: 'after', sessionId: 's1', anchorId: 'p1' }, same, same)).toBe(false);
    expect(check(items(), { kind: 'before', sessionId: 's1', anchorId: 'g1' }, same, same)).toBe(false);
  });

  it('отвергает пустой массив перетаскиваемых элементов', () => {
    expect(check(items({ tabIds: [], groupIds: [] }), { kind: 'session', sessionId: 's2' })).toBe(false);
  });

  it('преобразует зоны в цели transfer и запросы move', () => {
    expect(zoneToTransferTarget({ kind: 'session', sessionId: 's2' })).toEqual({
      kind: 'top',
      position: 'end',
    });
    expect(zoneToTransferTarget({ kind: 'group', sessionId: 's2', groupId: 'h1' })).toEqual({
      kind: 'group',
      groupId: 'h1',
      position: 'end',
    });
    expect(zoneToTransferTarget({ kind: 'before', sessionId: 's2', anchorId: 'b1' })).toEqual({
      kind: 'before',
      anchorId: 'b1',
    });
    expect(zoneToMoveRequest({ kind: 'after', sessionId: 's1', anchorId: 't2' }, ['t1'])).toEqual({
      kind: 'after',
      ids: ['t1'],
      anchorId: 't2',
    });
    expect(zoneToMoveRequest({ kind: 'group', sessionId: 's1', groupId: 'g1' }, ['t1'])).toEqual({
      kind: 'group',
      ids: ['t1'],
      groupId: 'g1',
      position: 'end',
    });
    expect(zoneToMoveRequest({ kind: 'session', sessionId: 's1' }, ['t1'])).toEqual({
      kind: 'top',
      ids: ['t1'],
      position: 'end',
    });
  });

  it('зоны DnD согласованы с planTransfer: заголовок сессии, группа и позиция между элементами', () => {
    const source = sessionA();
    const target = sessionB();
    const plan = (ids: readonly string[], zone: DndZone, mode: 'move' | 'copy' = 'move') =>
      planTransfer(
        { sessionId: source.sessionId, tabs: source.tabs, groups: source.groups },
        { sessionId: target.sessionId, tabs: target.tabs, groups: target.groups },
        { mode, ids: [...ids], target: zoneToTransferTarget(zone) },
        NOW + 1000,
        () => 'new-id',
      );

    // Заголовок сессии → конец верхнего уровня.
    expect(plan(['t1'], { kind: 'session', sessionId: 's2' }).report).toEqual({
      tabs: 1,
      groups: 0,
      skipped: 0,
      reason: null,
    });
    // Заголовок группы → конец группы.
    const intoGroup = plan(['t1'], { kind: 'group', sessionId: 's2', groupId: 'h1' });
    expect(intoGroup.tabs[0]?.groupId).toBe('h1');
    // Позиция перед группой верхнего уровня для группы из дерева/панели.
    const beforeGroup = plan(['g1'], { kind: 'before', sessionId: 's2', anchorId: 'h1' });
    expect(beforeGroup.groups).toHaveLength(1);
    expect(beforeGroup.tabs).toHaveLength(1);
    expect(beforeGroup.groups[0]?.sessionId).toBe('s2');
    // Копирование с режимом copy: новые ID, исходная сессия не меняется.
    const copied = plan(['t1'], { kind: 'after', sessionId: 's2', anchorId: 'b1' }, 'copy');
    expect(copied.tabs[0]?.id).toBe('new-id');
    expect(copied.tabs[0]?.sessionId).toBe('s2');
  });
});
