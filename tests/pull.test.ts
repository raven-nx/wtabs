import { describe, expect, it } from 'vitest';
import { pullSession } from '../src/core/pull';
import type { PullInput } from '../src/core/pull';
import { makeGroup, makeLive, makeLiveGroup, makeSession, makeTab, NOW } from './helpers';

function baseInput(overrides: Partial<PullInput> = {}): PullInput {
  return {
    session: makeSession(),
    tabs: [],
    groups: [],
    live: [],
    liveGroups: [],
    bindings: {},
    groupBindings: {},
    now: NOW + 1000,
    ...overrides,
  };
}

describe('pullSession', () => {
  it('добавляет новые live-вкладки и создаёт группы', () => {
    const result = pullSession(
      baseInput({
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://one.test', title: 'One' }),
          makeLive({ nativeId: 2, index: 1, url: 'https://two.test', title: 'Two', nativeGroupId: 100 }),
          makeLive({ nativeId: 3, index: 2, url: 'https://three.test', title: 'Three', nativeGroupId: 100 }),
        ],
        liveGroups: [makeLiveGroup({ nativeId: 100, title: 'Работа', color: 'blue' })],
      }),
    );

    expect(result.report).toMatchObject({ added: 3, updated: 0, liveCount: 3, missingCount: 0, groupsCreated: 1 });
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.name).toBe('Работа');
    expect(group.color).toBe('blue');

    const byUrl = new Map(result.tabs.map((t) => [t.url, t]));
    expect(byUrl.get('https://one.test')!.groupId).toBeNull();
    expect(byUrl.get('https://two.test')!.groupId).toBe(group.id);
    expect(byUrl.get('https://three.test')!.groupId).toBe(group.id);
    expect(byUrl.get('https://two.test')!.sortKey < byUrl.get('https://three.test')!.sortKey).toBe(true);

    expect(Object.values(result.bindings).sort()).toEqual([1, 2, 3]);
    expect(result.groupBindings[group.id]).toBe(100);
    expect(result.session.lastCapturedAt).toBe(NOW + 1000);
  });

  it('обновляет сопоставленные записи, сохраняя пользовательские данные', () => {
    const existing = makeTab({
      id: 'r1',
      url: 'https://old.test',
      title: 'Моё название',
      originalTitle: 'Old',
      titleCustomized: true,
      favorite: true,
      read: true,
      custom: { f1: 'заметка' },
      createdAt: 100,
    });
    const result = pullSession(
      baseInput({
        tabs: [existing],
        bindings: { r1: 5 },
        live: [makeLive({ nativeId: 5, url: 'https://new.test/', title: 'New title', faviconUrl: 'https://new.test/favicon.ico' })],
      }),
    );
    expect(result.report).toMatchObject({ added: 0, updated: 1, liveCount: 1, missingCount: 0 });
    const rec = result.tabs.find((t) => t.id === 'r1')!;
    expect(rec.url).toBe('https://new.test/');
    expect(rec.originalTitle).toBe('New title');
    expect(rec.title).toBe('Моё название');
    expect(rec.titleCustomized).toBe(true);
    expect(rec.favorite).toBe(true);
    expect(rec.read).toBe(true);
    expect(rec.custom).toEqual({ f1: 'заметка' });
    expect(rec.createdAt).toBe(100);
    expect(rec.faviconUrl).toBe('https://new.test/favicon.ico');
    expect(result.bindings).toEqual({ r1: 5 });
  });

  it('у не кастомизированной записи обновляет название', () => {
    const existing = makeTab({ id: 'r1', title: 'Старое', originalTitle: 'Старое' });
    const result = pullSession(
      baseInput({
        tabs: [existing],
        bindings: { r1: 1 },
        live: [makeLive({ nativeId: 1, title: 'Новое' })],
      }),
    );
    const rec = result.tabs[0]!;
    expect(rec.title).toBe('Новое');
    expect(rec.originalTitle).toBe('Новое');
    expect(rec.titleCustomized).toBe(false);
  });

  it('оставляет отсутствующие записи и ставит их после live-элементов', () => {
    const tabs = [
      makeTab({ id: 'missB', url: 'https://miss-b.test', sortKey: 'a1', pinned: true }),
      makeTab({ id: 'missA', url: 'https://miss-a.test', sortKey: 'a0', pinned: true }),
      makeTab({ id: 'liveTop', url: 'https://live.test', sortKey: 'a0' }),
      makeTab({ id: 'missTop', url: 'https://miss-top.test', sortKey: 'a0' }),
    ];
    const result = pullSession(
      baseInput({
        tabs,
        live: [makeLive({ nativeId: 9, url: 'https://live.test', pinned: true })],
        bindings: {},
      }),
    );
    expect(result.report).toMatchObject({ added: 0, liveCount: 1, missingCount: 3 });
    expect(result.tabs).toHaveLength(4);
    const byId = new Map(result.tabs.map((t) => [t.id, t]));
    const live = result.tabs.find((t) => t.url === 'https://live.test')!;
    expect(live.pinned).toBe(true);
    // Закреплённые: live-закреплённая, затем отсутствующие по старому порядку.
    expect(live.sortKey < byId.get('missA')!.sortKey).toBe(true);
    expect(byId.get('missA')!.sortKey < byId.get('missB')!.sortKey).toBe(true);
    // Верхний уровень: отсутствующая запись получает ключ (не теряется).
    expect(byId.get('missTop')!.pinned).toBe(false);
    expect(byId.get('missTop')!.sortKey.length).toBeGreaterThan(0);
  });

  it('игнорирует orphan-вкладки (ignoredNativeIds)', () => {
    const result = pullSession(
      baseInput({
        live: [
          makeLive({ nativeId: 1, url: 'https://orphan.test' }),
          makeLive({ nativeId: 2, index: 1, url: 'https://real.test' }),
        ],
        ignoredNativeIds: new Set([1]),
      }),
    );
    expect(result.tabs.map((t) => t.url)).toEqual(['https://real.test']);
    expect(result.report).toMatchObject({ added: 1, liveCount: 1 });
  });

  it('снимает привязку к группе, если вкладку убрали из нативной группы, и обновляет привязанную группу', () => {
    const group = makeGroup({ id: 'g1', name: 'Старое имя', color: 'blue' });
    const inGroup = makeTab({ id: 'r1', url: 'https://in.test', groupId: 'g1', sortKey: 'a0' });
    const leftGroup = makeTab({ id: 'r2', url: 'https://out.test', groupId: 'g1', sortKey: 'a1' });
    const result = pullSession(
      baseInput({
        tabs: [inGroup, leftGroup],
        groups: [group],
        bindings: { r1: 1, r2: 2 },
        groupBindings: { g1: 100 },
        live: [
          makeLive({ nativeId: 1, url: 'https://in.test', nativeGroupId: 100 }),
          makeLive({ nativeId: 2, index: 1, url: 'https://out.test', nativeGroupId: null }),
        ],
        liveGroups: [makeLiveGroup({ nativeId: 100, title: 'Новое имя', color: 'red', collapsed: true })],
      }),
    );
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ id: 'g1', name: 'Новое имя', color: 'red', collapsed: true });
    const byId = new Map(result.tabs.map((t) => [t.id, t]));
    expect(byId.get('r1')!.groupId).toBe('g1');
    expect(byId.get('r2')!.groupId).toBeNull();
    expect(result.groupBindings).toEqual({ g1: 100 });
  });

  it('не сохраняет закреплённую запись в группе (инвариант pinned → groupId = null)', () => {
    const result = pullSession(
      baseInput({
        tabs: [makeTab({ id: 'r1', url: 'https://a.test', groupId: 'g1' })],
        groups: [makeGroup({ id: 'g1' })],
        bindings: { r1: 1 },
        live: [makeLive({ nativeId: 1, url: 'https://a.test', pinned: true, nativeGroupId: 100 })],
        liveGroups: [makeLiveGroup({ nativeId: 100 })],
      }),
    );
    const rec = result.tabs.find((t) => t.id === 'r1')!;
    expect(rec.pinned).toBe(true);
    expect(rec.groupId).toBeNull();
  });

  it('повторный Pull без изменений идемпотентен (added = 0, updated = 0)', () => {
    const first = pullSession(
      baseInput({
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://one.test', title: 'One' }),
          makeLive({ nativeId: 2, index: 1, url: 'https://two.test', title: 'Two' }),
        ],
      }),
    );
    const second = pullSession(
      baseInput({
        tabs: first.tabs,
        groups: first.groups,
        bindings: first.bindings,
        groupBindings: first.groupBindings,
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://one.test', title: 'One' }),
          makeLive({ nativeId: 2, index: 1, url: 'https://two.test', title: 'Two' }),
        ],
        now: NOW + 5000,
      }),
    );
    expect(second.report).toMatchObject({ added: 0, updated: 0 });
    expect(second.tabs.map((t) => t.url)).toEqual(['https://one.test', 'https://two.test']);
  });

  it('для пустого title подставляет запасное название', () => {
    const result = pullSession(
      baseInput({ live: [makeLive({ nativeId: 1, url: 'https://example.com/page', title: '' })] }),
    );
    expect(result.tabs[0]!.title).toBe('example.com');
  });

  it('переиспользует существующую группу при потерянных привязках (перезапуск браузера)', () => {
    const group = makeGroup({ id: 'g1', name: 'Работа', color: 'blue', sortKey: 'a1' });
    const r1 = makeTab({ id: 'r1', url: 'https://one.test', groupId: 'g1', sortKey: 'a0' });
    const r2 = makeTab({ id: 'r2', url: 'https://two.test', groupId: 'g1', sortKey: 'a1' });
    const result = pullSession(
      baseInput({
        tabs: [r1, r2],
        groups: [group],
        bindings: {},
        groupBindings: {},
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://one.test', nativeGroupId: 200 }),
          makeLive({ nativeId: 2, index: 1, url: 'https://two.test', nativeGroupId: 200 }),
        ],
        liveGroups: [makeLiveGroup({ nativeId: 200, title: 'Работа', color: 'blue' })],
      }),
    );
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ id: 'g1', name: 'Работа' });
    expect(result.report.groupsCreated).toBe(0);
    expect(result.groupBindings).toEqual({ g1: 200 });
    const byId = new Map(result.tabs.map((t) => [t.id, t]));
    expect(byId.get('r1')!.groupId).toBe('g1');
    expect(byId.get('r2')!.groupId).toBe('g1');
  });

  it('при выборе существующей группы по вкладкам не путает её с пустым дублем по имени', () => {
    const emptyDup = makeGroup({ id: 'g-empty', name: 'Работа', sortKey: 'a0' });
    const real = makeGroup({ id: 'g-real', name: 'Работа', sortKey: 'a1' });
    const r1 = makeTab({ id: 'r1', url: 'https://one.test', groupId: 'g-real', sortKey: 'a0' });
    const result = pullSession(
      baseInput({
        tabs: [r1],
        groups: [emptyDup, real],
        bindings: {},
        groupBindings: {},
        live: [makeLive({ nativeId: 1, url: 'https://one.test', nativeGroupId: 200 })],
        liveGroups: [makeLiveGroup({ nativeId: 200, title: 'Работа' })],
      }),
    );
    expect(result.groups.map((g) => g.id).sort()).toEqual(['g-empty', 'g-real']);
    expect(result.groupBindings).toEqual({ 'g-real': 200 });
    expect(result.report.groupsCreated).toBe(0);
    expect(result.tabs.find((t) => t.id === 'r1')!.groupId).toBe('g-real');
  });

  it('переиспользует существующую группу по названию, если вкладки не сопоставились', () => {
    const group = makeGroup({ id: 'g1', name: 'Работа', sortKey: 'a0' });
    const old = makeTab({ id: 'r-old', url: 'https://old.test', groupId: 'g1', sortKey: 'a0' });
    const result = pullSession(
      baseInput({
        tabs: [old],
        groups: [group],
        bindings: {},
        groupBindings: {},
        live: [makeLive({ nativeId: 5, url: 'https://new.test', title: 'New', nativeGroupId: 200 })],
        liveGroups: [makeLiveGroup({ nativeId: 200, title: ' работа ', color: 'red' })],
      }),
    );
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ id: 'g1', name: 'работа', color: 'red' });
    expect(result.report.groupsCreated).toBe(0);
    expect(result.groupBindings).toEqual({ g1: 200 });
    const added = result.tabs.find((t) => t.url === 'https://new.test')!;
    expect(added.groupId).toBe('g1');
    expect(result.tabs.find((t) => t.id === 'r-old')!.groupId).toBe('g1');
  });

  it('не привязывает одну существующую группу к двум live-группам', () => {
    const group = makeGroup({ id: 'g1', name: 'Работа', sortKey: 'a0' });
    const r1 = makeTab({ id: 'r1', url: 'https://one.test', groupId: 'g1', sortKey: 'a0' });
    const result = pullSession(
      baseInput({
        tabs: [r1],
        groups: [group],
        bindings: {},
        groupBindings: {},
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://one.test', nativeGroupId: 200 }),
          makeLive({ nativeId: 2, index: 1, url: 'https://two.test', nativeGroupId: 201 }),
        ],
        liveGroups: [
          makeLiveGroup({ nativeId: 200, title: 'Работа' }),
          makeLiveGroup({ nativeId: 201, title: 'Работа' }),
        ],
      }),
    );
    expect(result.groups).toHaveLength(2);
    expect(result.report.groupsCreated).toBe(1);
    expect(result.groupBindings.g1).toBe(200);
    const created = result.groups.find((g) => g.id !== 'g1')!;
    expect(result.groupBindings[created.id]).toBe(201);
    const byUrl = new Map(result.tabs.map((t) => [t.url, t]));
    expect(byUrl.get('https://one.test')!.groupId).toBe('g1');
    expect(byUrl.get('https://two.test')!.groupId).toBe(created.id);
  });
});
