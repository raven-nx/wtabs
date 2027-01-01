import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import type { SearchResult } from '../src/core/search';
import { WTabsService } from '../src/service/service';
import * as repo from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { FakeAdapter } from './fake-adapter';
import { makeGroup, makeSession, makeTab } from './helpers';

async function seed(): Promise<void> {
  await repo.putSession(makeSession({ id: 's1', name: 'Основная', sortKey: 'a0' }));
  await repo.putSession(makeSession({ id: 's2', name: 'Работа', sortKey: 'a1' }));
  await repo.setActiveSessionId('s1');
  await repo.putTabs([
    makeTab({ id: 't1', sessionId: 's1', title: 'GitHub — WTabs', url: 'https://github.com/x', sortKey: 'a0' }),
    makeTab({ id: 't2', sessionId: 's1', groupId: 'g1', title: 'Docs', url: 'https://docs.example.com', sortKey: 'a1' }),
    makeTab({ id: 't3', sessionId: 's2', groupId: 'g2', title: 'Issues', url: 'https://gitlab.com/y', sortKey: 'a0' }),
  ]);
  await repo.putGroup(makeGroup({ id: 'g1', sessionId: 's1', name: 'Документация', sortKey: 'a0' }));
  await repo.putGroup(makeGroup({ id: 'g2', sessionId: 's2', name: 'Гитхаб', sortKey: 'a0' }));
}

describe('сервис: поиск записей по всем сессиям (M5-03)', () => {
  let service: WTabsService;

  beforeEach(async () => {
    resetBrowserStorage();
    service = new WTabsService(new FakeAdapter());
    await seed();
  });

  it('searchRecords возвращает запись, сессию и группу из всех сессий', async () => {
    const results = (await service.handle('searchRecords', { query: 'git' })) as SearchResult[];

    expect(results.map((result) => result.tab.id)).toEqual(['t1', 't3']);
    const t1 = results.find((result) => result.tab.id === 't1');
    expect(t1?.session.id).toBe('s1');
    expect(t1?.group).toBeNull();
    expect(t1?.score).toBe(0);
    const t3 = results.find((result) => result.tab.id === 't3');
    expect(t3?.session.id).toBe('s2');
    expect(t3?.group?.id).toBe('g2');
  });

  it('searchRecords ищет по группе и по названию сессии', async () => {
    const byGroup = (await service.handle('searchRecords', { query: 'документация' })) as SearchResult[];
    expect(byGroup.map((result) => result.tab.id)).toEqual(['t2']);
    expect(byGroup[0]?.score).toBe(2);

    const bySession = (await service.handle('searchRecords', { query: 'работа' })) as SearchResult[];
    expect(bySession.map((result) => result.tab.id)).toEqual(['t3']);
  });

  it('searchRecords не меняет БД и не порождает state-changed (read-only)', async () => {
    const tabsBefore = await repo.getAllTabs();
    const results = (await service.handle('searchRecords', { query: 'docs' })) as SearchResult[];
    expect(results.map((result) => result.tab.id)).toEqual(['t2']);
    expect(await repo.getAllTabs()).toEqual(tabsBefore);
  });

  it('searchRecords отклоняет пустой запрос', async () => {
    await expect(service.handle('searchRecords', { query: '   ' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});