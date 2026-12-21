import { describe, expect, it } from 'vitest';
import { createDefaultView } from '../src/core/fields';
import { buildPaneModel } from '../src/ui/derive';
import { makeGroup, makeTab } from './helpers';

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
