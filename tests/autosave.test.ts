import { describe, expect, it } from 'vitest';
import { planAutoSave } from '../src/core/autosave';
import type { AutoSaveInput } from '../src/core/autosave';
import { needsRebalance } from '../src/core/order';
import type { TabRecord } from '../src/core/types';
import { makeGroup, makeLive, makeLiveGroup, makeSession, makeTab, NOW } from './helpers';

function baseInput(overrides: Partial<AutoSaveInput> = {}): AutoSaveInput {
  return {
    session: makeSession(),
    tabs: [],
    groups: [],
    live: [],
    liveGroups: [],
    bindings: {},
    groupBindings: {},
    now: NOW + 1000,
    createId: (() => {
      let n = 0;
      return () => `new-${++n}`;
    })(),
    ...overrides,
  };
}

function expectInvariants(tabs: TabRecord[], groups: Array<{ id: string; sortKey: string }>): void {
  const groupIds = new Set(groups.map((g) => g.id));
  for (const t of tabs) {
    expect(t.sortKey.length).toBeGreaterThan(0);
    expect(t.title.length).toBeGreaterThan(0);
    if (t.pinned) expect(t.groupId).toBeNull();
    if (t.groupId !== null) expect(groupIds.has(t.groupId)).toBe(true);
  }
  for (const g of groups) expect(g.sortKey.length).toBeGreaterThan(0);

  const pinned = tabs.filter((t) => t.pinned);
  const topTabs = tabs.filter((t) => !t.pinned && t.groupId === null);
  expect(needsRebalance(pinned)).toBe(false);
  expect(needsRebalance([...topTabs, ...groups])).toBe(false);
  for (const g of groups) {
    expect(needsRebalance(tabs.filter((t) => !t.pinned && t.groupId === g.id))).toBe(false);
  }
}

describe('planAutoSave (M5-07, FR-AUTO-2)', () => {
  it('добавляет новые live-вкладки и создаёт группу из браузера', () => {
    const result = planAutoSave(
      baseInput({
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://one.test', title: 'One' }),
          makeLive({ nativeId: 2, index: 1, url: 'https://two.test', title: 'Two', nativeGroupId: 100 }),
        ],
        liveGroups: [makeLiveGroup({ nativeId: 100, title: 'Работа', color: 'blue' })],
      }),
    );

    expect(result.changed).toBe(true);
    expect(result.added).toHaveLength(2);
    expect(result.updated).toHaveLength(0);
    expect(result.missing).toHaveLength(0);
    expect(result.missingTrashBatch).toBeNull();
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ name: 'Работа', color: 'blue', sessionId: 's1' });
    const byUrl = new Map(result.tabs.map((t) => [t.url, t]));
    expect(byUrl.get('https://one.test')?.groupId).toBeNull();
    expect(byUrl.get('https://two.test')?.groupId).toBe(result.groups[0]!.id);
    expect(result.session.lastCapturedAt).toBe(NOW + 1000);
    expect(result.session.updatedAt).toBe(NOW + 1000);
    expectInvariants(result.tabs, result.groups);
  });

  it('обновляет существующие записи как Pull, сохраняя пользовательские поля', () => {
    const existing = makeTab({
      id: 'r1',
      url: 'https://old.test',
      title: 'Моё имя',
      originalTitle: 'Old',
      titleCustomized: true,
      favorite: true,
      read: true,
      custom: { note: 'важно', tags: ['a'] },
      createdAt: 100,
    });
    const result = planAutoSave(
      baseInput({
        tabs: [existing],
        bindings: { r1: 5 },
        live: [
          makeLive({
            nativeId: 5,
            url: 'https://new.test/',
            title: 'New title',
            faviconUrl: 'https://new.test/favicon.ico',
          }),
        ],
      }),
    );

    expect(result.changed).toBe(true);
    expect(result.added).toHaveLength(0);
    expect(result.updated.map((t) => t.id)).toEqual(['r1']);
    const rec = result.tabs.find((t) => t.id === 'r1')!;
    expect(rec.url).toBe('https://new.test/');
    expect(rec.originalTitle).toBe('New title');
    expect(rec.title).toBe('Моё имя');
    expect(rec.titleCustomized).toBe(true);
    expect(rec.favorite).toBe(true);
    expect(rec.read).toBe(true);
    expect(rec.custom).toEqual({ note: 'важно', tags: ['a'] });
    expect(rec.createdAt).toBe(100);
    expect(rec.updatedAt).toBe(NOW + 1000);
    expect(rec.faviconUrl).toBe('https://new.test/favicon.ico');
    expect(result.bindings).toEqual({ r1: 5 });
  });

  it('переносит порядок live-вкладок и сохраняет уникальность sortKey в контейнерах (§3.4)', () => {
    const t1 = makeTab({ id: 't1', url: 'https://1.test', sortKey: 'a0' });
    const t2 = makeTab({ id: 't2', url: 'https://2.test', sortKey: 'a1' });
    const t3 = makeTab({ id: 't3', url: 'https://3.test', sortKey: 'a2' });
    const result = planAutoSave(
      baseInput({
        tabs: [t1, t2, t3],
        bindings: { t1: 1, t2: 2, t3: 3 },
        live: [
          makeLive({ nativeId: 3, index: 0, url: 'https://3.test' }),
          makeLive({ nativeId: 1, index: 1, url: 'https://1.test' }),
          makeLive({ nativeId: 2, index: 2, url: 'https://2.test' }),
        ],
      }),
    );

    expect(result.changed).toBe(true);
    expect(result.added).toHaveLength(0);
    expect(result.updated).toHaveLength(0);
    const byId = new Map(result.tabs.map((t) => [t.id, t]));
    expect(byId.get('t3')!.sortKey < byId.get('t1')!.sortKey).toBe(true);
    expect(byId.get('t1')!.sortKey < byId.get('t2')!.sortKey).toBe(true);
    expect(byId.get('t1')!.updatedAt).toBe(NOW);
    expectInvariants(result.tabs, result.groups);

    const second = planAutoSave(
      baseInput({
        tabs: result.tabs,
        groups: result.groups,
        bindings: result.bindings,
        groupBindings: result.groupBindings,
        session: result.session,
        now: NOW + 5000,
        live: [
          makeLive({ nativeId: 3, index: 0, url: 'https://3.test' }),
          makeLive({ nativeId: 1, index: 1, url: 'https://1.test' }),
          makeLive({ nativeId: 2, index: 2, url: 'https://2.test' }),
        ],
      }),
    );
    expect(second.changed).toBe(false);
  });

  it('соблюдает инварианты pinned → groupId = null и существование группы', () => {
    const badPinned = makeTab({
      id: 'p',
      url: 'https://p.test',
      pinned: true,
      groupId: 'g1',
      sortKey: 'a0',
    });
    const orphanGroupRef = makeTab({
      id: 'm',
      url: 'https://m.test',
      groupId: 'missing-group',
      sortKey: 'a1',
    });
    const group = makeGroup({ id: 'g1', sortKey: 'a2' });
    const result = planAutoSave(
      baseInput({
        tabs: [badPinned, orphanGroupRef],
        groups: [group],
        live: [
          makeLive({ nativeId: 1, index: 0, url: 'https://p.test', pinned: true, nativeGroupId: 100 }),
        ],
        liveGroups: [makeLiveGroup({ nativeId: 100, title: 'Группа' })],
      }),
    );

    const p = result.tabs.find((t) => t.id === 'p')!;
    const m = result.tabs.find((t) => t.id === 'm')!;
    expect(p.groupId).toBeNull();
    expect(m.groupId).toBeNull();
    expectInvariants(result.tabs, result.groups);
  });

  it('не считывает live-вкладки из ignoredNativeIds (сироты)', () => {
    const orphanTab = makeTab({ id: 'o1', url: 'https://orphan.test', sortKey: 'a0' });
    const result = planAutoSave(
      baseInput({
        tabs: [orphanTab],
        live: [
          makeLive({ nativeId: 77, index: 0, url: 'https://orphan.test', title: 'Orphan live' }),
          makeLive({ nativeId: 88, index: 1, url: 'https://new.test', title: 'New' }),
        ],
        ignoredNativeIds: new Set([77]),
      }),
    );

    expect(result.tabs).toHaveLength(2);
    expect(result.added.map((t) => t.url)).toEqual(['https://new.test']);
    expect(result.missing.map((t) => t.id)).toEqual(['o1']);
    expect(Object.values(result.bindings)).toEqual([88]);
  });

  it('выявляет отсутствующие записи и формирует пакет корзины «Удалены автосохранением»', () => {
    const missing = makeTab({
      id: 'm1',
      url: 'https://gone.test',
      title: 'Gone',
      originalTitle: 'Gone',
      sortKey: 'a1',
    });
    const present = makeTab({
      id: 'p1',
      url: 'https://stay.test',
      title: 'Stay',
      originalTitle: 'Stay',
      sortKey: 'a0',
    });
    const result = planAutoSave(
      baseInput({
        tabs: [present, missing],
        bindings: { p1: 1, m1: 2 },
        live: [makeLive({ nativeId: 1, url: 'https://stay.test', title: 'Stay' })],
        now: NOW + 500,
      }),
    );

    expect(result.missing.map((t) => t.id)).toEqual(['m1']);
    expect(result.missingTrashBatch).not.toBeNull();
    expect(result.missingTrashBatch?.label).toBe('Удалены автосохранением (1 вкладка)');
    expect(result.missingTrashBatch?.originSessionId).toBe('s1');
    expect(result.missingTrashBatch?.originSessionName).toBe('Основная');
    expect(result.missingTrashBatch?.groups).toEqual([]);
    expect(result.missingTrashBatch?.tabs.map((t) => t.id)).toEqual(['m1']);
    // Отсутствующая запись остаётся в плане (удаление/оставление решает сервис по политике);
    // содержимое и порядок уже синхронизированы, поэтому в БД менять нечего (changed=false).
    expect(result.tabs.some((t) => t.id === 'm1')).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.session.updatedAt).toBe(NOW);
  });

  it('склоняет подпись пакета корзины для 2 и 5 отсутствующих вкладок', () => {
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        makeTab({ id: `m${i}`, url: `https://gone${i}.test`, sortKey: `a${i}` }),
      );
    const two = planAutoSave(baseInput({ tabs: mk(2), now: NOW + 10 }));
    const five = planAutoSave(baseInput({ tabs: mk(5), now: NOW + 20 }));
    expect(two.missingTrashBatch?.label).toBe('Удалены автосохранением (2 вкладки)');
    expect(five.missingTrashBatch?.label).toBe('Удалены автосохранением (5 вкладок)');
  });

  it('идемпотентен: повторный запуск после реальных изменений — no-op', () => {
    const tab = makeTab({
      id: 't1',
      url: 'https://same.test',
      title: 'Old title',
      originalTitle: 'Old title',
      sortKey: 'x7',
    });
    const group = makeGroup({ id: 'g1', name: 'Old group', color: 'blue', sortKey: 'z9' });
    const tabInGroup = makeTab({
      id: 't2',
      url: 'https://g.test',
      title: 'G',
      originalTitle: 'G',
      sortKey: 'q1',
      groupId: 'g1',
    });
    const live = [
      makeLive({ nativeId: 2, index: 0, url: 'https://g.test', title: 'G', nativeGroupId: 10 }),
      makeLive({ nativeId: 1, index: 1, url: 'https://same.test', title: 'Same' }),
      makeLive({ nativeId: 3, index: 2, url: 'https://extra.test', title: 'Extra', nativeGroupId: 11 }),
    ];
    const liveGroups = [
      makeLiveGroup({ nativeId: 10, title: 'Work', color: 'blue' }),
      makeLiveGroup({ nativeId: 11, title: 'Новая', color: 'red' }),
    ];
    const first = planAutoSave(
      baseInput({
        tabs: [tab, tabInGroup],
        groups: [group],
        bindings: { t1: 1, t2: 2 },
        groupBindings: { g1: 10 },
        live,
        liveGroups,
      }),
    );
    expect(first.changed).toBe(true);
    expect(first.added).toHaveLength(1);
    expect(first.groups).toHaveLength(2);
    expectInvariants(first.tabs, first.groups);

    const second = planAutoSave({
      session: first.session,
      tabs: first.tabs,
      groups: first.groups,
      live,
      liveGroups,
      bindings: first.bindings,
      groupBindings: first.groupBindings,
      now: NOW + 9000,
      createId: () => {
        throw new Error('createId не должен вызываться при повторном no-op запуске');
      },
    });

    expect(second.changed).toBe(false);
    expect(second.added).toHaveLength(0);
    expect(second.updated).toHaveLength(0);
    expect(second.missing).toHaveLength(0);
    expect(second.tabs).toEqual(first.tabs);
    expect(second.groups).toEqual(first.groups);
    expect(second.session.updatedAt).toBe(first.session.updatedAt);
    expect(second.session.lastCapturedAt).toBe(first.session.lastCapturedAt);
  });

  it('пустые группы остаются после исчезновения всех их вкладок из браузера', () => {
    const group = makeGroup({ id: 'g1', name: 'Пустеющая', sortKey: 'a0' });
    const inGroup = makeTab({
      id: 't1',
      url: 'https://gone.test',
      title: 'Gone',
      groupId: 'g1',
      sortKey: 'a0',
    });
    const result = planAutoSave(
      baseInput({
        tabs: [inGroup],
        groups: [group],
        bindings: { t1: 1 },
        groupBindings: { g1: 10 },
        live: [],
        liveGroups: [],
      }),
    );

    expect(result.groups.some((g) => g.id === 'g1')).toBe(true);
    expect(result.missing.map((t) => t.id)).toEqual(['t1']);
    expect(result.groups.find((g) => g.id === 'g1')?.name).toBe('Пустеющая');
    expect(result.groups[0]!.sortKey.length).toBeGreaterThan(0);
    expectInvariants(result.tabs, result.groups);
  });

  it('не мутирует исходные данные (включая custom)', () => {
    const tab = makeTab({
      id: 't1',
      url: 'https://old.test',
      title: 'Old',
      originalTitle: 'Old',
      custom: { note: 'orig' },
      sortKey: 'a0',
    });
    const input = baseInput({
      tabs: [tab],
      bindings: { t1: 1 },
      live: [makeLive({ nativeId: 1, url: 'https://new.test', title: 'New' })],
    });
    const before = structuredClone({ tabs: input.tabs, live: input.live, bindings: input.bindings });
    const result = planAutoSave(input);
    expect(input.tabs).toEqual(before.tabs);
    expect(input.live).toEqual(before.live);
    expect(input.bindings).toEqual(before.bindings);
    result.tabs[0]!.custom.note = 'mutated';
    expect(tab.custom.note).toBe('orig');
  });
});
