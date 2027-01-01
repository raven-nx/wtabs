import type { LocalSettings } from '../core/types';

export const DEFAULT_SESSION_NAME = 'Основная';

export const DEFAULT_SETTINGS: LocalSettings = {
  theme: 'system',
  uiKit: 'flat',
  sessionSwitchMode: 'ask',
  sessionDisplay: 'list',
  paneLayout: 1,
  confirmApply: true,
  includeTrashInExport: true,
  compressExport: false,
  prettyExport: true,
};

export const APP_VERSION = '0.3.0';

export const SESSION_SWITCH_MODES = ['ask', 'save-and-switch', 'switch-without-saving'] as const;
