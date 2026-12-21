import { describe, expect, it } from 'vitest';
import { planMove } from '../src/core/move';
import { buildFlatOrder } from '../src/core/plan';
import { makeGroup, makeTab, NOW } from './helpers';

function fixture() {
  const tabs = [
    makeTab({ id: 'p1', sortKey: 'a0', pinned: true }),
    makeTab({ id: 'p2', sortKey: 'a1', pinned: true }),
    makeTab({ id: 't1', sortKey: 'a0' }),
    makeTab({ id: 't2', sortKey: 'a1' }),
    makeTab({ id: 'c1', sortKey: 'a0', groupId: 'g1' }),
    makeTab({ id: 'c2', sortKey: 'a1', groupId: 'g1' }),
    makeTab({ id: 't3', sortKey: 'a3' }),
  ];
  const groups = [makeGroup({ id: 'g1', sortKey: 'a2' })];
  return { tabs, groups };
}

function apply(tabs: ReturnType<typeof fixture>['tabs'], changed: ReturnType<typeof planMove>['changed']) {
  const byId = new Map(changed.map((tab) => [tab.id, tab]));
  return tabs.map((tab) => byId.get(tab.id) ?? tab);
}

function order(tabs: ReturnType<typeof fixture>['tabs'], groups: ReturnType<typeof fixture>['groups']) {
  return buildFlatOrder(tabs, groups).map((tab) => tab.id);
}

describe('planMove: относительное перемещение', () => {
  it('двигает запись вверх и вниз среди верхнеуровневых элементов и групп', () => {
    const { tabs, groups } = fixture();
    expect(order(tabs, groups)).toEqual(['p1', 'p2', 't1', 't2', 'c1', 'c2', 't3']);

    const down = planMove(tabs, groups, { kind: 'relative', ids: ['t1'], direction: 'down' }, NOW);
    expect(down.moved).toBe(1);
    expect(order(apply(tabs, down.changed), groups)).toEqual([
      'p1',
      'p2',
      't2',
      't1',
      'c1',
      'c2',
      't3',
    ]);

    const up = planMove(tabs, groups, { kind: 'relative', ids: ['t3'], direction: 'up' }, NOW);
    expect(order(apply(tabs, up.changed), groups)).toEqual([
      'p1',
      'p2',
      't1',
      't2',
      't3',
      'c1',
      'c2',
    ]);
  });

  it('в начало и в конец контейнера', () => {
    const { tabs, groups } = fixture();
    const start = planMove(tabs, groups, { kind: 'relative', ids: ['t3'], direction: 'start' }, NOW);
    expect(order(apply(tabs, start.changed), groups)).toEqual([
      'p1',
      'p2',
      't3',
      't1',
      't2',
      'c1',
      'c2',
    ]);
    const end = planMove(tabs, groups, { kind: 'relative', ids: ['t1'], direction: 'end' }, NOW);
    expect(order(apply(tabs, end.changed), groups)).toEqual([
      'p1',
      'p2',
      't2',
      'c1',
      'c2',
      't3',
      't1',
    ]);
  });

  it('на границе контейнера перемещение — no-op', () => {
    const { tabs, groups } = fixture();
    const upTop = planMove(tabs, groups, { kind: 'relative', ids: ['t1'], direction: 'up' }, NOW);
    expect(upTop.changed).toEqual([]);
    expect(upTop.moved).toBe(0);
    expect(upTop.reason).toBeNull();
    const downBottom = planMove(tabs, groups, { kind: 'relative', ids: ['t3'], direction: 'down' }, NOW);
    expect(downBottom.changed).toEqual([]);
    expect(downBottom.moved).toBe(0);
  });

  it('перемещает внутри группы и не выходит за её пределы', () => {
    const { tabs, groups } = fixture();
    const up = planMove(tabs, groups, { kind: 'relative', ids: ['c2'], direction: 'up' }, NOW);
    expect(order(apply(tabs, up.changed), groups)).toEqual(['p1', 'p2', 't1', 't2', 'c2', 'c1', 't3']);
    expect(up.changed[0]!.groupId).toBe('g1');

    const noop = planMove(tabs, groups, { kind: 'relative', ids: ['c1'], direction: 'up' }, NOW);
    expect(noop.changed).toEqual([]);

    const end = planMove(tabs, groups, { kind: 'relative', ids: ['c1'], direction: 'end' }, NOW);
    expect(order(apply(tabs, end.changed), groups)).toEqual(['p1', 'p2', 't1', 't2', 'c2', 'c1', 't3']);
  });

  it('перемещает группу выделения как блок', () => {
    const { tabs, groups } = fixture();
    const down = planMove(tabs, groups, { kind: 'relative', ids: ['t1', 't2'], direction: 'down' }, NOW);
    expect(order(apply(tabs, down.changed), groups)).toEqual([
      'p1',
      'p2',
      'c1',
      'c2',
      't1',
      't2',
      't3',
    ]);
    expect(down.moved).toBe(2);

    const up = planMove(tabs, groups, { kind: 'relative', ids: ['t2', 't3'], direction: 'up' }, NOW);
    expect(order(apply(tabs, up.changed), groups)).toEqual([
      'p1',
      'p2',
      't2',
      't3',
      't1',
      'c1',
      'c2',
    ]);
  });
});

describe('planMove: drag&drop (before/after)', () => {
  it('ставит запись перед и после другой записи', () => {
    const { tabs, groups } = fixture();
    const after = planMove(tabs, groups, { kind: 'after', ids: ['t1'], anchorId: 't2' }, NOW);
    expect(order(apply(tabs, after.changed), groups)).toEqual([
      'p1',
      'p2',
      't2',
      't1',
      'c1',
      'c2',
      't3',
    ]);

    const before = planMove(tabs, groups, { kind: 'before', ids: ['t3'], anchorId: 't1' }, NOW);
    expect(order(apply(tabs, before.changed), groups)).toEqual([
      'p1',
      'p2',
      't3',
      't1',
      't2',
      'c1',
      'c2',
    ]);
  });

  it('переносит запись в группу и из группы', () => {
    const { tabs, groups } = fixture();
    const into = planMove(tabs, groups, { kind: 'before', ids: ['t1'], anchorId: 'c1' }, NOW);
    expect(order(apply(tabs, into.changed), groups)).toEqual([
      'p1',
      'p2',
      't2',
      't1',
      'c1',
      'c2',
      't3',
    ]);
    expect(into.changed[0]!.groupId).toBe('g1');

    const out = planMove(tabs, groups, { kind: 'after', ids: ['c1'], anchorId: 't3' }, NOW);
    expect(order(apply(tabs, out.changed), groups)).toEqual([
      'p1',
      'p2',
      't1',
      't2',
      'c2',
      't3',
      'c1',
    ]);
    expect(out.changed[0]!.groupId).toBeNull();
  });

  it('нельзя бросить запись на саму себя или на неизвестную цель', () => {
    const { tabs, groups } = fixture();
    const self = planMove(tabs, groups, { kind: 'before', ids: ['t1', 't2'], anchorId: 't2' }, NOW);
    expect(self.changed).toEqual([]);
    expect(self.reason).toBeNull();

    const missing = planMove(tabs, groups, { kind: 'after', ids: ['t1'], anchorId: 'nope' }, NOW);
    expect(missing.changed).toEqual([]);
    expect(missing.skipped).toBe(1);
    expect(missing.reason).toBeTruthy();
  });
});

describe('planMove: группы и контейнеры', () => {
  it('переносит в конец группы и на верхний уровень', () => {
    const { tabs, groups } = fixture();
    const into = planMove(
      tabs,
      groups,
      { kind: 'group', ids: ['t1'], groupId: 'g1', position: 'end' },
      NOW,
    );
    expect(order(apply(tabs, into.changed), groups)).toEqual([
      'p1',
      'p2',
      't2',
      'c1',
      'c2',
      't1',
      't3',
    ]);
    expect(into.changed[0]!.groupId).toBe('g1');

    const out = planMove(
      tabs,
      groups,
      { kind: 'group', ids: ['c1'], groupId: null, position: 'end' },
      NOW,
    );
    expect(order(apply(tabs, out.changed), groups)).toEqual([
      'p1',
      'p2',
      't1',
      't2',
      'c2',
      't3',
      'c1',
    ]);
    expect(out.changed[0]!.groupId).toBeNull();
  });

  it('в начало и конец верхнего уровня и закреплённой зоны', () => {
    const { tabs, groups } = fixture();
    const topStart = planMove(tabs, groups, { kind: 'top', ids: ['c2'], position: 'start' }, NOW);
    expect(order(apply(tabs, topStart.changed), groups)).toEqual([
      'p1',
      'p2',
      'c2',
      't1',
      't2',
      'c1',
      't3',
    ]);
    expect(topStart.changed[0]!.groupId).toBeNull();

    const pinnedEnd = planMove(tabs, groups, { kind: 'pinned', ids: ['p1'], position: 'end' }, NOW);
    expect(order(apply(tabs, pinnedEnd.changed), groups)).toEqual([
      'p2',
      'p1',
      't1',
      't2',
      'c1',
      'c2',
      't3',
    ]);
  });

  it('несуществующая группа — ошибка в reason', () => {
    const { tabs, groups } = fixture();
    const result = planMove(
      tabs,
      groups,
      { kind: 'group', ids: ['t1'], groupId: 'missing', position: 'end' },
      NOW,
    );
    expect(result.changed).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(result.reason).toBeTruthy();
  });
});

describe('planMove: инварианты зон', () => {
  it('обычные записи нельзя переместить в закреплённые', () => {
    const { tabs, groups } = fixture();
    const result = planMove(tabs, groups, { kind: 'pinned', ids: ['t1'], position: 'end' }, NOW);
    expect(result.changed).toEqual([]);
    expect(result.skipped).toBe(1);
    expect(result.reason).toBeTruthy();
  });

  it('закреплённые записи нельзя переместить в группу или на верхний уровень', () => {
    const { tabs, groups } = fixture();
    const toGroup = planMove(
      tabs,
      groups,
      { kind: 'group', ids: ['p1'], groupId: 'g1', position: 'end' },
      NOW,
    );
    expect(toGroup.changed).toEqual([]);
    expect(toGroup.skipped).toBe(1);
    expect(toGroup.reason).toBeTruthy();

    const toTop = planMove(tabs, groups, { kind: 'top', ids: ['p1'], position: 'end' }, NOW);
    expect(toTop.changed).toEqual([]);
    expect(toTop.reason).toBeTruthy();
  });

  it('смешанное выделение: переносится только совместимая зона, остальное пропускается', () => {
    const { tabs, groups } = fixture();
    const result = planMove(
      tabs,
      groups,
      { kind: 'group', ids: ['p1', 't1'], groupId: 'g1', position: 'end' },
      NOW,
    );
    expect(result.moved).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.changed).toHaveLength(1);
    expect(result.changed[0]!.id).toBe('t1');
    expect(result.changed[0]!.groupId).toBe('g1');
  });

  it('неизвестные id игнорируются, ключи остаются уникальными и упорядоченными', () => {
    const { tabs, groups } = fixture();
    const result = planMove(
      tabs,
      groups,
      { kind: 'relative', ids: ['nope', 't1', 't1'], direction: 'end' },
      NOW,
    );
    expect(result.moved).toBe(1);
    const next = apply(tabs, result.changed);
    // Ключи уникальны в пределах каждого контейнера (закреплённые, верхний уровень с группами, группы).
    const uniqueKeys = (keys: string[]) => new Set(keys).size === keys.length;
    const pinnedKeys = next.filter((tab) => tab.pinned).map((tab) => tab.sortKey);
    const groupKeys = next.filter((tab) => tab.groupId === 'g1').map((tab) => tab.sortKey);
    const topKeys = [
      ...next.filter((tab) => !tab.pinned && tab.groupId === null).map((tab) => tab.sortKey),
      ...groups.map((group) => group.sortKey),
    ];
    expect(uniqueKeys(pinnedKeys)).toBe(true);
    expect(uniqueKeys(groupKeys)).toBe(true);
    expect(uniqueKeys(topKeys)).toBe(true);
    expect(order(next, groups)).toEqual(['p1', 'p2', 't2', 'c1', 'c2', 't3', 't1']);
  });
});
