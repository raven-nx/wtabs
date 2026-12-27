import type { BrowserAdapter, CreateTabInput, GroupTabsInput } from '../src/browser/adapter';
import type { LiveGroup, LiveTab } from '../src/core/types';

/** Минимальный фейковый адаптер браузера для интеграционных тестов сервиса. */
export class FakeAdapter implements BrowserAdapter {
  readonly capabilities = { nativeGroups: true, favicons: true, sessionStorage: true };
  readonly windowId = 1;
  liveTabs: LiveTab[] = [];
  liveGroups: LiveGroup[] = [];
  private nextNativeId = 1000;
  private nextGroupId = 500;

  async getLastFocusedWindowId(): Promise<number> {
    return this.windowId;
  }

  async windowExists(windowId: number): Promise<boolean> {
    return windowId === this.windowId;
  }

  async listTabs(windowId: number): Promise<LiveTab[]> {
    return this.liveTabs
      .filter((tab) => tab.windowId === windowId)
      .sort((a, b) => a.index - b.index || a.nativeId - b.nativeId);
  }

  async listGroups(_windowId: number): Promise<LiveGroup[]> {
    return this.liveGroups;
  }

  async createTab(input: CreateTabInput): Promise<LiveTab> {
    const live: LiveTab = {
      nativeId: (this.nextNativeId += 1),
      windowId: input.windowId,
      index: this.liveTabs.length,
      url: input.url ?? 'chrome://newtab/',
      title: '',
      faviconUrl: null,
      pinned: false,
      nativeGroupId: null,
      active: input.active,
    };
    this.liveTabs.push(live);
    return live;
  }

  async updateTab(nativeId: number, patch: { url?: string; pinned?: boolean }): Promise<void> {
    const tab = this.liveTabs.find((item) => item.nativeId === nativeId);
    if (!tab) return;
    if (patch.url !== undefined) tab.url = patch.url;
    if (patch.pinned !== undefined) tab.pinned = patch.pinned;
  }

  async removeTabs(nativeIds: number[]): Promise<void> {
    const set = new Set(nativeIds);
    this.liveTabs = this.liveTabs.filter((tab) => !set.has(tab.nativeId));
  }

  async moveTab(nativeId: number, index: number): Promise<void> {
    const tab = this.liveTabs.find((item) => item.nativeId === nativeId);
    if (tab) tab.index = index;
  }

  async activateTab(_nativeId: number): Promise<void> {}

  async ungroupTabs(nativeIds: number[]): Promise<void> {
    const set = new Set(nativeIds);
    for (const tab of this.liveTabs) {
      if (set.has(tab.nativeId)) tab.nativeGroupId = null;
    }
  }

  async groupTabs(_input: GroupTabsInput): Promise<number> {
    this.nextGroupId += 1;
    return this.nextGroupId;
  }

  onChange(_callback: () => void): () => void {
    return () => undefined;
  }

  onTabRemoved(_callback: (nativeId: number) => void): () => void {
    return () => undefined;
  }
}
