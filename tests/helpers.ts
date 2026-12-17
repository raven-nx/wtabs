import { createDefaultView } from '../src/core/fields';
import type {
  LiveGroup,
  LiveTab,
  Session,
  TabGroup,
  TabRecord,
} from '../src/core/types';

export const NOW = 1_700_000_000_000;

export function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 's1',
    name: 'Основная',
    sortKey: 'a0',
    createdAt: NOW,
    updatedAt: NOW,
    lastCapturedAt: null,
    lastAppliedAt: null,
    view: createDefaultView(),
    ...overrides,
  };
}

export function makeTab(overrides: Partial<TabRecord> = {}): TabRecord {
  return {
    id: 't1',
    sessionId: 's1',
    groupId: null,
    url: 'https://example.com/1',
    title: 'Example 1',
    originalTitle: 'Example 1',
    titleCustomized: false,
    faviconUrl: null,
    sortKey: 'a0',
    pinned: false,
    favorite: false,
    read: false,
    custom: {},
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

export function makeGroup(overrides: Partial<TabGroup> = {}): TabGroup {
  return {
    id: 'g1',
    sessionId: 's1',
    name: 'Работа',
    color: 'blue',
    collapsed: false,
    sortKey: 'a0',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

export function makeLive(overrides: Partial<LiveTab> = {}): LiveTab {
  return {
    nativeId: 1,
    windowId: 10,
    index: 0,
    url: 'https://example.com/1',
    title: 'Example 1',
    faviconUrl: null,
    pinned: false,
    nativeGroupId: null,
    active: false,
    ...overrides,
  };
}

export function makeLiveGroup(overrides: Partial<LiveGroup> = {}): LiveGroup {
  return {
    nativeId: 100,
    title: 'Работа',
    color: 'blue',
    collapsed: false,
    ...overrides,
  };
}
