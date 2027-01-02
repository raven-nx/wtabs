// Состояние UI и действия. Единственный способ изменить данные — RPC-вызовы в Service Worker.
// См. docs/02-architecture.md §2.4 и docs/05-ui-spec.md.

import { computed, reactive } from 'vue';
import type { MoveDirection, MovePosition, MoveRequest } from '../core/move';
import type { TransferMode, TransferTarget } from '../core/transfer';
import { formatExportJson, migrateExportToCurrent } from '../core/export-format';
import type {
  ApplyReport,
  AutoSaveResult,
  CaptureReport,
  ExportFile,
  ImportReport,
  LocalSettings,
  MoveReport,
  Session,
  SessionDetails,
  SessionSummary,
  SessionSwitchResult,
  Snapshot,
  TabGroup,
  TabRecord,
  TrashBatch,
  TransferReport,
  ViewConfig,
} from '../core/types';
import {
  clearSelection as clearSelectionState,
  clickSelect,
  invertSelection as invertSelectionState,
  selectAll,
} from '../core/selection';
import type { ClickModifiers } from '../core/selection';
import { MAX_IMPORT_FILE_BYTES } from '../core/import';
import { buildPaneModel } from './derive';
import type { PaneModel } from './derive';
import { BackupBytesError, decodeBackupBytes, gzipBytes, isGzipSupported } from './export-bytes';
import { rpc, RpcCallError } from './rpc-client';
import {
  applyReportHeadline,
  batchesCount,
  captureToast,
  copiedToast,
  diffTotal,
  duplicatedGroupToast,
  duplicatedTabsToast,
  importDoneToast,
  movedToTrashToast,
  recordsCount,
  restoredToast,
  switchResultToast,
  t,
  transferToast,
} from './texts';
import type { RpcEventName } from '../service/rpc';

// ---------- Типы состояния ----------

export type BusyKind = 'capture' | 'apply' | 'switch' | 'import' | 'export' | null;
export type ToastKind = 'info' | 'success' | 'error';
export type FlagName = 'favorite' | 'read' | 'pinned';

export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

export type Dialog =
  | { kind: 'switch'; targetId: string }
  | { kind: 'apply' }
  | { kind: 'autosave-missing'; missing: Array<{ recordId: string; title: string; url: string }>; pending?: boolean; sessionId?: string; remember?: boolean }
  | { kind: 'apply-report'; title: string; report: ApplyReport; note?: string }
  | { kind: 'import'; file: ExportFile; fileName: string }
  | {
      kind: 'confirm';
      title: string;
      message: string;
      confirmLabel: string;
      danger: boolean;
      run: () => Promise<void>;
    };

interface UiState {
  snapshot: Snapshot | null;
  /** Просматриваемая сессия (локальное состояние UI, не БД и не storage). */
  viewedSessionId: string | null;
  /** Состав просматриваемой сессии, когда она отличается от активной. */
  viewedDetails: SessionDetails | null;
  viewedLoading: boolean;
  viewedError: string | null;
  /** Текст последней ошибки связи; null — связь есть. */
  loadError: string | null;
  busy: BusyKind;
  selected: Set<string>;
  anchorId: string | null;
  search: string;
  dialog: Dialog | null;
  pendingAutoSaveSwitch: string | null;
  pendingAutoSaveApply: boolean;
  trashOpen: boolean;
  /** Пакеты корзины; null — ещё не загружены (ленивая загрузка через RPC `getTrash`). */
  trashBatches: TrashBatch[] | null;
  trashLoading: boolean;
  /** Текст ошибки загрузки корзины; null — ошибки нет. */
  trashError: string | null;
  settingsOpen: boolean;
  editingTabId: string | null;
  editingGroupId: string | null;
  sidebarCollapsed: boolean;
  applyAddNewLive: boolean;
  toasts: Toast[];
}

export const state = reactive<UiState>({
  snapshot: null,
  viewedSessionId: null,
  viewedDetails: null,
  viewedLoading: false,
  viewedError: null,
  loadError: null,
  busy: null,
  selected: new Set<string>(),
  anchorId: null,
  search: '',
  dialog: null,
  pendingAutoSaveSwitch: null,
  pendingAutoSaveApply: false,
  trashOpen: false,
  trashBatches: null,
  trashLoading: false,
  trashError: null,
  settingsOpen: false,
  editingTabId: null,
  editingGroupId: null,
  sidebarCollapsed: false,
  applyAddNewLive: true,
  toasts: [],
});

const EMPTY_MODEL: PaneModel = {
  items: [],
  visibleIds: [],
  groupsById: new Map(),
  total: 0,
  shown: 0,
  pinnedCount: 0,
  hasQuery: false,
};

/** ID просматриваемой сессии; при старте и без выбора совпадает с активной. */
export function currentViewedId(): string | null {
  return state.viewedSessionId ?? state.snapshot?.activeSessionId ?? null;
}

/** Просматривается ли сейчас активная (браузерная) сессия. */
export function isViewingActive(): boolean {
  const snap = state.snapshot;
  if (!snap) return true;
  const viewed = currentViewedId();
  return viewed === null || viewed === snap.activeSessionId;
}

function viewedDetailsFor(): SessionDetails | null {
  const details = state.viewedDetails;
  if (!details) return null;
  return details.session.id === currentViewedId() ? details : null;
}

/** Записи просматриваемой сессии (для активной — из снимка). */
export const viewedTabs = computed<TabRecord[]>(() => {
  const snap = state.snapshot;
  if (!snap) return [];
  if (isViewingActive()) return snap.tabs;
  return viewedDetailsFor()?.tabs ?? [];
});

/** Группы просматриваемой сессии. */
export const viewedGroups = computed<TabGroup[]>(() => {
  const snap = state.snapshot;
  if (!snap) return [];
  if (isViewingActive()) return snap.groups;
  return viewedDetailsFor()?.groups ?? [];
});

/** Настройки вида просматриваемой сессии. */
export const viewedView = computed<ViewConfig | null>(() => {
  const snap = state.snapshot;
  if (!snap) return null;
  if (isViewingActive()) return snap.activeView;
  return viewedDetailsFor()?.view ?? null;
});

export const pane = computed<PaneModel>(() => {
  const snap = state.snapshot;
  if (!snap) return EMPTY_MODEL;
  return buildPaneModel(
    {
      tabs: viewedTabs.value,
      groups: viewedGroups.value,
      fields: snap.fields,
      missingIds: isViewingActive() ? snap.missingIds : [],
    },
    state.search,
    { pinnedCollapsed: viewedView.value?.pinnedCollapsed ?? false },
  );
});

/** Активная сессия (сводка) или null. */
export function activeSession(): SessionSummary | null {
  const snap = state.snapshot;
  if (!snap || !snap.activeSessionId) return null;
  return snap.sessions.find((s) => s.id === snap.activeSessionId) ?? null;
}

/** Просматриваемая сессия (сводка) или null. */
export function viewedSession(): SessionSummary | null {
  const snap = state.snapshot;
  const id = currentViewedId();
  if (!snap || !id) return null;
  return snap.sessions.find((s) => s.id === id) ?? null;
}

export function totalDiff(): number {
  const d = state.snapshot?.diff;
  return d ? diffTotal(d) : 0;
}

export function errorText(error: unknown): string {
  if (error instanceof RpcCallError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

// ---------- Тосты ----------

let toastSeq = 0;

export function toast(kind: ToastKind, text: string): void {
  const id = (toastSeq += 1);
  state.toasts.push({ id, kind, text });
  if (state.toasts.length > 4) state.toasts.splice(0, state.toasts.length - 4);
  setTimeout(() => dismissToast(id), kind === 'error' ? 8000 : 4500);
}

export function dismissToast(id: number): void {
  const index = state.toasts.findIndex((item) => item.id === id);
  if (index !== -1) state.toasts.splice(index, 1);
}

// ---------- Тема и UI-кит ----------

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyAppearance(settings: LocalSettings): void {
  if (typeof document === 'undefined') return;
  const resolved = settings.theme === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : settings.theme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.kit = settings.uiKit;
}

// ---------- Синхронизация снимка ----------

let refreshSeq = 0;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let initStarted = false;
let trashSeq = 0;

let viewedSeq = 0;

function pruneTransientState(): void {
  const ids = new Set(viewedTabs.value.map((tab) => tab.id));
  for (const id of [...state.selected]) {
    if (!ids.has(id)) state.selected.delete(id);
  }
  if (state.anchorId !== null && !ids.has(state.anchorId)) state.anchorId = null;
  if (state.editingTabId !== null && !ids.has(state.editingTabId)) state.editingTabId = null;
  if (
    state.editingGroupId !== null &&
    !viewedGroups.value.some((g) => g.id === state.editingGroupId)
  ) {
    state.editingGroupId = null;
  }
}

function applySnapshot(snap: Snapshot): void {
  state.snapshot = snap;
  state.loadError = null;

  if (
    state.viewedSessionId === null ||
    !snap.sessions.some((s) => s.id === state.viewedSessionId)
  ) {
    state.viewedSessionId = snap.activeSessionId;
  }
  if (state.viewedSessionId === snap.activeSessionId) {
    viewedSeq += 1;
    state.viewedDetails = null;
    state.viewedLoading = false;
    state.viewedError = null;
  }
  pruneTransientState();
  applyAppearance(snap.settings);
}

async function refreshViewedDetails(parentSeq?: number): Promise<void> {
  const snap = state.snapshot;
  const viewed = state.viewedSessionId;
  if (!snap || !viewed || viewed === snap.activeSessionId) {
    viewedSeq += 1;
    state.viewedDetails = null;
    state.viewedLoading = false;
    state.viewedError = null;
    pruneTransientState();
    return;
  }
  const seq = (viewedSeq += 1);
  state.viewedLoading = true;
  state.viewedError = null;
  try {
    const details = await rpc.call<SessionDetails>('getSessionDetails', { sessionId: viewed });
    if (seq !== viewedSeq || (parentSeq !== undefined && parentSeq !== refreshSeq)) return;
    state.viewedDetails = details;
  } catch (error) {
    if (seq !== viewedSeq || (parentSeq !== undefined && parentSeq !== refreshSeq)) return;
    state.viewedDetails = null;
    state.viewedError = errorText(error);
  } finally {
    if (seq === viewedSeq) state.viewedLoading = false;
  }
  if (seq === viewedSeq && (parentSeq === undefined || parentSeq === refreshSeq)) {
    pruneTransientState();
  }
}

export async function reloadViewed(): Promise<void> {
  await refreshViewedDetails();
}

/** Переключить только просматриваемую сессию (без смены активной и вкладок браузера). */
export async function viewSession(sessionId: string): Promise<void> {
  const snap = state.snapshot;
  if (!snap) return;
  if (!snap.sessions.some((s) => s.id === sessionId)) return;
  if ((state.viewedSessionId ?? snap.activeSessionId) === sessionId) return;
  state.viewedSessionId = sessionId;
  state.viewedDetails = null;
  state.selected = new Set<string>();
  state.anchorId = null;
  state.search = '';
  state.editingTabId = null;
  state.editingGroupId = null;
  await refreshViewedDetails();
}

async function refreshSnapshot(): Promise<boolean> {
  const seq = (refreshSeq += 1);
  try {
    const snap = await rpc.call<Snapshot>('getSnapshot');
    if (seq !== refreshSeq) return true;
    applySnapshot(snap);
    // Список пакетов не входит в снимок: пока корзина открыта, обновляем его вместе со счётчиком.
    if (state.trashOpen) void loadTrash(true);
    if (state.viewedSessionId !== snap.activeSessionId) {
      await refreshViewedDetails(seq);
    }
    return true;
  } catch (error) {
    if (seq !== refreshSeq) return true;
    state.loadError = errorText(error);
    return false;
  }
}

function scheduleEventRefresh(): void {
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshSnapshot();
  }, 120);
}

function onRpcEvent(event: RpcEventName): void {
  if (event === 'state-changed' || event === 'live-changed') scheduleEventRefresh();
}

/** Создаёт «Основную» и сразу считывает вкладки, если сессий ещё нет. */
async function bootstrapIfEmpty(): Promise<void> {
  if (!state.snapshot || state.snapshot.sessions.length > 0) return;
  state.busy = 'capture';
  try {
    const report = await rpc.call<CaptureReport>('capture');
    await refreshSnapshot();
    toast('success', `Создана сессия «Основная». ${captureToast(report)}`);
  } catch (error) {
    toast('error', errorText(error));
  } finally {
    state.busy = null;
  }
}

/** Запуск страницы приложения: подключение к SW, первый снимок, авто-создание сессии. */
export async function init(): Promise<void> {
  if (initStarted) return;
  initStarted = true;
  rpc.onEvent(onRpcEvent);
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', () => {
      const settings = state.snapshot?.settings;
      if (settings && settings.theme === 'system') applyAppearance(settings);
    });
  }
  const ok = await refreshSnapshot();
  if (ok) await bootstrapIfEmpty();
}

export async function retryConnect(): Promise<void> {
  state.loadError = null;
  const ok = await refreshSnapshot();
  if (ok) await bootstrapIfEmpty();
}

// ---------- Pull / Apply ----------

export async function capture(): Promise<void> {
  if (state.busy) return;
  state.busy = 'capture';
  try {
    const report = await rpc.call<CaptureReport>('capture');
    await refreshSnapshot();
    toast('success', captureToast(report));
  } catch (error) {
    toast('error', errorText(error));
  } finally {
    state.busy = null;
  }
}

export function requestApply(): void {
  const snap = state.snapshot;
  if (!snap || !snap.activeSessionId) {
    toast('error', 'Нет активной сессии.');
    return;
  }
  if (state.busy) return;
  if (totalDiff() === 0) {
    toast('info', 'Всё совпадает — применять нечего.');
    return;
  }
  const autoSave = snap.settings.autoSave;
  if (autoSave) {
    void (async () => {
      try {
        const res = await rpc.call<AutoSaveResult>('autoSave', { uiAvailable: true });
        if (res.missing && res.missing.length > 0 && snap.settings.autoSaveMissingPolicy === 'ask') {
          state.pendingAutoSaveApply = true;
          state.dialog = { kind: 'autosave-missing', missing: res.missing };
          return;
        }
        await runApply(false);
      } catch (e) {
        toast('error', errorText(e));
      }
    })();
    return;
  }
  if (snap.settings.confirmApply) {
    state.applyAddNewLive = true;
    state.dialog = { kind: 'apply' };
    return;
  }
  void runApply(false);
}

export async function runApply(addNewLive: boolean): Promise<void> {
  if (state.busy) return;
  state.dialog = null;
  state.busy = 'apply';
  try {
    const report = await rpc.call<ApplyReport>('apply', { addNewLive });
    await refreshSnapshot();
    const hasIssues = report.skipped.length > 0 || report.warnings.length > 0;
    if (hasIssues) {
      state.dialog = { kind: 'apply-report', title: t.applyReportTitleWarn, report };
    } else {
      toast('success', applyReportHeadline(report));
    }
  } catch (error) {
    toast('error', errorText(error));
  } finally {
    state.busy = null;
  }
}

// ---------- Сессии ----------

export async function createSession(name?: string): Promise<void> {
  if (state.busy) return;
  try {
    const session = await rpc.call<Session>('createSession', { name });
    await refreshSnapshot();
    toast('success', `Создана сессия «${session.name}».`);
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function renameSession(sessionId: string, name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (!trimmed) {
    toast('error', 'Название сессии не может быть пустым.');
    return false;
  }
  try {
    await rpc.call<Session>('renameSession', { sessionId, name: trimmed });
    await refreshSnapshot();
    return true;
  } catch (error) {
    toast('error', errorText(error));
    return false;
  }
}

export function requestSwitchSession(sessionId: string): void {
  const snap = state.snapshot;
  if (!snap || state.busy) return;
  if (snap.activeSessionId === sessionId) return;
  const target = snap.sessions.find((s) => s.id === sessionId);
  if (!target) {
    toast('error', 'Сессия не найдена.');
    return;
  }
  const autoSave = snap.settings.autoSave;
  if (autoSave) {
    void (async () => {
      try {
        const res = await rpc.call<AutoSaveResult>('autoSave', { uiAvailable: true });
        if (res.missing && res.missing.length > 0 && snap.settings.autoSaveMissingPolicy === 'ask') {
          state.dialog = { kind: 'autosave-missing', missing: res.missing };
          // после решения вызовет autoSaveResolve и runSwitch
          state.pendingAutoSaveSwitch = sessionId;
          return;
        }
        await runSwitch(sessionId, false);
      } catch (e) {
        toast('error', errorText(e));
      }
    })();
    return;
  }
  const mode = snap.settings.sessionSwitchMode;
  if (mode === 'ask') {
    state.dialog = { kind: 'switch', targetId: sessionId };
    return;
  }
  void runSwitch(sessionId, mode === 'save-and-switch');
}

export async function runSwitch(
  sessionId: string,
  saveCurrent: boolean,
  remember?: 'save-and-switch' | 'switch-without-saving',
): Promise<void> {
  if (state.busy) return;
  state.dialog = null;
  state.busy = 'switch';
  try {
    const result = await rpc.call<SessionSwitchResult>('switchSession', {
      sessionId,
      saveCurrent,
      rememberMode: remember,
    });
    state.selected = new Set<string>();
    state.anchorId = null;
    state.search = '';
    state.editingTabId = null;
    state.editingGroupId = null;
    state.viewedSessionId = result.sessionId;
    state.viewedDetails = null;
    await refreshSnapshot();
    const session = state.snapshot?.sessions.find((s) => s.id === result.sessionId);
    const report = result.apply;
    if (report && (report.skipped.length > 0 || report.warnings.length > 0)) {
      state.dialog = {
        kind: 'apply-report',
        title: `Сессия «${session?.name ?? ''}» активна`,
        report,
        note: result.capture ? captureToast(result.capture) : undefined,
      };
    } else {
      toast(
        'success',
        switchResultToast(session?.name ?? '', result.capture, report?.opened ?? 0, report?.closed ?? 0),
      );
    }
  } catch (error) {
    toast('error', errorText(error));
  } finally {
    state.busy = null;
  }
}

// ---------- Записи ----------

export async function setFlag(flag: FlagName, value: boolean, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    await rpc.call('setFlag', { ids: [...ids], flag, value });
    await refreshSnapshot();
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function toggleFlag(tab: TabRecord, flag: FlagName): Promise<void> {
  await setFlag(flag, !tab[flag], [tab.id]);
}

export function startRenameTab(id: string): void {
  state.editingGroupId = null;
  state.editingTabId = id;
}

export function startRenameGroup(id: string): void {
  state.editingTabId = null;
  state.editingGroupId = id;
}

export function cancelRename(): void {
  state.editingTabId = null;
  state.editingGroupId = null;
}

export async function renameTab(id: string, title: string): Promise<void> {
  state.editingTabId = null;
  const trimmed = title.trim();
  const tab = viewedTabs.value.find((item) => item.id === id);
  if (!trimmed) {
    toast('error', 'Название не может быть пустым.');
    return;
  }
  if (tab && tab.title === trimmed && tab.titleCustomized) return;
  try {
    await rpc.call('updateTab', { id, patch: { title: trimmed } });
    await refreshSnapshot();
  } catch (error) {
    toast('error', errorText(error));
    void refreshSnapshot();
  }
}

export async function deleteTabs(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const sessionId = currentViewedId();
  if (!sessionId) return;
  try {
    await rpc.call('deleteTabs', { ids: [...ids], sessionId });
    for (const id of ids) state.selected.delete(id);
    if (state.anchorId !== null && ids.includes(state.anchorId)) state.anchorId = null;
    await refreshSnapshot();
    toast('success', movedToTrashToast(ids.length));
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function duplicateTabs(ids: readonly string[], sessionIdOverride?: string): Promise<void> {
  if (ids.length === 0) return;
  const sessionId = sessionIdOverride ?? currentViewedId();
  if (!sessionId) return;
  try {
    const created = await rpc.call<TabRecord[]>('duplicateTabs', { ids: [...ids], sessionId });
    await refreshSnapshot();
    if (created.length > 0) toast('success', duplicatedTabsToast(created.length));
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function openRecord(id: string): Promise<void> {
  try {
    await rpc.call('openRecord', { id });
    await refreshSnapshot();
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function activateRecord(id: string): Promise<void> {
  try {
    await rpc.call('activateRecord', { id });
    await refreshSnapshot();
  } catch (error) {
    toast('error', errorText(error));
  }
}

// ---------- Перемещение ----------

export async function moveTabs(request: MoveRequest, sessionIdOverride?: string): Promise<void> {
  if (request.ids.length === 0) return;
  const sessionId = sessionIdOverride ?? currentViewedId();
  if (!sessionId) return;
  try {
    const report = await rpc.call<MoveReport>('moveTabs', { request, sessionId });
    await refreshSnapshot();
    if (report.reason) {
      toast('info', report.reason);
    } else if (report.skipped > 0) {
      toast('info', `Перемещено записей: ${report.moved}. Пропущено: ${report.skipped}.`);
    }
  } catch (error) {
    toast('error', errorText(error));
  }
}

export interface TransferToSessionParams {
  /** ID вкладок и групп исходной сессии. */
  ids: readonly string[];
  sessionId: string;
  targetSessionId: string;
  target: TransferTarget;
}

/**
 * Перенос (`move`) или копирование (`copy`) записей/групп между сессиями через RPC
 * `transferRecords`/`pasteTabs` (M5-05). Браузерные вкладки до Apply/switch не меняются.
 */
export async function transferToSession(
  params: TransferToSessionParams,
  mode: TransferMode,
): Promise<void> {
  if (params.ids.length === 0 || params.sessionId === params.targetSessionId) return;
  try {
    const method = mode === 'copy' ? 'pasteTabs' : 'transferRecords';
    const report = await rpc.call<TransferReport>(method, {
      mode,
      ids: [...params.ids],
      sessionId: params.sessionId,
      targetSessionId: params.targetSessionId,
      target: params.target,
    });
    await refreshSnapshot();
    if (report.tabs === 0 && report.groups === 0) {
      if (report.reason || report.skipped > 0) {
        toast('info', report.reason ?? 'Записи пропущены.');
      }
      return;
    }
    toast('success', transferToast(report, mode === 'copy'));
  } catch (error) {
    toast('error', errorText(error));
  }
}

export function moveSelected(direction: MoveDirection): void {
  const ids = selectedInOrder().map((tab) => tab.id);
  if (ids.length === 0) return;
  void moveTabs({ kind: 'relative', ids, direction });
}

export function moveSelectedToGroup(groupId: string | null, position: MovePosition = 'end'): void {
  const ids = selectedInOrder().map((tab) => tab.id);
  if (ids.length === 0) return;
  void moveTabs({ kind: 'group', ids, groupId, position });
}

export function moveSelectedToTop(position: MovePosition): void {
  const ids = selectedInOrder().map((tab) => tab.id);
  if (ids.length === 0) return;
  void moveTabs({ kind: 'top', ids, position });
}

export function moveSelectedToPinned(position: MovePosition): void {
  const ids = selectedInOrder().map((tab) => tab.id);
  if (ids.length === 0) return;
  void moveTabs({ kind: 'pinned', ids, position });
}

function legacyCopy(text: string): void {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(area);
  if (!ok) throw new Error('copy failed');
}

export async function copyLinks(ids: readonly string[]): Promise<void> {
  if (!state.snapshot || ids.length === 0) return;
  const wanted = new Set(ids);
  const model = pane.value;
  const visibleSet = new Set(model.visibleIds);
  const tabs = viewedTabs.value;
  const orderedIds = [
    ...model.visibleIds.filter((id) => wanted.has(id)),
    ...tabs.filter((tab) => wanted.has(tab.id) && !visibleSet.has(tab.id)).map((tab) => tab.id),
  ];
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const urls = orderedIds
    .map((id) => byId.get(id)?.url ?? '')
    .filter((url) => url.trim().length > 0);
  if (urls.length === 0) {
    toast('info', 'У выбранных записей нет ссылок.');
    return;
  }
  const text = urls.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('success', copiedToast(urls.length));
  } catch {
    try {
      legacyCopy(text);
      toast('success', copiedToast(urls.length));
    } catch {
      toast('error', 'Не удалось скопировать ссылки в буфер обмена.');
    }
  }
}

// ---------- Группы ----------

export async function updateGroup(
  groupId: string,
  patch: Partial<Pick<TabGroup, 'name' | 'color' | 'collapsed'>>,
): Promise<void> {
  try {
    await rpc.call('updateGroup', { groupId, patch });
    await refreshSnapshot();
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function toggleGroupCollapsed(group: TabGroup): Promise<void> {
  await updateGroup(group.id, { collapsed: !group.collapsed });
}

export async function duplicateGroup(groupId: string): Promise<void> {
  try {
    const result = await rpc.call<{ group: TabGroup; tabs: TabRecord[] }>('duplicateGroup', {
      groupId,
    });
    await refreshSnapshot();
    toast('success', duplicatedGroupToast(result.group.name, result.tabs.length));
  } catch (error) {
    toast('error', errorText(error));
  }
}

export async function renameGroup(groupId: string, name: string): Promise<void> {
  state.editingGroupId = null;
  const trimmed = name.trim();
  if (!trimmed) {
    toast('error', 'Название группы не может быть пустым.');
    return;
  }
  const group = viewedGroups.value.find((g) => g.id === groupId);
  if (group && group.name === trimmed) return;
  await updateGroup(groupId, { name: trimmed });
}

export function requestDeleteGroup(group: TabGroup): void {
  const count = viewedTabs.value.filter((tab) => tab.groupId === group.id).length;
  state.dialog = {
    kind: 'confirm',
    title: 'Удалить группу?',
    message: `Группа «${group.name}» и ${recordsCount(count)} будут перенесены в корзину. Вкладки в браузере останутся открытыми до применения.`,
    confirmLabel: 'Удалить группу',
    danger: true,
    run: async () => {
      await rpc.call('deleteGroup', { groupId: group.id });
      await refreshSnapshot();
      toast('success', `Группа «${group.name}» перенесена в корзину.`);
    },
  };
}

// ---------- Корзина ----------

/** Загрузить список пакетов корзины через RPC `getTrash`. force — перечитать даже при кеше. */
export async function loadTrash(force = false): Promise<void> {
  if (!force && (state.trashBatches !== null || state.trashLoading)) return;
  const seq = (trashSeq += 1);
  state.trashLoading = true;
  state.trashError = null;
  try {
    const batches = await rpc.call<TrashBatch[]>('getTrash');
    if (seq !== trashSeq) return;
    state.trashBatches = batches;
  } catch (error) {
    if (seq !== trashSeq) return;
    const message = errorText(error);
    if (state.trashBatches === null) state.trashError = message;
    else toast('error', message);
  } finally {
    if (seq === trashSeq) state.trashLoading = false;
  }
}

export function openTrash(): void {
  state.trashOpen = true;
  // Каждый показ начинается с загрузки: пока данных нет — рисуется состояние загрузки.
  state.trashBatches = null;
  state.trashError = null;
  void loadTrash(true);
}

export function closeTrash(): void {
  state.trashOpen = false;
}

export async function restoreTrash(batchId: string): Promise<void> {
  const batch = state.trashBatches?.find((b) => b.id === batchId);
  try {
    await rpc.call('restoreTrash', { batchId });
    await refreshSnapshot();
    toast('success', restoredToast(batch?.tabs.length ?? 0));
  } catch (error) {
    toast('error', errorText(error));
  }
}

export function requestClearTrash(): void {
  const snap = state.snapshot;
  const count = snap?.trashCount ?? 0;
  if (!snap || count === 0) return;
  state.dialog = {
    kind: 'confirm',
    title: 'Очистить корзину?',
    message: `${batchesCount(count)}. ${t.trashWillBeDeleted}`,
    confirmLabel: t.trashClear,
    danger: true,
    run: async () => {
      await rpc.call('clearTrash');
      await refreshSnapshot();
      toast('success', 'Корзина очищена.');
    },
  };
}

export async function confirmDialog(): Promise<void> {
  const dialog = state.dialog;
  if (!dialog || dialog.kind !== 'confirm') return;
  state.dialog = null;
  try {
    await dialog.run();
  } catch (error) {
    toast('error', errorText(error));
  }
}

export function closeDialog(): void {
  // Esc/закрытие = «Оставить как не открытые»
  const d = state.dialog;
  if (d && d.kind === 'autosave-missing') {
    void resolveAutoSaveMissing('keep', false);
    return;
  }
  state.dialog = null;
}

export async function resolveAutoSaveMissing(decision: 'trash' | 'keep', remember: boolean): Promise<void> {
  const d = state.dialog;
  const missing = d && d.kind === 'autosave-missing' ? d.missing : [];
  state.dialog = null;
  const target = state.pendingAutoSaveSwitch;
  state.pendingAutoSaveSwitch = null;
  const apply = state.pendingAutoSaveApply;
  state.pendingAutoSaveApply = false;
  try {
    await rpc.call('autoSaveResolve', { decision, remember, missingIds: missing.map((m) => m.recordId) });
    if (target) await runSwitch(target, false);
    else if (apply) await runApply(false);
  } catch (error) {
    toast('error', errorText(error));
  }
}

// ---------- Вид и настройки ----------

export async function updateView(patch: Partial<ViewConfig>): Promise<void> {
  const sessionId = currentViewedId();
  if (!sessionId) return;
  try {
    await rpc.call('updateView', { patch, sessionId });
    await refreshSnapshot();
  } catch (error) {
    toast('error', errorText(error));
  }
}

export function setViewMode(mode: ViewConfig['mode']): void {
  const view = viewedView.value;
  if (!view || view.mode === mode) return;
  void updateView({ mode });
}

export function togglePinnedCollapsed(): void {
  const view = viewedView.value;
  if (!view) return;
  void updateView({ pinnedCollapsed: !view.pinnedCollapsed });
}

export async function updateSettings(patch: Partial<LocalSettings>): Promise<void> {
  const snap = state.snapshot;
  if (snap) {
    // Оптимистично применяем тему/кит, чтобы интерфейс реагировал мгновенно.
    snap.settings = { ...snap.settings, ...patch };
    applyAppearance(snap.settings);
  }
  try {
    const settings = await rpc.call<LocalSettings>('updateSettings', { patch });
    if (state.snapshot) {
      state.snapshot.settings = settings;
      applyAppearance(settings);
    }
  } catch (error) {
    toast('error', errorText(error));
    await refreshSnapshot();
  }
}

export function cycleTheme(): void {
  const current = state.snapshot?.settings.theme ?? 'system';
  const next: LocalSettings['theme'] = current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system';
  void updateSettings({ theme: next });
}

// ---------- Экспорт / импорт ----------

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function backupFileName(date: Date, gzip = false): string {
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  return `wtabs-backup-${y}-${m}-${d}_${hh}${mm}.${gzip ? 'json.gz' : 'json'}`;
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function downloadJson(json: string, fileName: string): void {
  const blob = new Blob([json], { type: 'application/json' });
  downloadBlob(blob, fileName);
}

export async function exportData(): Promise<void> {
  if (state.busy) return;
  state.busy = 'export';
  try {
    const settings = state.snapshot?.settings;
    const includeTrash = settings?.includeTrashInExport ?? true;
    const pretty = settings?.prettyExport ?? true;
    const file = await rpc.call<ExportFile>('exportData', { includeTrash }, 60_000);
    // Один и тот же текст уходит и в gzip, и в обычный JSON (включая откат при ошибке сжатия).
    const json = formatExportJson(file, pretty);
    if (settings?.compressExport && isGzipSupported()) {
      try {
        const gz = await gzipBytes(new TextEncoder().encode(json));
        const name = backupFileName(new Date(), true);
        downloadBlob(new Blob([new Uint8Array(gz)], { type: 'application/gzip' }), name);
        toast('success', `Файл резервной копии сохранён: ${name}.`);
        return;
      } catch {
        toast('error', t.exportGzipFailed);
      }
    }
    const name = backupFileName(new Date());
    downloadJson(json, name);
    toast('success', `Файл резервной копии сохранён: ${name}.`);
  } catch (error) {
    toast('error', errorText(error));
  } finally {
    state.busy = null;
  }
}

export async function prepareImportFromFile(file: File): Promise<void> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    toast('error', t.importFileTooLarge);
    return;
  }
  let text: string;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    text = await decodeBackupBytes(bytes, MAX_IMPORT_FILE_BYTES);
  } catch (error) {
    if (error instanceof BackupBytesError) {
      toast('error', error.code === 'TOO_LARGE' ? t.importUnpackedTooLarge : t.importGzipInvalid);
    } else {
      toast('error', t.importReadFailed);
    }
    return;
  }
  prepareImportFromText(text, file.name);
}

export function prepareImportFromText(text: string, fileName: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    toast('error', t.importInvalidJson);
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    toast('error', t.importInvalidFormat);
    return;
  }
  const migrated = migrateExportToCurrent(parsed);
  if ('error' in migrated) {
    toast('error', migrated.error === 'IMPORT_VERSION' ? t.importInvalidVersion : t.importInvalidFormat);
    return;
  }
  const data = migrated.data;
  if (
    !data ||
    typeof data !== 'object' ||
    !Array.isArray(data.sessions) ||
    !Array.isArray(data.tabs) ||
    !Array.isArray(data.groups)
  ) {
    toast('error', 'Файл повреждён: отсутствуют обязательные разделы.');
    return;
  }
  state.dialog = { kind: 'import', file: migrated, fileName };
}

export async function confirmImport(): Promise<void> {
  const dialog = state.dialog;
  if (!dialog || dialog.kind !== 'import' || state.busy) return;
  state.busy = 'import';
  try {
    const report = await rpc.call<ImportReport>('importData', { file: dialog.file }, 60_000);
    state.dialog = null;
    state.selected = new Set<string>();
    state.anchorId = null;
    state.search = '';
    state.editingTabId = null;
    state.editingGroupId = null;
    state.viewedSessionId = null;
    state.viewedDetails = null;
    await refreshSnapshot();
    toast('success', importDoneToast(report));
  } catch (error) {
    toast('error', errorText(error));
  } finally {
    state.busy = null;
  }
}

// ---------- Выделение ----------

export function selectTab(id: string, modifiers: ClickModifiers = {}): void {
  const next = clickSelect(new Set(state.selected), state.anchorId, id, pane.value.visibleIds, modifiers);
  state.selected = next.selected;
  state.anchorId = next.anchorId;
}

export function selectAllVisible(): void {
  const next = selectAll(pane.value.visibleIds, state.anchorId);
  state.selected = next.selected;
  state.anchorId = next.anchorId;
}

export function clearSelection(): void {
  const next = clearSelectionState();
  state.selected = next.selected;
  state.anchorId = next.anchorId;
}

export function invertSelection(): void {
  const next = invertSelectionState(new Set(state.selected), pane.value.visibleIds);
  state.selected = next.selected;
  state.anchorId = next.anchorId;
}

export function applyMarquee(ids: readonly string[], additive: boolean): void {
  const next = additive ? new Set<string>([...state.selected, ...ids]) : new Set<string>(ids);
  state.selected = next;
  state.anchorId = null;
}

/** Выделенные записи в порядке отображения панели. */
export function selectedInOrder(): TabRecord[] {
  if (!state.snapshot) return [];
  const byId = new Map(viewedTabs.value.map((tab) => [tab.id, tab]));
  const out: TabRecord[] = [];
  for (const id of pane.value.visibleIds) {
    if (state.selected.has(id)) {
      const tab = byId.get(id);
      if (tab) out.push(tab);
    }
  }
  return out;
}
