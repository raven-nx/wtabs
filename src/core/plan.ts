import { compareBySortKey, sortByKey } from './order';
import type { TabGroup, TabRecord } from './types';

type TopEntry =
  | { kind: 'tab'; sortKey: string; tie: string; tab: TabRecord }
  | { kind: 'group'; sortKey: string; tie: string; group: TabGroup; tabs: TabRecord[] };

/**
 * Плоский порядок записей сессии:
 * закреплённые (по sortKey), затем верхнеуровневые элементы по sortKey:
 * одиночная запись либо группа (её записи по sortKey). См. docs/03-data-model.md §3.3.
 */
export function buildFlatOrder(tabs: readonly TabRecord[], groups: readonly TabGroup[]): TabRecord[] {
  const groupIds = new Set(groups.map((g) => g.id));
  const pinned = sortByKey(tabs.filter((t) => t.pinned));
  const unpinned = tabs.filter((t) => !t.pinned);
  const top: TopEntry[] = [];

  for (const tab of unpinned) {
    if (tab.groupId === null || !groupIds.has(tab.groupId)) {
      top.push({ kind: 'tab', sortKey: tab.sortKey, tie: `t:${tab.id}`, tab });
    }
  }
  for (const group of groups) {
    const children = sortByKey(unpinned.filter((t) => t.groupId === group.id));
    top.push({ kind: 'group', sortKey: group.sortKey, tie: `g:${group.id}`, group, tabs: children });
  }
  top.sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
    return a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0;
  });

  const result: TabRecord[] = [...pinned];
  for (const entry of top) {
    if (entry.kind === 'tab') result.push(entry.tab);
    else result.push(...entry.tabs);
  }
  return result;
}

/** Дочерние записи группы (не закреплённые), по sortKey. */
export function groupChildren(tabs: readonly TabRecord[], groupId: string): TabRecord[] {
  return sortByKey(tabs.filter((t) => t.groupId === groupId && !t.pinned));
}

const NEWTAB_RE = /^(chrome|edge|opera|brave|yandex|vivaldi):\/\/newtab(\/|\?|#|$)/i;

/** URL новой вкладки браузера (или пустой URL). */
export function isNewTabUrl(url: string): boolean {
  const u = url.trim();
  if (u === '') return true;
  const lower = u.toLowerCase();
  if (NEWTAB_RE.test(lower)) return true;
  return lower === 'about:newtab' || lower === 'about:newtab/' || lower === 'about:home';
}

/**
 * Можно ли восстановить вкладку с таким URL через tabs.create.
 * Внутренние страницы браузера (chrome://settings и т.п.) — нельзя, они пропускаются.
 */
export function isRestorableUrl(url: string): boolean {
  if (isNewTabUrl(url)) return true;
  const u = url.trim();
  return /^(https?|file|ftp):/i.test(u) || /^about:blank$/i.test(u) || /^data:/i.test(u);
}

/** Человеческая причина, почему URL не будет открыт. */
export function unrestorableReason(url: string): string | null {
  if (isRestorableUrl(url)) return null;
  const scheme = url.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase() ?? 'неизвестная схема';
  return `Браузер не разрешает расширению открывать внутренние страницы (${scheme}:)`;
}

/** Можно ли открыть URL по двойному клику/Enter (без внутренних и опасных схем). */
export function isOpenableUrl(url: string): boolean {
  if (isNewTabUrl(url)) return true;
  const u = url.trim();
  return /^(https?|file):/i.test(u) || /^about:blank$/i.test(u);
}

export { compareBySortKey };
