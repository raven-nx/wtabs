import { describe, expect, it } from 'vitest';
import { searchTabsAcrossSessions } from '../src/core/search';
import { makeGroup, makeSession, makeTab } from './helpers';

function setup() {
  const sessions = [
    makeSession({ id: 's1', name: 'Основная', sortKey: 'a0' }),
    makeSession({ id: 's2', name: 'Работа', sortKey: 'a1' }),
  ];
  const groups = [
    makeGroup({ id: 'g1', sessionId: 's1', name: 'Документация', sortKey: 'a0' }),
    makeGroup({ id: 'g2', sessionId: 's2', name: 'Гитхаб', sortKey: 'a0' }),
  ];
  const tabs = [
    makeTab({ id: 't1', sessionId: 's1', title: 'GitHub — WTabs', url: 'https://github.com/x', sortKey: 'a0' }),
    makeTab({ id: 't2', sessionId: 's1', groupId: 'g1', title: 'Docs', url: 'https://docs.example.com', sortKey: 'a1' }),
    makeTab({ id: 't3', sessionId: 's2', groupId: 'g2', title: 'Issues', url: 'https://gitlab.com/y', sortKey: 'a0' }),
    makeTab({ id: 't4', sessionId: 's2', title: 'Что-то ещё', url: 'https://other.example.com', sortKey: 'a1' }),
  ];
  return { sessions, groups, tabs };
}

describe('core: поиск по всем сессиям (M5-03)', () => {
  it('пустой или пробельный запрос не даёт результатов', () => {
    const { sessions, groups, tabs } = setup();
    expect(searchTabsAcrossSessions({ sessions, groups, tabs, query: '' })).toEqual([]);
    expect(searchTabsAcrossSessions({ sessions, groups, tabs, query: '   ' })).toEqual([]);
  });

  it('сопоставляет название, URL, группу и сессию без учёта регистра', () => {
    const { sessions, groups, tabs } = setup();

    const byTitle = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'GITHUB' });
    expect(byTitle.map((result) => result.tab.id)).toEqual(['t1']);
    expect(byTitle[0]?.score).toBe(0);

    const byUrl = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'docs.example' });
    expect(byUrl.map((result) => result.tab.id)).toEqual(['t2']);
    expect(byUrl[0]?.score).toBe(1);

    const byGroup = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'гитхаб' });
    expect(byGroup.map((result) => result.tab.id)).toEqual(['t3']);
    expect(byGroup[0]?.score).toBe(2);

    const bySession = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'основная' });
    expect(bySession.map((result) => result.tab.id)).toEqual(['t1', 't2']);
    expect(bySession.every((result) => result.score === 3)).toBe(true);
  });

  it('сначала совпадения в названии, затем URL, группа и сессия', () => {
    const { sessions, groups, tabs } = setup();
    const results = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'example' });
    // t2: URL содержит example; t4: URL содержит example; заголовки нет.
    expect(results.map((result) => result.tab.id)).toEqual(['t2', 't4']);
    expect(results.every((result) => result.score === 1)).toBe(true);
  });

  it('применяет лимит и не меняет входные массивы', () => {
    const { sessions, groups, tabs } = setup();
    const originalTabs = [...tabs];
    const full = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'https' });
    expect(full.length).toBeGreaterThan(2);
    const limited = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'https', limit: 2 });
    expect(limited).toEqual(full.slice(0, 2));
    expect(tabs).toEqual(originalTabs);
  });

  it('склеивает результаты с разными релевантностями по релевантности, затем порядку сессии/записи', () => {
    const { sessions, groups, tabs } = setup();
    const results = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'a' });
    const scores = results.map((result) => result.score);
    expect(scores).toEqual([...scores].sort((x, y) => x - y));
    // Внутри одной релевантности — порядок сессий и записей.
    const t1 = results.find((result) => result.tab.id === 't1');
    expect(t1?.session.id).toBe('s1');
    expect(t1?.group).toBeNull();
  });

  it('возвращает сессию и группу для результата и пропускает записи без сессии', () => {
    const { sessions, groups, tabs } = setup();
    const results = searchTabsAcrossSessions({ sessions, groups, tabs, query: 'issues' });
    expect(results).toHaveLength(1);
    expect(results[0]?.session.id).toBe('s2');
    expect(results[0]?.group?.id).toBe('g2');

    const orphan = searchTabsAcrossSessions({
      sessions,
      groups,
      tabs: [...tabs, makeTab({ id: 'orphan', sessionId: 'missing', title: 'issues' })],
      query: 'issues',
    });
    expect(orphan.map((result) => result.tab.id)).toEqual(['t3']);
  });

  it('не считает группу чужой сессии совпадением', () => {
    const sessions = [makeSession({ id: 's1', name: 'Основная', sortKey: 'a0' })];
    const groups = [makeGroup({ id: 'g2', sessionId: 's2', name: 'Чужая группа', sortKey: 'a0' })];
    const tabs = [makeTab({ id: 't1', sessionId: 's1', groupId: 'g2', title: 'Обычная', url: 'https://x.test', sortKey: 'a0' })];
    expect(searchTabsAcrossSessions({ sessions, groups, tabs, query: 'чужая' })).toEqual([]);
    expect(searchTabsAcrossSessions({ sessions, groups, tabs, query: 'обычная' })[0]?.group).toBeNull();
  });
});