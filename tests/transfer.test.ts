import { describe, expect, it } from 'vitest';
import { planTransfer } from '../src/core/transfer';
import type { TransferRequest, TransferSession } from '../src/core/transfer';
import { makeGroup, makeTab, NOW } from './helpers';

const LATER = NOW + 10_000;

function idFactory(prefix = 'copy'): () => string {
  let index = 0;
  return () => `${prefix}-${(index += 1)}`;
}

function sourceSession(): TransferSession {
  return {
    sessionId: 's1',
    groups: [
      makeGroup({ id: 'g1', sessionId: 's1', name: 'Группа 1', color: 'blue', sortKey: 'a1' }),
      makeGroup({ id: 'g2', sessionId: 's1', name: 'Пустая', color: 'red', sortKey: 'a3' }),
    ],
    tabs: [
      makeTab({ id: 'p1', sessionId: 's1', sortKey: 'a0', pinned: true, title: 'P1' }),
      makeTab({ id: 'p2', sessionId: 's1', sortKey: 'a1', pinned: true, title: 'P2' }),
      makeTab({
        id: 't1',
        sessionId: 's1',
        sortKey: 'a0',
        title: 'T1',
        favorite: true,
        custom: { tags: ['x', 'y'], note: 'n' },
      }),
      makeTab({ id: 'c1', sessionId: 's1', groupId: 'g1', sortKey: 'a0', title: 'C1' }),
      makeTab({ id: 'c2', sessionId: 's1', groupId: 'g1', sortKey: 'a1', title: 'C2', read: true }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a2', title: 'T2' }),
    ],
  };
}

function targetSession(): TransferSession {
  return {
    sessionId: 's2',
    groups: [
      makeGroup({ id: 'h1', sessionId: 's2', name: 'Цель', color: 'green', sortKey: 'a1' }),
    ],
    tabs: [
      makeTab({ id: 'q1', sessionId: 's2', sortKey: 'a0', pinned: true, title: 'Q1' }),
      makeTab({ id: 'b1', sessionId: 's2', sortKey: 'a0', title: 'B1' }),
      makeTab({ id: 'hc1', sessionId: 's2', groupId: 'h1', sortKey: 'a0', title: 'HC1' }),
      makeTab({ id: 'b2', sessionId: 's2', sortKey: 'a2', title: 'B2' }),
    ],
  };
}

function run(
  request: Partial<TransferRequest> & Pick<TransferRequest, 'ids' | 'target'>,
  options: { source?: TransferSession; target?: TransferSession; createId?: () => string } = {},
) {
  const source = options.source ?? sourceSession();
  const target = options.target ?? targetSession();
  const plan = planTransfer(
    source,
    target,
    { mode: 'move', ...request },
    LATER,
    options.createId ?? idFactory(),
  );
  return { plan, source, target };
}

describe('ядро: перенос и копирование между сессиями (FR-XFER-1…3)', () => {
  it('перенос вкладки в конец верхнего уровня: ID и данные сохранены, меняются sessionId/sortKey и updatedAt', () => {
    const { plan, source, target } = run({
      mode: 'move',
      ids: ['t1'],
      target: { kind: 'top', position: 'end' },
    });

    expect(plan.report).toEqual({ tabs: 1, groups: 0, skipped: 0, reason: null });
    expect(plan.groups).toEqual([]);
    expect(plan.tabs).toHaveLength(1);
    const moved = plan.tabs[0]!;
    expect(moved.id).toBe('t1');
    expect(moved.sessionId).toBe('s2');
    expect(moved.groupId).toBeNull();
    expect(moved.pinned).toBe(false);
    expect(moved.sortKey > 'a2').toBe(true);
    expect(moved.updatedAt).toBe(LATER);
    expect(moved.createdAt).toBe(NOW);
    expect(moved.title).toBe('T1');
    expect(moved.favorite).toBe(true);
    expect(moved.custom).toEqual({ tags: ['x', 'y'], note: 'n' });

    // Исходные данные не мутированы.
    expect(source.tabs.find((tab) => tab.id === 't1')!.sessionId).toBe('s1');
    expect(target.tabs.some((tab) => tab.id === 't1')).toBe(false);
  });

  it('перенос нескольких вкладок в группу целевой сессии сохраняет порядок и уникальные ключи', () => {
    const { plan } = run({
      mode: 'move',
      ids: ['t2', 't1'],
      target: { kind: 'group', groupId: 'h1', position: 'end' },
    });

    // Порядок — как в исходном отображении: t1, затем t2.
    expect(plan.report).toEqual({ tabs: 2, groups: 0, skipped: 0, reason: null });
    expect(plan.tabs.map((tab) => tab.id)).toEqual(['t1', 't2']);
    for (const tab of plan.tabs) {
      expect(tab.sessionId).toBe('s2');
      expect(tab.groupId).toBe('h1');
      expect(tab.pinned).toBe(false);
      expect(tab.updatedAt).toBe(LATER);
    }
    expect(plan.tabs[0]!.sortKey > 'a0').toBe(true);
    expect(plan.tabs[0]!.sortKey < plan.tabs[1]!.sortKey).toBe(true);
    expect(new Set(['a0', plan.tabs[0]!.sortKey, plan.tabs[1]!.sortKey]).size).toBe(3);
  });

  it('перенос в позицию между элементами: before/after якоря верхнего уровня и внутри группы', () => {
    const afterGroup = run({
      mode: 'move',
      ids: ['t1'],
      target: { kind: 'after', anchorId: 'h1' },
    }).plan;
    expect(afterGroup.tabs[0]!.groupId).toBeNull();
    expect(afterGroup.tabs[0]!.sortKey > 'a1').toBe(true);
    expect(afterGroup.tabs[0]!.sortKey < 'a2').toBe(true);

    const beforeChild = run({
      mode: 'move',
      ids: ['t1'],
      target: { kind: 'before', anchorId: 'hc1' },
    }).plan;
    expect(beforeChild.tabs[0]!.groupId).toBe('h1');
    expect(beforeChild.tabs[0]!.sortKey < 'a0').toBe(true);
  });

  it('перенос группы целиком вместе с вкладками в конец верхнего уровня целевой сессии', () => {
    const { plan } = run({
      mode: 'move',
      ids: ['g1'],
      target: { kind: 'top', position: 'end' },
    });

    expect(plan.report).toEqual({ tabs: 2, groups: 1, skipped: 0, reason: null });
    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    expect(group).toMatchObject({
      id: 'g1',
      sessionId: 's2',
      name: 'Группа 1',
      color: 'blue',
      createdAt: NOW,
      updatedAt: LATER,
    });
    expect(group.sortKey > 'a2').toBe(true);
    expect(plan.tabs.map((tab) => tab.id)).toEqual(['c1', 'c2']);
    for (const tab of plan.tabs) {
      expect(tab.sessionId).toBe('s2');
      expect(tab.groupId).toBe('g1');
      expect(tab.updatedAt).toBe(LATER);
    }
    expect(plan.tabs[0]!.sortKey < plan.tabs[1]!.sortKey).toBe(true);
  });

  it('копирование вкладок: новые ID, все поля и глубокая копия custom, без изменения оригинала', () => {
    const { plan, source } = run({
      mode: 'copy',
      ids: ['p1', 't1'],
      target: { kind: 'top', position: 'end' },
    });

    expect(plan.report).toEqual({ tabs: 2, groups: 0, skipped: 0, reason: null });
    const [pinnedCopy, tabCopy] = plan.tabs;
    expect(pinnedCopy!.id).not.toBe('p1');
    expect(tabCopy!.id).not.toBe('t1');
    expect(pinnedCopy).toMatchObject({
      sessionId: 's2',
      pinned: true,
      groupId: null,
      title: 'P1',
      createdAt: LATER,
      updatedAt: LATER,
    });
    expect(pinnedCopy!.sortKey > 'a0').toBe(true);
    expect(tabCopy).toMatchObject({
      sessionId: 's2',
      pinned: false,
      groupId: null,
      title: 'T1',
      favorite: true,
      createdAt: LATER,
      updatedAt: LATER,
    });
    expect(tabCopy!.sortKey > 'a2').toBe(true);
    expect(tabCopy!.custom).toEqual({ tags: ['x', 'y'], note: 'n' });
    (tabCopy!.custom.tags as string[]).push('z');
    expect(tabCopy!.custom.tags).toEqual(['x', 'y', 'z']);

    // Оригинал custom не разделяет массивы с копией.
    const original = source.tabs.find((tab) => tab.id === 't1')!;
    expect(original.custom).toEqual({ tags: ['x', 'y'], note: 'n' });
  });

  it('копирование группы создаёт новую группу и новые вкладки в исходном порядке', () => {
    const { plan } = run(
      {
        mode: 'copy',
        ids: ['g1'],
        target: { kind: 'before', anchorId: 'b2' },
      },
      { createId: idFactory('new') },
    );

    expect(plan.report).toEqual({ tabs: 2, groups: 1, skipped: 0, reason: null });
    const group = plan.groups[0]!;
    expect(group.id).toBe('new-1');
    expect(group.sessionId).toBe('s2');
    expect(group.name).toBe('Группа 1');
    expect(group.sortKey > 'a1').toBe(true);
    expect(group.sortKey < 'a2').toBe(true);
    expect(group.createdAt).toBe(LATER);
    expect(group.updatedAt).toBe(LATER);
    expect(plan.tabs.map((tab) => tab.id)).toEqual(['new-2', 'new-3']);
    expect(plan.tabs.map((tab) => tab.groupId)).toEqual(['new-1', 'new-1']);
    expect(plan.tabs.map((tab) => tab.title)).toEqual(['C1', 'C2']);
    expect(plan.tabs[1]).toMatchObject({ read: true, pinned: false, sessionId: 's2' });
    expect(plan.tabs[0]!.sortKey < plan.tabs[1]!.sortKey).toBe(true);
  });

  it('порядок выделения смешанных вкладок и групп сохраняется при вставке в начало верхнего уровня', () => {
    const { plan } = run({
      mode: 'move',
      ids: ['t2', 'g1', 't1'],
      target: { kind: 'top', position: 'start' },
    });

    expect(plan.report).toEqual({ tabs: 4, groups: 1, skipped: 0, reason: null });
    // t1 (a0) → g1 (a1) → t2 (a2) в порядке исходной сессии.
    expect(plan.tabs.map((tab) => tab.id)).toEqual(['t1', 'c1', 'c2', 't2']);
    const group = plan.groups[0]!;
    const topKeys = plan.tabs.filter((tab) => tab.groupId === null).map((tab) => tab.sortKey);
    expect(topKeys[0]! < group.sortKey).toBe(true);
    expect(group.sortKey < topKeys[1]!).toBe(true);
  });

  it('закреплённую вкладку нельзя поместить в группу — цель запрещена, остальные переносятся', () => {
    const forbidden = run({
      mode: 'move',
      ids: ['p1'],
      target: { kind: 'group', groupId: 'h1', position: 'end' },
    }).plan;
    expect(forbidden.report.tabs).toBe(0);
    expect(forbidden.report.groups).toBe(0);
    expect(forbidden.report.skipped).toBe(1);
    expect(forbidden.report.reason).toBeTruthy();
    expect(forbidden.tabs).toEqual([]);

    const forbiddenCopy = run({
      mode: 'copy',
      ids: ['p1'],
      target: { kind: 'group', groupId: 'h1', position: 'end' },
    }).plan;
    expect(forbiddenCopy.report.skipped).toBe(1);
    expect(forbiddenCopy.report.reason).toBeTruthy();

    const mixed = run({
      mode: 'move',
      ids: ['p1', 't1'],
      target: { kind: 'group', groupId: 'h1', position: 'end' },
    }).plan;
    expect(mixed.report.tabs).toBe(1);
    expect(mixed.report.skipped).toBe(1);
    expect(mixed.tabs.map((tab) => tab.id)).toEqual(['t1']);
    expect(mixed.tabs[0]!.groupId).toBe('h1');
  });

  it('группу нельзя поместить в группу; закреплённую вкладку на верхний уровень — в закреплённую зону', () => {
    const groupIntoGroup = run({
      mode: 'move',
      ids: ['g1'],
      target: { kind: 'group', groupId: 'h1', position: 'end' },
    }).plan;
    expect(groupIntoGroup.report).toMatchObject({ tabs: 0, groups: 0, skipped: 1 });
    expect(groupIntoGroup.report.reason).toBeTruthy();

    const pinnedTop = run({
      mode: 'move',
      ids: ['p1'],
      target: { kind: 'top', position: 'end' },
    }).plan;
    expect(pinnedTop.tabs[0]).toMatchObject({ id: 'p1', pinned: true, groupId: null });
    expect(pinnedTop.tabs[0]!.sortKey > 'a0').toBe(true);
  });

  it('неизвестные цель, группа или якорь — пустой план с причиной', () => {
    const missingGroup = run({
      mode: 'move',
      ids: ['t1'],
      target: { kind: 'group', groupId: 'nope', position: 'end' },
    }).plan;
    expect(missingGroup.report).toMatchObject({ tabs: 0, groups: 0, skipped: 1 });
    expect(missingGroup.report.reason).toBeTruthy();

    const missingAnchor = run({
      mode: 'move',
      ids: ['t1', 'g1'],
      target: { kind: 'after', anchorId: 'nope' },
    }).plan;
    expect(missingAnchor.report).toMatchObject({ tabs: 0, groups: 0, skipped: 2 });
    expect(missingAnchor.report.reason).toBeTruthy();
  });

  it('не создаёт дублей sortKey при повреждённых ключах целевой сессии и не мутирует входы', () => {
    const target = targetSession();
    const corrupted: TransferSession = {
      ...target,
      tabs: [
        ...target.tabs.map((tab) => (tab.id === 'b2' ? { ...tab, sortKey: 'a0' } : tab)),
      ],
    };
    const before = structuredClone(corrupted);
    const { plan } = run(
      {
        mode: 'copy',
        ids: ['t1'],
        target: { kind: 'before', anchorId: 'b2' },
      },
      { target: corrupted },
    );
    expect(plan.report.tabs).toBe(1);
    const key = plan.tabs[0]!.sortKey;
    expect(key.length > 0).toBe(true);
    const topKeys = corrupted.tabs
      .filter((tab) => !tab.pinned && tab.groupId === null)
      .map((tab) => tab.sortKey);
    expect(topKeys).not.toContain(key);
    expect(structuredClone(corrupted)).toEqual(before);
  });

  it('одна и та же сессия источника и цели — пустой план с причиной', () => {
    const source = sourceSession();
    const plan = planTransfer(
      source,
      source,
      { mode: 'move', ids: ['t1'], target: { kind: 'top', position: 'end' } },
      LATER,
    );
    expect(plan.tabs).toEqual([]);
    expect(plan.groups).toEqual([]);
    expect(plan.report).toMatchObject({ tabs: 0, groups: 0, skipped: 1 });
    expect(plan.report.reason).toBe('Целевая сессия совпадает с исходной.');
  });

  it('не изменяет исходные записи и группы при планировании', () => {
    const source = sourceSession();
    const target = targetSession();
    const sourceBefore = structuredClone(source);
    const targetBefore = structuredClone(target);
    planTransfer(
      source,
      target,
      { mode: 'move', ids: ['t1', 'g1', 'p1', 't2'], target: { kind: 'top', position: 'end' } },
      LATER,
    );
    planTransfer(
      source,
      target,
      { mode: 'copy', ids: ['t1', 'g1', 'p1', 't2'], target: { kind: 'group', groupId: 'h1', position: 'start' } },
      LATER,
    );
    expect(structuredClone(source)).toEqual(sourceBefore);
    expect(structuredClone(target)).toEqual(targetBefore);
  });
});
