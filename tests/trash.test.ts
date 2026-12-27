import { describe, expect, it } from 'vitest';
import {
  planTrashCleanup,
  tombstonesForBatch,
  TRASH_DAY_MS,
  TRASH_MAX_AGE_DAYS,
  TRASH_MAX_BATCHES,
} from '../src/core/trash';
import type { TrashBatch } from '../src/core/types';
import { makeGroup, makeTab, NOW } from './helpers';

function makeBatch(overrides: Partial<TrashBatch> = {}): TrashBatch {
  const id = overrides.id ?? 'b1';
  return {
    id,
    createdAt: NOW,
    label: `Пакет ${id}`,
    originSessionId: 's1',
    originSessionName: 'Основная',
    groups: [],
    tabs: [],
    ...overrides,
  };
}

describe('trash: константы и пустая корзина', () => {
  it('экспортирует лимиты OPT-03', () => {
    expect(TRASH_MAX_AGE_DAYS).toBe(30);
    expect(TRASH_MAX_BATCHES).toBe(50);
    expect(TRASH_DAY_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('пустая корзина даёт пустые keep/removed/tombstones', () => {
    const plan = planTrashCleanup([], NOW);
    expect(plan).toEqual({ keep: [], removed: [], tombstones: [] });
  });

  it('не использует Date.now: результат зависит только от now', () => {
    const old = makeBatch({ id: 'old', createdAt: NOW - TRASH_MAX_AGE_DAYS * TRASH_DAY_MS - 1 });
    const planNow = planTrashCleanup([old], NOW);
    expect(planNow.removed.map((b) => b.id)).toEqual(['old']);
    // Если бы функция брала реальное время, старый пакет 2023 года тоже удалялся бы,
    // а при now = createdAt он должен оставаться.
    const fresh = makeBatch({ id: 'fresh', createdAt: NOW });
    expect(planTrashCleanup([fresh], fresh.createdAt).removed).toEqual([]);
  });
});

describe('trash: возраст пакетов', () => {
  it('пакет ровно на границе 30 дней остаётся, старше — удаляется', () => {
    const cutoff = NOW - TRASH_MAX_AGE_DAYS * TRASH_DAY_MS;
    const boundary = makeBatch({ id: 'boundary', createdAt: cutoff });
    const older = makeBatch({ id: 'older', createdAt: cutoff - 1 });
    const plan = planTrashCleanup([older, boundary], NOW);
    expect(plan.keep.map((b) => b.id)).toEqual(['boundary']);
    expect(plan.removed.map((b) => b.id)).toEqual(['older']);
  });

  it('удаляет все пакеты старше 30 дней независимо от их количества', () => {
    const oldTime = NOW - (TRASH_MAX_AGE_DAYS + 1) * TRASH_DAY_MS;
    const batches = Array.from({ length: 5 }, (_, i) =>
      makeBatch({ id: `old-${i}`, createdAt: oldTime + i }),
    );
    const fresh = makeBatch({ id: 'fresh', createdAt: NOW });
    const plan = planTrashCleanup([...batches, fresh], NOW);
    expect(plan.keep.map((b) => b.id)).toEqual(['fresh']);
    expect(plan.removed).toHaveLength(5);
    expect(plan.tombstones).toEqual([]);
  });
});

describe('trash: лимит 50 пакетов', () => {
  it('из 51 пакета удаляет старейший и оставляет 50 самых новых', () => {
    const batches = Array.from({ length: 51 }, (_, i) =>
      makeBatch({ id: `b${i}`, createdAt: NOW - (51 - i) * 1000 }),
    );
    const shuffled = [...batches].reverse();
    const plan = planTrashCleanup(shuffled, NOW);
    expect(plan.keep).toHaveLength(50);
    expect(plan.removed.map((b) => b.id)).toEqual(['b0']);
    expect(plan.keep[0]!.id).toBe('b50');
    expect(plan.keep[49]!.id).toBe('b1');
    expect(new Set(plan.keep.map((b) => b.id)).size).toBe(50);
  });

  it('приоритет у более новых пакетов даже при обратном порядке входа', () => {
    const batches = Array.from({ length: 52 }, (_, i) =>
      makeBatch({ id: `b${String(i).padStart(2, '0')}`, createdAt: NOW - (52 - i) * 1000 }),
    );
    const plan = planTrashCleanup(batches, NOW);
    // removed тоже в детерминированном порядке «новые раньше»: b01 новее b00.
    expect(plan.removed.map((b) => b.id)).toEqual(['b01', 'b00']);
    expect(plan.keep[0]!.id).toBe('b51');
    expect(plan.keep[plan.keep.length - 1]!.id).toBe('b02');
  });

  it('детерминизм при равных createdAt: сортировка по id, исходный массив не меняется', () => {
    const ids = Array.from({ length: 52 }, (_, i) => `b${String(i).padStart(2, '0')}`);
    const batches = ids.map((id) => makeBatch({ id, createdAt: NOW }));
    const inputOrder = [...batches].reverse();
    const snapshot = inputOrder.map((b) => b.id);
    const plan = planTrashCleanup(inputOrder, NOW);
    expect(inputOrder.map((b) => b.id)).toEqual(snapshot);
    // Оставляем 50 меньших id по возрастанию, удаляем два наибольших.
    expect(plan.keep.map((b) => b.id)).toEqual(ids.slice(0, 50));
    expect(plan.removed.map((b) => b.id)).toEqual(['b50', 'b51']);
    const repeat = planTrashCleanup([...batches].sort((a, b) => (a.id < b.id ? 1 : -1)), NOW);
    expect(repeat.keep.map((b) => b.id)).toEqual(plan.keep.map((b) => b.id));
    expect(repeat.removed.map((b) => b.id)).toEqual(plan.removed.map((b) => b.id));
  });
});

describe('trash: tombstones', () => {
  it('создаёт надгробия для вкладок и групп удалённых пакетов и не трогает keep', () => {
    const keepBatch = makeBatch({
      id: 'keep',
      createdAt: NOW,
      groups: [makeGroup({ id: 'g-keep' })],
      tabs: [makeTab({ id: 't-keep' })],
    });
    const oldBatch = makeBatch({
      id: 'old',
      createdAt: NOW - (TRASH_MAX_AGE_DAYS + 1) * TRASH_DAY_MS,
      groups: [makeGroup({ id: 'g1' }), makeGroup({ id: 'g2' })],
      tabs: [makeTab({ id: 't1' }), makeTab({ id: 't2' })],
    });
    const plan = planTrashCleanup([keepBatch, oldBatch], NOW);
    expect(plan.keep.map((b) => b.id)).toEqual(['keep']);
    expect(plan.tombstones).toEqual([
      { id: 'tab:t1', entityType: 'tab', entityId: 't1', deletedAt: NOW },
      { id: 'tab:t2', entityType: 'tab', entityId: 't2', deletedAt: NOW },
      { id: 'group:g1', entityType: 'group', entityId: 'g1', deletedAt: NOW },
      { id: 'group:g2', entityType: 'group', entityId: 'g2', deletedAt: NOW },
    ]);
    expect(plan.tombstones.some((t) => t.entityId === 't-keep' || t.entityId === 'g-keep')).toBe(false);
  });

  it('дедуплицирует сущности, встречающиеся в нескольких удалённых пакетах', () => {
    const oldTime = NOW - (TRASH_MAX_AGE_DAYS + 1) * TRASH_DAY_MS;
    const first = makeBatch({
      id: 'old-1',
      createdAt: oldTime,
      groups: [makeGroup({ id: 'g1' })],
      tabs: [makeTab({ id: 't1' }), makeTab({ id: 't2' })],
    });
    const second = makeBatch({
      id: 'old-2',
      createdAt: oldTime + 1,
      groups: [makeGroup({ id: 'g1' }), makeGroup({ id: 'g2' })],
      tabs: [makeTab({ id: 't2' }), makeTab({ id: 't3' })],
    });
    const plan = planTrashCleanup([first, second], NOW);
    expect(plan.removed).toHaveLength(2);
    expect(plan.tombstones).toHaveLength(5);
    expect(new Set(plan.tombstones.map((t) => t.id)).size).toBe(plan.tombstones.length);
    expect(plan.tombstones.map((t) => t.id).sort()).toEqual([
      'group:g1',
      'group:g2',
      'tab:t1',
      'tab:t2',
      'tab:t3',
    ]);
    for (const tombstone of plan.tombstones) expect(tombstone.deletedAt).toBe(NOW);
  });

  it('tombstonesForBatch: вкладки, группы, пустой пакет и дубли', () => {
    const deletedAt = NOW + 123;
    const batch = makeBatch({
      groups: [makeGroup({ id: 'g1' }), makeGroup({ id: 'g1' }), makeGroup({ id: 'g2' })],
      tabs: [makeTab({ id: 't1' }), makeTab({ id: 't2' }), makeTab({ id: 't1' })],
    });
    expect(tombstonesForBatch(batch, deletedAt)).toEqual([
      { id: 'tab:t1', entityType: 'tab', entityId: 't1', deletedAt },
      { id: 'tab:t2', entityType: 'tab', entityId: 't2', deletedAt },
      { id: 'group:g1', entityType: 'group', entityId: 'g1', deletedAt },
      { id: 'group:g2', entityType: 'group', entityId: 'g2', deletedAt },
    ]);
    expect(tombstonesForBatch(makeBatch(), deletedAt)).toEqual([]);
  });

  it('tombstonesForBatch оставляет максимальный deletedAt при дублях', () => {
    const batch = makeBatch({ tabs: [makeTab({ id: 't1' })] });
    const first = tombstonesForBatch(batch, 100);
    const second = tombstonesForBatch(batch, 200);
    expect(first).toEqual([{ id: 'tab:t1', entityType: 'tab', entityId: 't1', deletedAt: 100 }]);
    expect(second).toEqual([{ id: 'tab:t1', entityType: 'tab', entityId: 't1', deletedAt: 200 }]);
  });
});

describe('trash: сохранение содержимого keep/removed', () => {
  it('keep и removed содержат исходные объекты пакетов без изменений', () => {
    const cutoff = NOW - TRASH_MAX_AGE_DAYS * TRASH_DAY_MS;
    const oldBatch = makeBatch({
      id: 'old',
      createdAt: cutoff - 10,
      label: 'Старый',
      groups: [makeGroup({ id: 'g-old' })],
      tabs: [makeTab({ id: 't-old' })],
    });
    const newBatch = makeBatch({
      id: 'new',
      createdAt: NOW,
      label: 'Новый',
      groups: [makeGroup({ id: 'g-new' })],
      tabs: [makeTab({ id: 't-new' })],
    });
    const plan = planTrashCleanup([newBatch, oldBatch], NOW);
    expect(plan.keep).toHaveLength(1);
    expect(plan.keep[0]).toBe(newBatch);
    expect(plan.keep[0]!.tabs[0]).toBe(newBatch.tabs[0]);
    expect(plan.keep[0]!.groups[0]).toBe(newBatch.groups[0]);
    expect(plan.removed).toHaveLength(1);
    expect(plan.removed[0]).toBe(oldBatch);
    expect(plan.removed[0]!.tabs[0]).toBe(oldBatch.tabs[0]);
    expect(plan.removed[0]!.groups[0]).toBe(oldBatch.groups[0]);
  });

  it('порядок keep/removed детерминирован: новые раньше, при равенстве — по id', () => {
    const cutoff = NOW - TRASH_MAX_AGE_DAYS * TRASH_DAY_MS;
    const a = makeBatch({ id: 'a', createdAt: NOW - 20 * TRASH_DAY_MS });
    const b = makeBatch({ id: 'b', createdAt: NOW - 10 * TRASH_DAY_MS });
    const c = makeBatch({ id: 'c', createdAt: NOW - 10 * TRASH_DAY_MS });
    const old = makeBatch({ id: 'old', createdAt: cutoff - 1 });
    const plan = planTrashCleanup([a, c, old, b], NOW);
    expect(plan.keep.map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(plan.removed.map((x) => x.id)).toEqual(['old']);
  });
});
