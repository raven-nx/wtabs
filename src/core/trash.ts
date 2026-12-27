// Политика ограничения корзины и надгробия (чистые функции, docs/03-data-model.md §3.2).

import type { Tombstone, TrashBatch } from './types';

/** Максимальный возраст пакета корзины в днях. */
export const TRASH_MAX_AGE_DAYS = 30;
/** Максимальное количество пакетов в корзине. */
export const TRASH_MAX_BATCHES = 50;
/** Длительность суток в миллисекундах. */
export const TRASH_DAY_MS = 24 * 60 * 60 * 1000;

export interface TrashCleanupPlan {
  keep: TrashBatch[];
  removed: TrashBatch[];
  tombstones: Tombstone[];
}

/** Новые пакеты раньше; при равном createdAt — по id по возрастанию. */
function compareNewestFirst(a: TrashBatch, b: TrashBatch): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function addTombstone(map: Map<string, Tombstone>, tombstone: Tombstone): void {
  const existing = map.get(tombstone.id);
  if (!existing || tombstone.deletedAt > existing.deletedAt) {
    map.set(tombstone.id, tombstone);
  }
}

/**
 * План автоочистки корзины:
 * - пакеты старше TRASH_MAX_AGE_DAYS дней (createdAt < now - лимит) удаляются;
 * - из оставшихся сохраняются TRASH_MAX_BATCHES самых новых;
 * - на каждую сущность удалённых пакетов создаётся Tombstone с deletedAt = now.
 * Порядок keep/removed детерминирован: новые пакеты раньше, при равном createdAt — по id.
 */
export function planTrashCleanup(batches: readonly TrashBatch[], now: number): TrashCleanupPlan {
  const cutoff = now - TRASH_MAX_AGE_DAYS * TRASH_DAY_MS;
  const keep: TrashBatch[] = [];
  const removed: TrashBatch[] = [];
  const sorted = [...batches].sort(compareNewestFirst);

  for (const batch of sorted) {
    if (batch.createdAt < cutoff) {
      removed.push(batch);
    } else if (keep.length < TRASH_MAX_BATCHES) {
      keep.push(batch);
    } else {
      removed.push(batch);
    }
  }

  const tombstoneMap = new Map<string, Tombstone>();
  for (const batch of removed) {
    for (const tombstone of tombstonesForBatch(batch, now)) {
      addTombstone(tombstoneMap, tombstone);
    }
  }

  return {
    keep,
    removed,
    tombstones: [...tombstoneMap.values()],
  };
}

/** Надгробия для вкладок и групп одного пакета корзины (без дублей). */
export function tombstonesForBatch(batch: TrashBatch, deletedAt: number): Tombstone[] {
  const map = new Map<string, Tombstone>();
  for (const tab of batch.tabs) {
    const id = `tab:${tab.id}`;
    addTombstone(map, { id, entityType: 'tab', entityId: tab.id, deletedAt });
  }
  for (const group of batch.groups) {
    const id = `group:${group.id}`;
    addTombstone(map, { id, entityType: 'group', entityId: group.id, deletedAt });
  }
  return [...map.values()];
}
