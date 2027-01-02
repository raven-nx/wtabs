import { fallbackTitle } from './fields';
import { newId } from './ids';
import { assignSequentialKeys, compareBySortKey } from './order';
import { matchSessionToLive } from './reconcile';
import { isGroupColor } from './types';
import type {
  LiveGroup,
  LiveTab,
  Session,
  TabGroup,
  TabRecord,
  TrashBatch,
} from './types';

export interface AutoSaveInput {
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
  /** Фабрика id для новых записей/групп (для тестов). По умолчанию newId(). */
  createId?: () => string;
}

export interface AutoSavePlan {
  /** Сессия (updatedAt/lastCapturedAt обновлены только при changed). */
  session: Session;
  /** Итоговые записи (отсутствующие в браузере остаются на месте; удаление — ответственность сервиса по политике). */
  tabs: TabRecord[];
  groups: TabGroup[];
  /** Привязки только к текущим live-вкладкам/группам. */
  bindings: Record<string, number>;
  groupBindings: Record<string, number>;
  /** Добавленные новые live-вкладки. */
  added: TabRecord[];
  /** Обновлённые существующие записи (url/заголовок/favicon/pinned/groupId; сдвиг sortKey соседей сюда не входит). */
  updated: TabRecord[];
  /** Записи сессии, отсутствующие в текущем снимке браузера. */
  missing: TabRecord[];
  /** Готовый пакет корзины для отсутствующих записей (label «Удалены автосохранением»). null, если missing пуст. Сохранять в корзину решает сервис по политике. */
  missingTrashBatch: TrashBatch | null;
  /** Есть ли изменения записей, групп или sortKey для записи в БД (само отсутствие записей в браузере не меняет сессию до решения по политике). */
  changed: boolean;
}

function cloneTab(t: TabRecord): TabRecord {
  return { ...t, custom: { ...t.custom } };
}

function tabsLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} вкладка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} вкладки`;
  return `${count} вкладок`;
}

/**
 * Автосохранение активной сессии: чистый план «live → база».
 * - добавляет новые live-вкладки;
 * - обновляет существующие сопоставленные (как Pull, сохраняя пользовательские данные);
 * - выявляет отсутствующие записи (не удаляет их из плана, не трогает пустые группы);
 * - формирует пакет корзины «Удалены автосохранением» для отсутствующих;
 * - идемпотентен: при отсутствии изменений changed=false и данные не мутируются по смыслу.
 */
export function planAutoSave(input: AutoSaveInput): AutoSavePlan {
  const now = input.now;
  const createId = input.createId ?? newId;
  const ignored = input.ignoredNativeIds ?? new Set<number>();
  const liveSorted = input.live
    .filter((t) => !ignored.has(t.nativeId))
    .sort((a, b) => a.index - b.index || a.nativeId - b.nativeId);
  const liveGroups = [...input.liveGroups];

  const tabMap = new Map<string, TabRecord>();
  for (const t of input.tabs) tabMap.set(t.id, cloneTab(t));
  const groupMap = new Map<string, TabGroup>();
  for (const g of input.groups) groupMap.set(g.id, { ...g });

  // Нормализация инвариантов у существующих записей (§3.4: pinned → groupId = null, группа сессии).
  for (const t of tabMap.values()) {
    if (t.pinned) t.groupId = null;
    if (t.groupId && !groupMap.has(t.groupId)) t.groupId = null;
  }

  const match = matchSessionToLive(input.tabs, liveSorted, input.bindings, ignored);

  // --- Группы из live (как в Pull) ---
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
  const groupChildren = new Map<string, number>();
  for (const t of tabMap.values()) {
    if (!t.pinned && t.groupId && groupMap.has(t.groupId)) {
      groupChildren.set(t.groupId, (groupChildren.get(t.groupId) ?? 0) + 1);
    }
  }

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
  let groupsChanged = false;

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
      if (changed) {
        g.updatedAt = now;
        groupsChanged = true;
      }
      newGroupBindings[boundId] = lg.nativeId;
      nativeToGroupId.set(lg.nativeId, boundId);
    } else {
      const g: TabGroup = {
        id: createId(),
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
      groupsChanged = true;
    }
  }

  // --- Записи из live ---
  const liveToRecord = new Map<number, string>();
  for (const [recordId, lt] of match.matches) liveToRecord.set(lt.nativeId, recordId);

  const capturedOrder: string[] = [];
  const capturedPairs: Array<{ recordId: string; nativeId: number }> = [];
  const added: TabRecord[] = [];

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
      rec.url = lt.url;
      rec.originalTitle = baseTitle;
      if (!rec.titleCustomized) rec.title = baseTitle;
      if (lt.faviconUrl) rec.faviconUrl = lt.faviconUrl;
      rec.pinned = lt.pinned;
      rec.groupId = groupId;
      capturedOrder.push(rec.id);
      capturedPairs.push({ recordId: rec.id, nativeId: lt.nativeId });
    } else {
      const rec: TabRecord = {
        id: createId(),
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
      added.push(rec);
    }
  }

  const capturedSet = new Set(capturedOrder);
  const allTabs = () => [...tabMap.values()];

  // Пересборка sortKey — как в Pull: детерминированные последовательные ключи в каждом контейнере.
  // 1. Закреплённая зона: live-закреплённые, затем отсутствующие закреплённые по старому порядку.
  const pinnedLive = capturedOrder.map((id) => tabMap.get(id)!).filter((r) => r.pinned);
  const pinnedMissing = input.tabs
    .map((t) => tabMap.get(t.id)!)
    .filter((r) => r.pinned && !capturedSet.has(r.id))
    .sort(compareBySortKey);
  assignSequentialKeys([...pinnedLive, ...pinnedMissing]);

  // 2. Верхний уровень: live-одиночные и live-группы в порядке появления, затем отсутствующие.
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
      rec.groupId = null;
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

  // Обновлённые существующие записи — по содержимому/флагам/группе (как report.updated в Pull,
  // без учёта сдвига sortKey соседей при вставке).
  const inputTabById = new Map(input.tabs.map((t) => [t.id, t]));
  const updated: TabRecord[] = [];
  for (const rec of tabMap.values()) {
    const before = inputTabById.get(rec.id);
    if (!before) continue;
    if (
      before.url !== rec.url ||
      before.originalTitle !== rec.originalTitle ||
      before.title !== rec.title ||
      before.faviconUrl !== rec.faviconUrl ||
      before.pinned !== rec.pinned ||
      before.groupId !== rec.groupId
    ) {
      rec.updatedAt = now;
      updated.push(rec);
    }
  }

  const orderChanged =
    input.tabs.some((t) => tabMap.get(t.id)?.sortKey !== t.sortKey) ||
    input.groups.some((g) => groupMap.get(g.id)?.sortKey !== g.sortKey);

  const newBindings: Record<string, number> = {};
  for (const pair of capturedPairs) newBindings[pair.recordId] = pair.nativeId;

  const missing = allTabs().filter((r) => !capturedSet.has(r.id)).sort(compareBySortKey);
  const missingTrashBatch: TrashBatch | null =
    missing.length > 0
      ? {
          id: createId(),
          createdAt: now,
          label: `Удалены автосохранением (${tabsLabel(missing.length)})`,
          originSessionId: input.session.id,
          originSessionName: input.session.name,
          groups: [],
          tabs: missing.map(cloneTab),
        }
      : null;

  const changed = added.length > 0 || updated.length > 0 || groupsChanged || orderChanged;
  const session: Session = changed
    ? { ...input.session, lastCapturedAt: now, updatedAt: now }
    : { ...input.session };

  return {
    session,
    tabs: allTabs(),
    groups: [...groupMap.values()],
    bindings: newBindings,
    groupBindings: newGroupBindings,
    added,
    updated,
    missing,
    missingTrashBatch,
    changed,
  };
}

function assignSequentialKeysReturn(count: number): string[] {
  if (count <= 0) return [];
  const holder: Array<{ sortKey: string }> = Array.from({ length: count }, () => ({ sortKey: '' }));
  assignSequentialKeys(holder);
  return holder.map((h) => h.sortKey);
}
