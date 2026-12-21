import { fallbackTitle } from './fields';
import { newId } from './ids';
import { assignSequentialKeys, compareBySortKey } from './order';
import { matchSessionToLive } from './reconcile';
import { isGroupColor } from './types';
import type {
  CaptureReport,
  LiveGroup,
  LiveTab,
  Session,
  TabGroup,
  TabRecord,
} from './types';

export interface PullInput {
  session: Session;
  tabs: readonly TabRecord[];
  groups: readonly TabGroup[];
  live: readonly LiveTab[];
  liveGroups: readonly LiveGroup[];
  bindings: Readonly<Record<string, number>>;
  groupBindings: Readonly<Record<string, number>>;
  /** nativeId вкладок-сирот (удалённые записи, ждут закрытия) — не считываются */
  ignoredNativeIds?: ReadonlySet<number>;
  now: number;
}

export interface PullResult {
  session: Session;
  tabs: TabRecord[];
  groups: TabGroup[];
  bindings: Record<string, number>;
  groupBindings: Record<string, number>;
  report: CaptureReport;
}

function cloneTab(t: TabRecord): TabRecord {
  return { ...t, custom: { ...t.custom } };
}

/**
 * Pull: чистая функция «live → база активной сессии». См. docs/02-architecture.md §2.6.
 * - новые live-вкладки добавляются записями;
 * - сопоставленные обновляются (переименование/флаги/поля сохраняются);
 * - отсутствующие в браузере записи остаются;
 * - ключи порядка пересобираются: live-элементы в порядке live, затем отсутствующие по старому порядку.
 */
export function pullSession(input: PullInput): PullResult {
  const now = input.now;
  const ignored = input.ignoredNativeIds ?? new Set<number>();
  const liveSorted = input.live
    .filter((t) => !ignored.has(t.nativeId))
    .sort((a, b) => a.index - b.index || a.nativeId - b.nativeId);
  const liveGroups = [...input.liveGroups];

  const tabMap = new Map<string, TabRecord>();
  for (const t of input.tabs) tabMap.set(t.id, cloneTab(t));
  const groupMap = new Map<string, TabGroup>();
  for (const g of input.groups) groupMap.set(g.id, { ...g });

  // Нормализация инвариантов у существующих записей.
  for (const t of tabMap.values()) {
    if (t.pinned) t.groupId = null;
    if (t.groupId && !groupMap.has(t.groupId)) t.groupId = null;
  }

  const match = matchSessionToLive(input.tabs, liveSorted, input.bindings);

  // --- Группы из live ---
  const liveGroupById = new Map(liveGroups.map((g) => [g.nativeId, g]));
  const boundGroupByNative = new Map<number, string>();
  const usedGroupIds = new Set<string>();
  for (const [groupId, nativeId] of Object.entries(input.groupBindings)) {
    if (
      groupMap.has(groupId) &&
      liveGroupById.has(nativeId) &&
      !boundGroupByNative.has(nativeId) &&
      !usedGroupIds.has(groupId)
    ) {
      boundGroupByNative.set(nativeId, groupId);
      usedGroupIds.add(groupId);
    }
  }

  const groupTitleOf = (lg: LiveGroup): string => lg.title.trim() || 'Группа';

  // Сколько записей уже ссылается на каждую группу (для выбора существующей группы по имени).
  const groupChildren = new Map<string, number>();
  for (const t of tabMap.values()) {
    if (!t.pinned && t.groupId && groupMap.has(t.groupId)) {
      groupChildren.set(t.groupId, (groupChildren.get(t.groupId) ?? 0) + 1);
    }
  }

  /**
   * Запасное сопоставление live-группы с существующей группой, если привязки нет
   * (перезапуск браузера/обновление расширения очищают storage.session, смена окна):
   * 1) по группе записей, сопоставленных вкладкам этой live-группы;
   * 2) по совпадению названия среди ещё не занятых групп (сначала непустые).
   * Без этого Pull создавал бы новую группу, а старая оставалась бы пустым дублем внизу списка.
   */
  const findUnboundGroup = (lg: LiveGroup): string | null => {
    const counts = new Map<string, number>();
    for (const [recordId, lt] of match.matches) {
      if (lt.nativeGroupId !== lg.nativeId) continue;
      const rec = tabMap.get(recordId);
      if (!rec || rec.pinned || !rec.groupId) continue;
      if (!groupMap.has(rec.groupId) || usedGroupIds.has(rec.groupId)) continue;
      counts.set(rec.groupId, (counts.get(rec.groupId) ?? 0) + 1);
    }
    if (counts.size > 0) {
      const ranked = [...counts.entries()].sort((a, b) => {
        if (a[1] !== b[1]) return b[1] - a[1];
        const ga = groupMap.get(a[0])!;
        const gb = groupMap.get(b[0])!;
        if (ga.sortKey !== gb.sortKey) return ga.sortKey < gb.sortKey ? -1 : 1;
        return ga.id < gb.id ? -1 : ga.id > gb.id ? 1 : 0;
      });
      return ranked[0]![0];
    }
    const wantedName = groupTitleOf(lg).toLowerCase();
    const byName = [...groupMap.values()]
      .filter((g) => !usedGroupIds.has(g.id) && g.name.trim().toLowerCase() === wantedName)
      .sort((a, b) => {
        const ca = groupChildren.get(a.id) ?? 0;
        const cb = groupChildren.get(b.id) ?? 0;
        if (ca !== cb) return cb - ca;
        if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    return byName.length > 0 ? byName[0]!.id : null;
  };

  const nativeToGroupId = new Map<number, string>();
  const newGroupBindings: Record<string, number> = {};
  let groupsCreated = 0;

  for (const lg of liveGroups) {
    const title = lg.title.trim();
    const color = isGroupColor(lg.color) ? lg.color : 'grey';
    const boundId = boundGroupByNative.get(lg.nativeId) ?? findUnboundGroup(lg);
    if (boundId) {
      const g = groupMap.get(boundId)!;
      usedGroupIds.add(boundId);
      let changed = false;
      if (title && title !== g.name) {
        g.name = title;
        changed = true;
      }
      if (color !== g.color) {
        g.color = color;
        changed = true;
      }
      if (Boolean(lg.collapsed) !== g.collapsed) {
        g.collapsed = Boolean(lg.collapsed);
        changed = true;
      }
      if (changed) g.updatedAt = now;
      newGroupBindings[boundId] = lg.nativeId;
      nativeToGroupId.set(lg.nativeId, boundId);
    } else {
      const g: TabGroup = {
        id: newId(),
        sessionId: input.session.id,
        name: groupTitleOf(lg),
        color,
        collapsed: Boolean(lg.collapsed),
        sortKey: '',
        createdAt: now,
        updatedAt: now,
      };
      groupMap.set(g.id, g);
      usedGroupIds.add(g.id);
      newGroupBindings[g.id] = lg.nativeId;
      nativeToGroupId.set(lg.nativeId, g.id);
      groupsCreated += 1;
    }
  }

  // --- Записи из live ---
  const liveToRecord = new Map<number, string>();
  for (const [recordId, lt] of match.matches) liveToRecord.set(lt.nativeId, recordId);

  const capturedOrder: string[] = [];
  const capturedPairs: Array<{ recordId: string; nativeId: number }> = [];
  let added = 0;
  let updated = 0;

  for (const lt of liveSorted) {
    const groupId = lt.pinned
      ? null
      : lt.nativeGroupId !== null
        ? (nativeToGroupId.get(lt.nativeGroupId) ?? null)
        : null;
    const baseTitle = lt.title.trim() ? lt.title : fallbackTitle(lt.url);
    const existingId = liveToRecord.get(lt.nativeId);

    if (existingId) {
      const rec = tabMap.get(existingId)!;
      const prev = cloneTab(rec);
      rec.url = lt.url;
      rec.originalTitle = baseTitle;
      if (!rec.titleCustomized) rec.title = baseTitle;
      if (lt.faviconUrl) rec.faviconUrl = lt.faviconUrl;
      rec.pinned = lt.pinned;
      rec.groupId = groupId;
      const changed =
        prev.url !== rec.url ||
        prev.originalTitle !== rec.originalTitle ||
        prev.title !== rec.title ||
        prev.faviconUrl !== rec.faviconUrl ||
        prev.pinned !== rec.pinned ||
        prev.groupId !== rec.groupId;
      if (changed) {
        rec.updatedAt = now;
        updated += 1;
      }
      capturedOrder.push(rec.id);
      capturedPairs.push({ recordId: rec.id, nativeId: lt.nativeId });
    } else {
      const rec: TabRecord = {
        id: newId(),
        sessionId: input.session.id,
        groupId,
        url: lt.url,
        title: baseTitle,
        originalTitle: baseTitle,
        titleCustomized: false,
        faviconUrl: lt.faviconUrl,
        sortKey: '',
        pinned: lt.pinned,
        favorite: false,
        read: false,
        custom: {},
        createdAt: now,
        updatedAt: now,
      };
      tabMap.set(rec.id, rec);
      capturedOrder.push(rec.id);
      capturedPairs.push({ recordId: rec.id, nativeId: lt.nativeId });
      added += 1;
    }
  }

  const capturedSet = new Set(capturedOrder);
  const allTabs = () => [...tabMap.values()];

  // --- Пересборка sortKey ---

  // 1. Закреплённая зона: live-закреплённые, затем отсутствующие закреплённые.
  const pinnedLive = capturedOrder.map((id) => tabMap.get(id)!).filter((r) => r.pinned);
  const pinnedMissing = input.tabs
    .map((t) => tabMap.get(t.id)!)
    .filter((r) => r.pinned && !capturedSet.has(r.id))
    .sort(compareBySortKey);
  assignSequentialKeys([...pinnedLive, ...pinnedMissing]);

  // 2. Верхний уровень: live-одиночные и live-группы в порядке первого появления,
  //    затем отсутствующие верхнеуровневые элементы по старому порядку.
  const topEntries: Array<{ kind: 'tab' | 'group'; id: string }> = [];
  const seenGroups = new Set<string>();
  for (const id of capturedOrder) {
    const rec = tabMap.get(id)!;
    if (rec.pinned) continue;
    if (rec.groupId && groupMap.has(rec.groupId)) {
      if (!seenGroups.has(rec.groupId)) {
        seenGroups.add(rec.groupId);
        topEntries.push({ kind: 'group', id: rec.groupId });
      }
    } else {
      if (rec.groupId !== null) rec.groupId = null;
      topEntries.push({ kind: 'tab', id: rec.id });
    }
  }

  const missingTop: Array<{ kind: 'tab' | 'group'; id: string; oldKey: string }> = [];
  for (const t of input.tabs) {
    const rec = tabMap.get(t.id)!;
    if (capturedSet.has(rec.id)) continue;
    if (rec.pinned) continue;
    if (rec.groupId && groupMap.has(rec.groupId)) continue;
    rec.groupId = null;
    missingTop.push({ kind: 'tab', id: rec.id, oldKey: rec.sortKey });
  }
  for (const g of groupMap.values()) {
    if (seenGroups.has(g.id)) continue;
    missingTop.push({ kind: 'group', id: g.id, oldKey: g.sortKey });
  }
  missingTop.sort((a, b) => {
    if (a.oldKey !== b.oldKey) return a.oldKey < b.oldKey ? -1 : 1;
    const ka = `${a.kind}:${a.id}`;
    const kb = `${b.kind}:${b.id}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  for (const entry of missingTop) topEntries.push({ kind: entry.kind, id: entry.id });

  const topKeys = assignSequentialKeysReturn(topEntries.length);
  topEntries.forEach((entry, i) => {
    const key = topKeys[i]!;
    if (entry.kind === 'tab') tabMap.get(entry.id)!.sortKey = key;
    else groupMap.get(entry.id)!.sortKey = key;
  });

  // 3. Внутри каждой группы: live-дети в порядке live, затем отсутствующие по старому порядку.
  for (const g of groupMap.values()) {
    const childrenLive = capturedOrder
      .map((id) => tabMap.get(id)!)
      .filter((r) => !r.pinned && r.groupId === g.id);
    const childrenMissing = input.tabs
      .map((t) => tabMap.get(t.id)!)
      .filter((r) => !r.pinned && r.groupId === g.id && !capturedSet.has(r.id))
      .sort(compareBySortKey);
    assignSequentialKeys([...childrenLive, ...childrenMissing]);
  }

  const newBindings: Record<string, number> = {};
  for (const pair of capturedPairs) newBindings[pair.recordId] = pair.nativeId;

  const missingCount = allTabs().filter((r) => !capturedSet.has(r.id)).length;
  const session: Session = { ...input.session, lastCapturedAt: now, updatedAt: now };
  const report: CaptureReport = {
    added,
    updated,
    liveCount: liveSorted.length,
    missingCount,
    groupsCreated,
  };

  return {
    session,
    tabs: allTabs(),
    groups: [...groupMap.values()],
    bindings: newBindings,
    groupBindings: newGroupBindings,
    report,
  };
}

function assignSequentialKeysReturn(count: number): string[] {
  if (count <= 0) return [];
  const holder: Array<{ sortKey: string }> = Array.from({ length: count }, () => ({ sortKey: '' }));
  assignSequentialKeys(holder);
  return holder.map((h) => h.sortKey);
}
