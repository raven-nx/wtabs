import { defineConfig } from 'wxt';
import { APP_VERSION } from './src/shared/defaults';

export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    return {
      name: 'WTabs',
      description: 'Управление вкладками браузера через локальную базу данных',
      version: APP_VERSION,
      permissions: isFirefox
        ? ['tabs', 'storage', 'unlimitedStorage']
        : ['tabs', 'tabGroups', 'storage', 'unlimitedStorage', 'favicon'],
      action: {
        default_title: 'WTabs',
        default_icon: {
          16: 'icon/16.png',
          32: 'icon/32.png',
          48: 'icon/48.png',
          128: 'icon/128.png',
        },
      },
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'wtabs@wtabs.local',
                strict_min_version: '128.0',
              },
            },
          }
        : {}),
    };
  },
});
