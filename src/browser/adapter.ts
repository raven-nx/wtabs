import { browser } from 'wxt/browser';
import type { GroupColor, LiveGroup, LiveTab } from '../core/types';
import { isGroupColor } from '../core/types';

export interface BrowserCapabilities {
  nativeGroups: boolean;
  favicons: boolean;
  sessionStorage: boolean;
}

export interface CreateTabInput {
  windowId: number;
  /** не задавать — создать новую вкладку браузера (chrome://newtab) */
  url?: string;
  active: boolean;
}

export interface GroupTabsInput {
  windowId: number;
  tabIds: number[];
  title: string;
  color: GroupColor;
  collapsed: boolean;
}

export interface BrowserAdapter {
  readonly capabilities: BrowserCapabilities;
  getLastFocusedWindowId(): Promise<number>;
  windowExists(windowId: number): Promise<boolean>;
  listTabs(windowId: number): Promise<LiveTab[]>;
  listGroups(windowId: number): Promise<LiveGroup[]>;
  createTab(input: CreateTabInput): Promise<LiveTab>;
  updateTab(nativeId: number, patch: { url?: string; pinned?: boolean }): Promise<void>;
  removeTabs(nativeIds: number[]): Promise<void>;
  moveTab(nativeId: number, index: number): Promise<void>;
  /** Сделать существующую вкладку активной и сфокусировать её окно. */
  activateTab(nativeId: number): Promise<void>;
  ungroupTabs(nativeIds: number[]): Promise<void>;
  groupTabs(input: GroupTabsInput): Promise<number>;
  /** Подписка на любые изменения вкладок/групп. Возвращает функцию отписки. */
  onChange(callback: () => void): () => void;
  onTabRemoved(callback: (nativeId: number) => void): () => void;
}

type AnyTab = {
  id?: number;
  windowId?: number;
  index?: number;
  url?: string;
  title?: string;
  favIconUrl?: string;
  pinned?: boolean;
  active?: boolean;
  groupId?: number;
};

function tabToLive(tab: AnyTab): LiveTab | null {
  if (typeof tab.id !== 'number' || typeof tab.windowId !== 'number') return null;
  const gid = typeof tab.groupId === 'number' && tab.groupId >= 0 ? tab.groupId : null;
  return {
    nativeId: tab.id,
    windowId: tab.windowId,
    index: tab.index ?? 0,
    url: tab.url ?? '',
    title: tab.title ?? '',
    faviconUrl: tab.favIconUrl || null,
    pinned: Boolean(tab.pinned),
    nativeGroupId: gid,
    active: Boolean(tab.active),
  };
}

export class ChromiumAdapter implements BrowserAdapter {
  readonly capabilities: BrowserCapabilities;
  private readonly ownPrefix: string;

  constructor() {
    this.ownPrefix = browser.runtime.getURL('');
    const hasTabGroups = typeof (browser as unknown as { tabGroups?: unknown }).tabGroups === 'object';
    this.capabilities = {
      nativeGroups: hasTabGroups && typeof browser.tabs.group === 'function',
      favicons: hasTabGroups && !/firefox/i.test(navigator.userAgent),
      sessionStorage: typeof browser.storage.session === 'object',
    };
  }

  private isOwnUrl(url: string): boolean {
    return this.ownPrefix !== '' && url.startsWith(this.ownPrefix);
  }

  async getLastFocusedWindowId(): Promise<number> {
    const win = await browser.windows.getLastFocused({ windowTypes: ['normal'] });
    if (typeof win?.id !== 'number') throw new Error('Не удалось определить активное окно браузера');
    return win.id;
  }

  async windowExists(windowId: number): Promise<boolean> {
    try {
      const win = await browser.windows.get(windowId, { populate: false });
      return typeof win?.id === 'number';
    } catch {
      return false;
    }
  }

  async listTabs(windowId: number): Promise<LiveTab[]> {
    const tabs = (await browser.tabs.query({ windowId })) as AnyTab[];
    const result: LiveTab[] = [];
    for (const tab of tabs) {
      const url = tab.url ?? '';
      if (this.isOwnUrl(url)) continue;
      const live = tabToLive(tab);
      if (live) result.push(live);
    }
    return result.sort((a, b) => a.index - b.index || a.nativeId - b.nativeId);
  }

  async listGroups(windowId: number): Promise<LiveGroup[]> {
    if (!this.capabilities.nativeGroups) return [];
    try {
      const groups = await browser.tabGroups.query({ windowId });
      return groups.map((g) => ({
        nativeId: g.id,
        title: g.title ?? '',
        color: isGroupColor(g.color) ? g.color : 'grey',
        collapsed: Boolean(g.collapsed),
      }));
    } catch (error) {
      console.error('WTabs: tabGroups.query failed', error);
      return [];
    }
  }

  async createTab(input: CreateTabInput): Promise<LiveTab> {
    const createProps: Record<string, unknown> = {
      windowId: input.windowId,
      active: input.active,
    };
    if (input.url !== undefined) createProps.url = input.url;
    const tab = (await browser.tabs.create(createProps)) as AnyTab;
    const live = tabToLive(tab);
    if (!live) throw new Error('Браузер не вернул созданную вкладку');
    return live;
  }

  async updateTab(nativeId: number, patch: { url?: string; pinned?: boolean }): Promise<void> {
    const update: Record<string, unknown> = {};
    if (patch.url !== undefined) update.url = patch.url;
    if (patch.pinned !== undefined) update.pinned = patch.pinned;
    if (Object.keys(update).length === 0) return;
    await browser.tabs.update(nativeId, update);
  }

  async removeTabs(nativeIds: number[]): Promise<void> {
    for (const id of nativeIds) {
      try {
        await browser.tabs.remove(id);
      } catch (error) {
        console.warn('WTabs: не удалось закрыть вкладку', id, error);
      }
    }
  }

  async moveTab(nativeId: number, index: number): Promise<void> {
    await browser.tabs.move(nativeId, { index });
  }

  async activateTab(nativeId: number): Promise<void> {
    const tab = (await browser.tabs.update(nativeId, { active: true })) as AnyTab | undefined;
    const windowId = typeof tab?.windowId === 'number' ? tab.windowId : undefined;
    if (windowId === undefined) return;
    try {
      await browser.windows.update(windowId, { focused: true });
    } catch (error) {
      console.warn('WTabs: не удалось сфокусировать окно вкладки', windowId, error);
    }
  }

  async ungroupTabs(nativeIds: number[]): Promise<void> {
    if (!this.capabilities.nativeGroups || nativeIds.length === 0) return;
    try {
      // Типы webextension-polyfill требуют непустой кортеж; массив проверен выше.
      const ungroup = browser.tabs.ungroup as unknown as (ids: number[]) => Promise<void>;
      await ungroup(nativeIds);
    } catch (error) {
      console.warn('WTabs: tabs.ungroup failed', error);
    }
  }

  async groupTabs(input: GroupTabsInput): Promise<number> {
    if (!this.capabilities.nativeGroups) throw new Error('Группы вкладок не поддерживаются этим браузером');
    const group = browser.tabs.group as unknown as (options: {
      tabIds: number[];
      createProperties: { windowId: number };
    }) => Promise<number>;
    const groupId = await group({
      tabIds: input.tabIds,
      createProperties: { windowId: input.windowId },
    });
    await browser.tabGroups.update(groupId, {
      title: input.title,
      color: input.color,
      collapsed: input.collapsed,
    });
    return groupId;
  }

  onChange(callback: () => void): () => void {
    const cleanups: Array<() => void> = [];
    const tabsEvents = browser.tabs;
    const onCreated = () => callback();
    const onRemoved = () => callback();
    const onMoved = () => callback();
    const onAttached = () => callback();
    const onDetached = () => callback();
    const onReplaced = () => callback();
    const onUpdated = (_tabId: number, changeInfo: object) => {
      if ('title' in changeInfo || 'url' in changeInfo || 'favIconUrl' in changeInfo || 'pinned' in changeInfo) {
        callback();
      }
    };
    tabsEvents.onCreated.addListener(onCreated);
    tabsEvents.onRemoved.addListener(onRemoved);
    tabsEvents.onMoved.addListener(onMoved);
    tabsEvents.onAttached.addListener(onAttached);
    tabsEvents.onDetached.addListener(onDetached);
    tabsEvents.onReplaced.addListener(onReplaced);
    tabsEvents.onUpdated.addListener(onUpdated);
    cleanups.push(() => {
      tabsEvents.onCreated.removeListener(onCreated);
      tabsEvents.onRemoved.removeListener(onRemoved);
      tabsEvents.onMoved.removeListener(onMoved);
      tabsEvents.onAttached.removeListener(onAttached);
      tabsEvents.onDetached.removeListener(onDetached);
      tabsEvents.onReplaced.removeListener(onReplaced);
      tabsEvents.onUpdated.removeListener(onUpdated);
    });

    if (this.capabilities.nativeGroups) {
      const tg = browser.tabGroups;
      const g = () => callback();
      tg.onCreated.addListener(g);
      tg.onUpdated.addListener(g);
      tg.onRemoved.addListener(g);
      tg.onMoved.addListener(g);
      cleanups.push(() => {
        tg.onCreated.removeListener(g);
        tg.onUpdated.removeListener(g);
        tg.onRemoved.removeListener(g);
        tg.onMoved.removeListener(g);
      });
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }

  onTabRemoved(callback: (nativeId: number) => void): () => void {
    const handler = (tabId: number) => callback(tabId);
    browser.tabs.onRemoved.addListener(handler);
    return () => browser.tabs.onRemoved.removeListener(handler);
  }
}

export const adapter: BrowserAdapter = new ChromiumAdapter();
