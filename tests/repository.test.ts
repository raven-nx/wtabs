import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', async () => await import('./fake-browser'));

import {
  getTabCountsBySession,
  getTabsBySession,
  putSession,
  putTab,
  putTabs,
} from '../src/storage/repositories';
import { resetBrowserStorage } from './fake-browser';
import { makeSession, makeTab } from './helpers';

describe('репозиторий: getTabCountsBySession', () => {
  beforeEach(() => {
    resetBrowserStorage();
  });

  it('возвращает пустой объект для пустой базы', async () => {
    await expect(getTabCountsBySession()).resolves.toEqual({});
  });

  it('считает записи по нескольким сессиям и не включает пустые сессии', async () => {
    await putSession(makeSession({ id: 's1', sortKey: 'a0' }));
    await putSession(makeSession({ id: 's2', sortKey: 'a1' }));
    await putSession(makeSession({ id: 's3', sortKey: 'a2' }));
    await putTabs([
      makeTab({ id: 't1', sessionId: 's1', sortKey: 'a0' }),
      makeTab({ id: 't2', sessionId: 's1', sortKey: 'a1' }),
      makeTab({ id: 't3', sessionId: 's2', sortKey: 'a0' }),
    ]);

    await expect(getTabCountsBySession()).resolves.toEqual({ s1: 2, s2: 1 });
  });

  it('учитывает записи, добавленные по одной, и не путает сессии', async () => {
    await putTab(makeTab({ id: 't1', sessionId: 's2', sortKey: 'a0' }));
    await putTab(makeTab({ id: 't2', sessionId: 's2', sortKey: 'a1' }));
    await putTab(makeTab({ id: 't3', sessionId: 's2', sortKey: 'a2' }));
    await putTab(makeTab({ id: 't4', sessionId: 's1', sortKey: 'a0' }));

    await expect(getTabCountsBySession()).resolves.toEqual({ s2: 3, s1: 1 });
    await expect(getTabsBySession('s2')).resolves.toHaveLength(3);
  });
});
