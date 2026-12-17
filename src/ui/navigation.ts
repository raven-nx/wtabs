// Навигация UI: открытие страницы приложения WTabs (/app.html).
// Если вкладка приложения уже открыта — активируем её и её окно, иначе создаём новую.

import { browser } from 'wxt/browser';

type AnyTab = {
  id?: number;
  windowId?: number;
  url?: string;
  active?: boolean;
};

export function appPageUrl(): string {
  return browser.runtime.getURL('/app.html');
}

function isAppTabUrl(url: string | undefined, appUrl: string): boolean {
  if (!url) return false;
  return url === appUrl || url.startsWith(`${appUrl}#`) || url.startsWith(`${appUrl}?`);
}

/**
 * Открывает страницу приложения. Возвращает id вкладки, которая стала активной.
 * Ошибки браузера пробрасываются вызывающему — UI показывает тост.
 */
export async function openAppPage(): Promise<number | undefined> {
  const appUrl = appPageUrl();

  // Фильтруем вкладки вручную: не зависим от поддержки фильтра `url` в tabs.query.
  let existing: AnyTab[] = [];
  try {
    existing = (await browser.tabs.query({})) as AnyTab[];
  } catch {
    existing = [];
  }
  const candidates = existing.filter(
    (tab): tab is AnyTab & { id: number } =>
      typeof tab.id === 'number' && isAppTabUrl(tab.url, appUrl),
  );
  const target = candidates.find((tab) => tab.active) ?? candidates[0];

  if (target) {
    await browser.tabs.update(target.id, { active: true });
    if (typeof target.windowId === 'number') {
      try {
        await browser.windows.update(target.windowId, { focused: true });
      } catch {
        // Окно могло быть закрыто — вкладка всё равно активирована.
      }
    }
    return target.id;
  }

  const created = (await browser.tabs.create({ url: appUrl, active: true })) as AnyTab;
  return created.id;
}
