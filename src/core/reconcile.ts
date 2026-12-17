import { buildFlatOrder } from './plan';
import type { DiffSummary, LiveTab, TabGroup, TabRecord } from './types';

export interface MatchResult {
  /** recordId → реальная вкладка */
  matches: Map<string, LiveTab>;
  /** эффективные привязки: recordId → nativeId */
  effectiveBindings: Record<string, number>;
  /** вкладки в браузере, которым не нашлось записи */
  newLive: LiveTab[];
  /** записи без реальной вкладки */
  missing: TabRecord[];
}

/**
 * Сопоставление записей сессии с реальными вкладками.
 * 1) по действующим привязкам (recordId ↔ nativeId);
 * 2) оставшиеся — жадно по точному совпадению URL в порядке live-вкладок.
 * Вкладки из ignoredNativeIds (orphan — записи удалены, ждут закрытия) не участвуют.
 */
export function matchSessionToLive(
  tabs: readonly TabRecord[],
  live: readonly LiveTab[],
  bindings: Readonly<Record<string, number>>,
  ignoredNativeIds?: ReadonlySet<number>,
): MatchResult {
  const ignored = ignoredNativeIds ?? new Set<number>();
  const liveById = new Map<number, LiveTab>();
  for (const tab of live) liveById.set(tab.nativeId, tab);

  const matches = new Map<string, LiveTab>();
  const usedNative = new Set<number>();
  const byId = new Map(tabs.map((t) => [t.id, t]));

  // 1. Действующие привязки.
  for (const [recordId, nativeId] of Object.entries(bindings)) {
    if (!byId.has(recordId)) continue;
    if (usedNative.has(nativeId) || ignored.has(nativeId)) continue;
    const liveTab = liveById.get(nativeId);
    if (!liveTab) continue;
    matches.set(recordId, liveTab);
    usedNative.add(nativeId);
  }

  // 2. Жадное сопоставление по URL в порядке live.
  const unmatchedLive = live
    .filter((t) => !usedNative.has(t.nativeId) && !ignored.has(t.nativeId))
    .sort((a, b) => a.index - b.index || a.nativeId - b.nativeId);
  const byUrl = new Map<string, string[]>();
  for (const tab of tabs) {
    if (matches.has(tab.id)) continue;
    if (!tab.url) continue;
    const queue = byUrl.get(tab.url);
    if (queue) queue.push(tab.id);
    else byUrl.set(tab.url, [tab.id]);
  }
  const newLive: LiveTab[] = [];
  for (const liveTab of unmatchedLive) {
    const queue = liveTab.url ? byUrl.get(liveTab.url) : undefined;
    const recordId = queue?.shift();
    if (recordId) {
      matches.set(recordId, liveTab);
      usedNative.add(liveTab.nativeId);
    } else {
      newLive.push(liveTab);
    }
  }

  const effectiveBindings: Record<string, number> = {};
  for (const [recordId, liveTab] of matches) effectiveBindings[recordId] = liveTab.nativeId;

  const missing = tabs.filter((t) => !matches.has(t.id));
  return { matches, effectiveBindings, newLive, missing };
}

/** Расчёт различий между базой активной сессии и реальными вкладками. */
export function computeDiff(
  tabs: readonly TabRecord[],
  groups: readonly TabGroup[],
  live: readonly LiveTab[],
  match: MatchResult,
): DiffSummary {
  let urlMismatchCount = 0;
  let pinnedMismatchCount = 0;
  for (const tab of tabs) {
    const liveTab = match.matches.get(tab.id);
    if (!liveTab) continue;
    if (liveTab.url !== tab.url) urlMismatchCount += 1;
    if (liveTab.pinned !== tab.pinned) pinnedMismatchCount += 1;
  }

  // Порядок: последовательность записей по индексу live-вкладок против желаемого плоского порядка.
  const desiredOrder = buildFlatOrder(tabs, groups)
    .map((t) => t.id)
    .filter((id) => match.matches.has(id));
  const liveOrder = [...match.matches.entries()]
    .map(([recordId, liveTab]) => ({ recordId, index: liveTab.index }))
    .sort((a, b) => a.index - b.index)
    .map((x) => x.recordId);

  let orderChanged = false;
  if (desiredOrder.length === liveOrder.length) {
    for (let i = 0; i < desiredOrder.length; i += 1) {
      if (desiredOrder[i] !== liveOrder[i]) {
        orderChanged = true;
        break;
      }
    }
  } else {
    orderChanged = liveOrder.length > 0;
  }

  return {
    liveCount: live.length,
    dbCount: tabs.length,
    newLiveCount: match.newLive.length,
    missingCount: match.missing.length,
    urlMismatchCount,
    pinnedMismatchCount,
    orderChanged,
  };
}
