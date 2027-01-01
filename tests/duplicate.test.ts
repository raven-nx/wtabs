import { describe, expect, it } from 'vitest';
import { planDuplicateGroup, planDuplicateTabs } from '../src/core/duplicate';
import { buildFlatOrder } from '../src/core/plan';
import { makeGroup, makeTab, NOW } from './helpers';

function sequentialIds(prefix: string): () => string {
  let n = 0;
  return () => `${prefix}${(n += 1)}`;
}

describe('ядро: дублирование записей и групп (M5-04)', () => {
  it('FR-DUP-1: копия вкладки встаёт сразу после оригинала, оригинал не изменён, custom независим', () => {
    const original = makeTab({
      id: 't1',
      sortKey: 'a0',
      title: 'Example',
      originalTitle: 'Example raw',
      titleCustomized: true,
      url: 'https://example.com/a',
      faviconUrl: 'https://example.com/favicon.ico',
      pinned: false,
      favorite: true,
      read: true,
      custom: { note: 'x', tags: ['a', 'b'], score: 5, flag: true, empty: null },
      createdAt: NOW,
      updatedAt: NOW,
    });
    const next = makeTab({ id: 't2', sortKey: 'a1' });
    const tabs = [original, next];
    const before = structuredClone(tabs);
    const now = NOW + 500;

    const copies = planDuplicateTabs(tabs, [], ['t1'], now, sequentialIds('copy-'));

    expect(copies).toHaveLength(1);
    const copy = copies[0]!;
    expect(copy.id).toBe('copy-1');
    expect(copy.id).not.toBe(original.id);
    expect(copy.sessionId).toBe(original.sessionId);
    expect(copy.groupId).toBeNull();
    expect(copy.url).toBe(original.url);
    expect(copy.title).toBe('Example');
    expect(copy.originalTitle).toBe('Example raw');
    expect(copy.titleCustomized).toBe(true);
    expect(copy.faviconUrl).toBe(original.faviconUrl);
    expect(copy.pinned).toBe(false);
    expect(copy.favorite).toBe(true);
    expect(copy.read).toBe(true);
    expect(copy.createdAt).toBe(now);
    expect(copy.updatedAt).toBe(now);
    expect(copy.sortKey > original.sortKey).toBe(true);
    expect(copy.sortKey < next.sortKey).toBe(true);
    expect(copy.custom).toEqual(original.custom);
    expect(copy.custom).not.toBe(original.custom);
    expect(copy.custom.tags).not.toBe(original.custom.tags);

    // Оригинал и соседи не изменены.
    expect(tabs).toEqual(before);

    // Мутация копии не затрагивает оригинал.
    (copy.custom.tags as string[]).push('c');
    copy.custom.extra = 'new';
    expect(original.custom.tags).toEqual(['a', 'b']);
    expect(original.custom).not.toHaveProperty('extra');

    // В плоском порядке копия сразу после оригинала.
    expect(buildFlatOrder([...tabs, copy], []).map((tab) => tab.id)).toEqual([
      't1',
      'copy-1',
      't2',
    ]);
  });

  it('FR-DUP-1: копия последней в контейнере встаёт после неё, пустой запрос — пусто', () => {
    const tabs = [
      makeTab({ id: 't1', sortKey: 'a0' }),
      makeTab({ id: 't2', sortKey: 'a1' }),
    ];
    const copies = planDuplicateTabs(tabs, [], ['t2'], NOW + 1, sequentialIds('c-'));
    expect(copies).toHaveLength(1);
    expect(copies[0]!.sortKey > 'a1').toBe(true);
    expect(buildFlatOrder([...tabs, ...copies], []).map((tab) => tab.id)).toEqual([
      't1',
      't2',
      'c-1',
    ]);
    expect(planDuplicateTabs(tabs, [], [], NOW)).toEqual([]);
    expect(planDuplicateTabs(tabs, [], ['unknown'], NOW)).toEqual([]);
  });

  it('FR-DUP-3: несколько выделенных вкладок — копии рядом с оригиналами в порядке отображения', () => {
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
    const tabsBefore = structuredClone(tabs);
    const groupsBefore = structuredClone(groups);

    // ID приходят в произвольном порядке — копии идут в порядке отображения.
    const copies = planDuplicateTabs(
      tabs,
      groups,
      ['c2', 'p1', 't1', 't2', 'c1'],
      NOW + 10,
      sequentialIds('d-'),
    );

    expect(copies.map((tab) => tab.id)).toEqual(['d-1', 'd-2', 'd-3', 'd-4', 'd-5']);
    expect(tabs).toEqual(tabsBefore);
    expect(groups).toEqual(groupsBefore);

    const flat = buildFlatOrder([...tabs, ...copies], groups);
    expect(flat.map((tab) => tab.id)).toEqual([
      'p1',
      'd-1',
      'p2',
      't1',
      'd-2',
      't2',
      'd-3',
      'c1',
      'd-4',
      'c2',
      'd-5',
      't3',
    ]);

    const byId = new Map(copies.map((tab) => [tab.id, tab]));
    // Закреплённая копия остаётся в закреплённой зоне без группы.
    expect(byId.get('d-1')).toMatchObject({ pinned: true, groupId: null });
    expect(byId.get('d-2')).toMatchObject({ pinned: false, groupId: null });
    expect(byId.get('d-3')).toMatchObject({ pinned: false, groupId: null });
    expect(byId.get('d-4')).toMatchObject({ pinned: false, groupId: 'g1' });
    expect(byId.get('d-5')).toMatchObject({ pinned: false, groupId: 'g1' });
    for (const copy of copies) {
      expect(copy.createdAt).toBe(NOW + 10);
      expect(copy.updatedAt).toBe(NOW + 10);
    }
  });

  it('FR-DUP-3: инвариант pinned → groupId = null соблюдается даже для битой записи', () => {
    const malformed = makeTab({ id: 'p1', sortKey: 'a0', pinned: true, groupId: 'g1' });
    const groups = [makeGroup({ id: 'g1', sortKey: 'a1' })];
    const copies = planDuplicateTabs([malformed], groups, ['p1'], NOW + 1, sequentialIds('d-'));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ pinned: true, groupId: null });
  });

  it('FR-DUP-2: копия группы с вкладками встаёт сразу после оригинала, вкладки в исходном порядке', () => {
    const tabs = [
      makeTab({ id: 'p1', sortKey: 'a0', pinned: true }),
      makeTab({ id: 't1', sortKey: 'a0' }),
      makeTab({ id: 't2', sortKey: 'a1' }),
      makeTab({
        id: 'c1',
        sortKey: 'a0',
        groupId: 'g1',
        favorite: true,
        custom: { tags: ['x'], note: 'c1' },
      }),
      makeTab({ id: 'c2', sortKey: 'a1', groupId: 'g1', read: true }),
      makeTab({ id: 't3', sortKey: 'a3' }),
      // Битая закреплённая запись с groupId не должна попасть в копию группы.
      makeTab({ id: 'bad', sortKey: 'a2', pinned: true, groupId: 'g1' }),
    ];
    const groups = [
      makeGroup({
        id: 'g1',
        name: 'Работа',
        color: 'green',
        collapsed: true,
        sortKey: 'a2',
      }),
    ];
    const tabsBefore = structuredClone(tabs);
    const groupsBefore = structuredClone(groups);
    const now = NOW + 20;

    const result = planDuplicateGroup(groups, tabs, 'g1', now, sequentialIds('dup-'));

    expect(result).not.toBeNull();
    const { group, tabs: copied } = result!;
    expect(group.id).toBe('dup-1');
    expect(group.name).toBe('Работа');
    expect(group.sessionId).toBe('s1');
    expect(group.color).toBe('green');
    expect(group.collapsed).toBe(true);
    expect(group.sortKey > 'a2').toBe(true);
    expect(group.sortKey < 'a3').toBe(true);
    expect(group.createdAt).toBe(now);
    expect(group.updatedAt).toBe(now);

    expect(copied.map((tab) => tab.id)).toEqual(['dup-2', 'dup-3']);
    expect(copied.map((tab) => tab.groupId)).toEqual(['dup-1', 'dup-1']);
    expect(copied[0]!.sortKey < copied[1]!.sortKey).toBe(true);
    expect(copied[0]).toMatchObject({
      sessionId: 's1',
      url: 'https://example.com/1',
      favorite: true,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    });
    expect(copied[1]).toMatchObject({ read: true, pinned: false, createdAt: now, updatedAt: now });
    expect(copied[0]!.custom).toEqual({ tags: ['x'], note: 'c1' });
    expect(copied[0]!.custom).not.toBe(tabs[3]!.custom);
    expect(copied[0]!.custom.tags).not.toBe(tabs[3]!.custom.tags);
    (copied[0]!.custom.tags as string[]).push('y');
    expect(tabs[3]!.custom.tags).toEqual(['x']);

    expect(tabs).toEqual(tabsBefore);
    expect(groups).toEqual(groupsBefore);

    const flat = buildFlatOrder([...tabs, ...copied], [...groups, group]);
    expect(flat.map((tab) => tab.id)).toEqual([
      'p1',
      'bad',
      't1',
      't2',
      'c1',
      'c2',
      'dup-2',
      'dup-3',
      't3',
    ]);
  });

  it('FR-DUP-2: пустая группа и группа в конце верхнего уровня, отсутствующая — null', () => {
    const tabs = [makeTab({ id: 'c1', sortKey: 'a0', groupId: 'g1' })];
    const groups = [
      makeGroup({ id: 'g1', name: 'Первая', sortKey: 'a0' }),
      makeGroup({ id: 'g2', name: 'Пустая', sortKey: 'a1' }),
      makeGroup({ id: 'g3', name: 'Последняя', sortKey: 'a2' }),
    ];

    const first = planDuplicateGroup(groups, tabs, 'g1', NOW + 1, sequentialIds('x-'));
    expect(first!.group.sortKey > 'a0' && first!.group.sortKey < 'a1').toBe(true);

    const empty = planDuplicateGroup(groups, tabs, 'g2', NOW + 1, sequentialIds('y-'));
    expect(empty).not.toBeNull();
    expect(empty!.group.name).toBe('Пустая');
    expect(empty!.tabs).toEqual([]);
    expect(empty!.group.sortKey > 'a1' && empty!.group.sortKey < 'a2').toBe(true);

    const last = planDuplicateGroup(groups, tabs, 'g3', NOW + 1, sequentialIds('z-'));
    expect(last!.group.sortKey > 'a2').toBe(true);

    expect(planDuplicateGroup(groups, tabs, 'nope', NOW)).toBeNull();
  });
});
