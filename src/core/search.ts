// Поиск записей по всем сессиям: чистая функция без браузерных API, DOM и хранилища.
// Используется read-only RPC `searchRecords` и юнит-тестами. См. docs/02 §2.17.3 и FR-POP-3.
import type { Session, TabGroup, TabRecord } from './types';

export interface SearchResult {
  tab: TabRecord;
  session: Session;
  group: TabGroup | null;
  /** 0 — совпадение в названии, 1 — URL, 2 — название группы, 3 — название сессии. */
  score: number;
}

export interface SearchTabsParams {
  sessions: readonly Session[];
  groups: readonly TabGroup[];
  tabs: readonly TabRecord[];
  query: string;
  /** Опционально: ограничить число результатов. В UI лимит не применяется. */
  limit?: number;
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Ищет записи по всем сессиям: названию, URL, названию группы и названию сессии.
 * Совпадения регистронезависимы; порядок — релевантность (сначала название), затем
 * порядок сессий и записей. Записи без своей сессии отбрасываются; группа из чужой
 * сессии не находится (в сигнатуре она просто не участвует в сравнении).
 */
export function searchTabsAcrossSessions(params: SearchTabsParams): SearchResult[] {
  const query = params.query.trim().toLowerCase();
  if (query.length === 0) return [];

  const sessionsById = new Map(params.sessions.map((session) => [session.id, session]));
  const groupsById = new Map(params.groups.map((group) => [group.id, group]));

  const results: SearchResult[] = [];
  for (const tab of params.tabs) {
    const session = sessionsById.get(tab.sessionId);
    if (!session) continue;
    const group =
      tab.groupId && groupsById.get(tab.groupId)?.sessionId === tab.sessionId
        ? (groupsById.get(tab.groupId) ?? null)
        : null;

    const title = tab.title.toLowerCase();
    const url = tab.url.toLowerCase();
    const groupName = group ? group.name.toLowerCase() : '';
    const sessionName = session.name.toLowerCase();

    let score: number;
    if (title.includes(query)) score = 0;
    else if (url.includes(query)) score = 1;
    else if (groupName.includes(query)) score = 2;
    else if (sessionName.includes(query)) score = 3;
    else continue;

    results.push({ tab, session, group, score });
  }

  results.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const bySession = compareKeys(a.session.sortKey, b.session.sortKey);
    if (bySession !== 0) return bySession;
    const byTab = compareKeys(a.tab.sortKey, b.tab.sortKey);
    if (byTab !== 0) return byTab;
    return compareKeys(a.tab.id, b.tab.id);
  });

  return params.limit === undefined ? results : results.slice(0, params.limit);
}