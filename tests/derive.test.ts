import { describe, expect, it } from 'vitest';
import { createDefaultView } from '../src/core/fields';
import { searchTabsAcrossSessions } from '../src/core/search';
import { buildPopupModel, buildSearchPopupModel, buildPaneModel, defaultCollapsedGroupIds } from '../src/ui/derive';
import { makeGroup, makeSession, makeTab } from './helpers';

function fixture() {
  const tabs = [
    makeTab({ id: 'p2', sortKey: 'a1', pinned: true, title: 'Pinned Two' }),
    makeTab({ id: 'p1', sortKey: 'a0', pinned: true, title: 'Pinned One' }),
    makeTab({ id: 't2', sortKey: 'a2', title: 'Top Two' }),
    makeTab({ id: 't1', sortKey: 'a0', title: 'Top One' }),
    makeTab({ id: 'c1', sortKey: 'a0', groupId: 'g1', title: 'In Group' }),
  ];
  const groups = [
    makeGroup({ id: 'g2', sortKey: 'a3', name: 'Позже' }),
    makeGroup({ id: 'g1', sortKey: 'a1', name: 'Раньше' }),
  ];
  return { tabs, groups, fields: [], missingIds: [] };
}

describe('buildPaneModel', () => {
  it('разделяет закреплённые и верхний уровень отступом-разделителем', () => {
    const snap = fixture();
    const model = buildPaneModel(snap, '');
    const kinds = model.items.map((item) => item.kind);
    expect(kinds).toEqual([
      'section',
      'tab',
      'tab',
      'pinned-gap',
      'tab',
      'group',
      'tab',
      'tab',
      'group',
      'group-empty',
    ]);
    expect(model.visibleIds).toEqual(['p1', 'p2', 't1', 'c1', 't2']);
    expect(model.pinnedCount).toBe(2);
    expect(model.shown).toBe(5);
  });

  it('порядок групп соответствует sortKey', () => {
    const snap = fixture();
    const model = buildPaneModel(snap, '');
    const groupItems = model.items.filter((item) => item.kind === 'group');
    expect(groupItems.map((item) => (item.kind === 'group' ? item.group.id : ''))).toEqual(['g1', 'g2']);
  });

  it('сворачивает секцию закреплённых: записи скрыты, разделитель остаётся', () => {
    const snap = fixture();
    const model = buildPaneModel(snap, '', { pinnedCollapsed: true });
    const section = model.items[0];
    expect(section).toMatchObject({ kind: 'section', count: 2, collapsed: true });
    expect(model.items.map((item) => item.kind)).toEqual([
      'section',
      'pinned-gap',
      'tab',
      'group',
      'tab',
      'tab',
      'group',
      'group-empty',
    ]);
    expect(model.visibleIds).toEqual(['t1', 'c1', 't2']);
    expect(model.shown).toBe(3);
  });

  it('поиск разворачивает закреплённые и скрывает разделитель без результатов ниже', () => {
    const snap = fixture();
    const model = buildPaneModel(snap, 'pinned', { pinnedCollapsed: true });
    expect(model.items[0]).toMatchObject({ kind: 'section', collapsed: false });
    expect(model.items.map((item) => item.kind)).toEqual(['section', 'tab', 'tab']);
    expect(model.visibleIds).toEqual(['p1', 'p2']);
    expect(model.hasQuery).toBe(true);
  });

  it('не добавляет разделитель, если ниже закреплённых ничего нет', () => {
    const snap = {
      tabs: [makeTab({ id: 'p1', pinned: true })],
      groups: [],
      fields: [],
      missingIds: [],
    };
    const model = buildPaneModel(snap, '');
    expect(model.items.map((item) => item.kind)).toEqual(['section', 'tab']);
  });

  it('по умолчанию секция закреплённых развёрнута', () => {
    expect(createDefaultView().pinnedCollapsed).toBe(false);
  });
});

describe('buildPopupModel (M5-03)', () => {
  const fixture = () => {
    const tabs = [
      makeTab({ id: 'p2', sortKey: 'a1', pinned: true, title: 'Pinned Two' }),
      makeTab({ id: 'p1', sortKey: 'a0', pinned: true, title: 'Pinned One' }),
      makeTab({ id: 't2', sortKey: 'a2', title: 'Top Two' }),
      makeTab({ id: 't1', sortKey: 'a0', title: 'Top One', url: 'https://github.com/x' }),
      makeTab({ id: 'c1', sortKey: 'a0', groupId: 'g1', title: 'In Group' }),
    ];
    const groups = [
      makeGroup({ id: 'g2', sortKey: 'a3', name: 'Позже' }),
      makeGroup({ id: 'g1', sortKey: 'a1', name: 'Раньше' }),
    ];
    return { tabs, groups };
  };

  it('строит закреплённую секцию и верхний уровень в порядке sortKey', () => {
    const { tabs, groups } = fixture();
    const model = buildPopupModel(tabs, groups);
    expect(model.blocks.map((block) => block.kind)).toEqual(['pinned', 'tab', 'group', 'tab', 'group']);
    expect(model.blocks[0]).toMatchObject({ key: 'pinned', count: 2 });
    expect(model.blocks[0]?.rows.map((row) => row.tab.id)).toEqual(['p1', 'p2']);
    expect(model.blocks[1]?.rows[0]?.tab.id).toBe('t1');
    expect(model.blocks[1]?.rows[0]?.group).toBeNull();

    const g1 = model.blocks.find((block) => block.kind === 'group' && block.key === 'group:g1');
    expect(g1?.rows.map((row) => row.tab.id)).toEqual(['c1']);
    expect(g1?.rows[0]?.group?.id).toBe('g1');

    const g2 = model.blocks.find((block) => block.kind === 'group' && block.key === 'group:g2');
    expect(g2?.count).toBe(0);
    expect(g2?.rows).toEqual([]);

    const custom = buildPopupModel(tabs, groups, { pinnedLabel: 'Закреплённые (кастом)' });
    expect(custom.blocks[0]?.label).toBe('Закреплённые (кастом)');
  });

  it('сворачивает группу и помечает вкладки, открытые в браузере', () => {
    const { tabs, groups } = fixture();

    const collapsed = buildPopupModel(tabs, groups, { collapsedGroupIds: new Set(['g1']) });
    const collapsedG1 = collapsed.blocks.find((block) => block.key === 'group:g1');
    expect(collapsedG1?.collapsed).toBe(true);
    expect(collapsedG1?.rows).toEqual([]);

    const open = buildPopupModel(tabs, groups, { openInBrowser: new Set(['https://github.com/x']) });
    const t1 = open.blocks.find((block) => block.key === 'tab:t1');
    expect(t1?.rows[0]?.openInBrowser).toBe(true);
  });
});

describe('defaultCollapsedGroupIds (попап: группы свёрнуты по умолчанию)', () => {
  it('сворачивает все группы, кроме явно развёрнутых', () => {
    const groups = [makeGroup({ id: 'g1', name: 'Работа' }), makeGroup({ id: 'g2', name: 'Личное' })];
    expect([...defaultCollapsedGroupIds(groups)]).toEqual(['g1', 'g2']);
    expect([...defaultCollapsedGroupIds(groups, new Set(['g2']))]).toEqual(['g1']);
    expect([...defaultCollapsedGroupIds([])]).toEqual([]);
  });
});

describe('buildSearchPopupModel (M5-03)', () => {
  it('строит плоский список результатов с сессией, группой и индикатором браузера', () => {
    const sessions = [
      makeSession({ id: 's1', name: 'Основная', sortKey: 'a0' }),
      makeSession({ id: 's2', name: 'Работа', sortKey: 'a1' }),
    ];
    const groups = [
      makeGroup({ id: 'g1', sessionId: 's1', name: 'Документация', sortKey: 'a0' }),
      makeGroup({ id: 'g2', sessionId: 's2', name: 'Гитхаб', sortKey: 'a0' }),
    ];
    const tabs = [
      makeTab({ id: 't1', sessionId: 's1', title: 'GitHub — WTabs', url: 'https://github.com/x', sortKey: 'a0' }),
      makeTab({ id: 't2', sessionId: 's2', groupId: 'g2', title: 'Issues', url: 'https://gitlab.com/y', sortKey: 'a0' }),
    ];
    const results = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'git' });
    const model = buildSearchPopupModel(results, new Set(['https://gitlab.com/y']));

    expect(model.blocks.map((block) => block.kind)).toEqual(['tab', 'tab']);
    const first = model.blocks[0]?.rows[0];
    const second = model.blocks[1]?.rows[0];
    expect(first?.session?.id).toBe('s1');
    expect(first?.group).toBeNull();
    expect(second?.session?.id).toBe('s2');
    expect(second?.group?.id).toBe('g2');
    expect(second?.openInBrowser).toBe(true);
  });
});
