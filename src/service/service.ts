import type { BrowserAdapter } from '../browser/adapter';
import { planDuplicateGroup, planDuplicateTabs } from '../core/duplicate';
import type { DuplicateGroupResult } from '../core/duplicate';
import { createDefaultView, fallbackTitle } from '../core/fields';
import { normalizeExportFile, normalizeView } from '../core/import';
import { newId } from '../core/ids';
import { planMove } from '../core/move';
import type { MoveRequest } from '../core/move';
import {
  assignSequentialKeys,
  compareBySortKey,
  keyAfter,
  maxKey,
  sortByKey,
} from '../core/order';
import { planSessionRebalance } from '../core/rebalance';
import { planTransfer } from '../core/transfer';
import type { TransferMode, TransferRequest, TransferTarget } from '../core/transfer';
import { buildFlatOrder, isNewTabUrl, isOpenableUrl, isRestorableUrl, unrestorableReason } from '../core/plan';
import { pullSession } from '../core/pull';
import { computeDiff, matchSessionToLive } from '../core/reconcile';
import { planAutoSave } from '../core/autosave';
import { searchTabsAcrossSessions } from '../core/search';
import type { SearchResult } from '../core/search';
import { planTrashCleanup, tombstonesForBatch } from '../core/trash';
import {
  countExportData,
  EXPORT_FORMAT,
  EXPORT_SCHEMA_VERSION,
} from '../core/export-format';
import type { ExportFileV2 } from '../core/export-format';
import { isGroupColor, isUiKit } from '../core/types';
import type {
  ApplyReport,
  AutoSaveMissingPolicy,
  AutoSaveResult,
  CaptureReport,
  ImportReport,
  LiveGroup,
  LiveTab,
  LocalSettings,
  MoveReport,
  RuntimeState,
  Session,
  SessionDetails,
  SessionSwitchMode,
  SessionSwitchResult,
  SessionSummary,
  Snapshot,
  TabGroup,
  TabRecord,
  Tombstone,
  TransferReport,
  TrashBatch,
  ViewConfig,
} from '../core/types';
import { APP_VERSION, DEFAULT_SESSION_NAME } from '../shared/defaults';
import { ensureSchemaVersion, getDb } from '../storage/db';
import * as repo from '../storage/repositories';
import { ServiceError } from './rpc';

// ---------- вспомогательные функции ----------

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ServiceError('VALIDATION', `Поле «${name}» обязательно`);
  }
  return value;
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function tabsLabel(n: number): string {
  return `${n} ${plural(n, 'вкладка', 'вкладки', 'вкладок')}`;
}

function isSessionSwitchMode(value: unknown): value is SessionSwitchMode {
  return value === 'ask' || value === 'save-and-switch' || value === 'switch-without-saving';
}

function isAutoSaveMissingPolicy(value: unknown): value is AutoSaveMissingPolicy {
  return value === 'ask' || value === 'trash' || value === 'keep';
}

function optionalSessionId(p: Record<string, unknown>): string | undefined {
  if (!('sessionId' in p) || p.sessionId === undefined) return undefined;
  return requireString(p.sessionId, 'sessionId');
}

function maxTopKey(tabs: readonly TabRecord[], groups: readonly TabGroup[]): string | null {
  return maxKey([
    ...tabs.filter((t) => !t.pinned && t.groupId === null).map((t) => ({ sortKey: t.sortKey })),
    ...groups.map((g) => ({ sortKey: g.sortKey })),
  ]);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Валидация запроса на перемещение записей из RPC. */
function parseMoveRequest(raw: unknown): MoveRequest | null {
  const o = asObject(raw);
  const ids = Array.isArray(o.ids)
    ? [...new Set(o.ids.filter((x): x is string => typeof x === 'string' && x.length > 0))]
    : [];
  if (ids.length === 0) return null;
  const position = o.position === 'start' || o.position === 'end' ? o.position : null;
  switch (o.kind) {
    case 'relative': {
      const direction = o.direction;
      if (direction === 'up' || direction === 'down' || direction === 'start' || direction === 'end') {
        return { kind: 'relative', ids, direction };
      }
      return null;
    }
    case 'before':
    case 'after':
      if (typeof o.anchorId === 'string' && o.anchorId.length > 0) {
        return { kind: o.kind, ids, anchorId: o.anchorId };
      }
      return null;
    case 'group': {
      if (!position) return null;
      if (o.groupId === null) return { kind: 'group', ids, groupId: null, position };
      if (typeof o.groupId === 'string' && o.groupId.length > 0) {
        return { kind: 'group', ids, groupId: o.groupId, position };
      }
      return null;
    }
    case 'top':
    case 'pinned':
      return position ? { kind: o.kind, ids, position } : null;
    default:
      return null;
  }
}

/** Валидация цели переноса/копирования между сессиями из RPC. */
function parseTransferTarget(raw: unknown): TransferTarget | null {
  const o = asObject(raw);
  const position = o.position === 'start' || o.position === 'end' ? o.position : null;
  switch (o.kind) {
    case 'top':
      return position ? { kind: 'top', position } : null;
    case 'group':
      if (!position || typeof o.groupId !== 'string' || o.groupId.length === 0) return null;
      return { kind: 'group', groupId: o.groupId, position };
    case 'before':
    case 'after':
      if (typeof o.anchorId === 'string' && o.anchorId.length > 0) {
        return { kind: o.kind, anchorId: o.anchorId };
      }
      return null;
    default:
      return null;
  }
}

// ---------- сервис ----------

export class WTabsService {
  private readonly adapter: BrowserAdapter;
  private readonly ready: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  /** Флаг в памяти экземпляра SW: автоочистка корзины при первом handle после пробуждения. */
  private startupPruneDone = false;

  constructor(adapter: BrowserAdapter) {
    this.adapter = adapter;
    this.ready = ensureSchemaVersion();
  }

  /** Все команды выполняются последовательно (single writer). */
  handle(method: string, params?: unknown): Promise<unknown> {
    return this.enqueue(async () => {
      await this.ready;
      if (!this.startupPruneDone) {
        await this.pruneTrashInternal();
        this.startupPruneDone = true;
      }
      return this.dispatch(method, params);
    });
  }

  /** Убрать привязки закрытой вкладки (вызывается по событию tabs.onRemoved). */
  pruneNativeTab(nativeId: number): Promise<void> {
    return this.enqueue(async () => {
      await this.ready;
      const runtime = await repo.getRuntime();
      let changed = false;
      for (const [recordId, nid] of Object.entries(runtime.bindings)) {
        if (nid === nativeId) {
          delete runtime.bindings[recordId];
          changed = true;
        }
      }
      for (const [recordId, nid] of Object.entries(runtime.orphanBindings)) {
        if (nid === nativeId) {
          delete runtime.orphanBindings[recordId];
          changed = true;
        }
      }
      if (changed) await repo.saveRuntime(runtime);
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    const p = asObject(params);
    switch (method) {
      case 'getSnapshot':
        return this.getSnapshot();
      case 'getTrash':
        return this.getTrashInternal();
      case 'getSessionDetails':
        return this.getSessionDetailsInternal(requireString(p.sessionId, 'sessionId'));
      case 'searchRecords':
        return this.searchRecords(requireString(p.query, 'query'));
      case 'capture':
        return this.captureInternal();
      case 'apply': {
        const settings = await repo.getSettings();
        if (settings.autoSave) await this.autosaveInternal(false);
        return this.applyInternal(p.addNewLive === true);
      }
      case 'createSession':
        return this.createSessionInternal(typeof p.name === 'string' ? p.name : undefined);
      case 'renameSession':
        return this.renameSession(requireString(p.sessionId, 'sessionId'), requireString(p.name, 'name'));
      case 'switchSession': {
        const sessionId = requireString(p.sessionId, 'sessionId');
        const saveCurrent = Boolean(p.saveCurrent);
        const rememberMode = p.rememberMode;
        if (isSessionSwitchMode(rememberMode)) await repo.saveSettings({ sessionSwitchMode: rememberMode });
        return this.switchSession(sessionId, saveCurrent);
      }
      case 'updateTab':
        return this.updateTabInternal(requireString(p.id, 'id'), asObject(p.patch));
      case 'setFlag':
        return this.setFlag(asObject(params));
      case 'deleteTabs':
        return this.deleteTabs(p.ids, optionalSessionId(p));
      case 'deleteGroup':
        return this.deleteGroup(requireString(p.groupId, 'groupId'));
      case 'updateGroup':
        return this.updateGroup(requireString(p.groupId, 'groupId'), asObject(p.patch));
      case 'duplicateTabs':
        return this.duplicateTabs(p.ids, optionalSessionId(p));
      case 'duplicateGroup':
        return this.duplicateGroup(requireString(p.groupId, 'groupId'));
      case 'restoreTrash':
        return this.restoreTrash(requireString(p.batchId, 'batchId'));
      case 'clearTrash':
        return this.clearTrash();
      case 'openRecord':
        return this.openRecord(requireString(p.id, 'id'));
      case 'activateRecord':
        return this.activateRecord(requireString(p.id, 'id'));
      case 'moveTabs':
        return this.moveTabs(p.request, optionalSessionId(p));
      case 'transferRecords':
        return this.transferRecords(p);
      case 'pasteTabs':
        return this.transferRecords(p, 'copy');
      case 'updateView':
        return this.updateView(asObject(p.patch), optionalSessionId(p));
      case 'updateSettings':
        return this.updateSettings(asObject(p.patch));
      case 'autoSave': {
        const uiAvailable = p.uiAvailable === true;
        return this.autosaveInternal(uiAvailable);
      }
      case 'autoSaveResolve': {
        const decision = p.decision === 'trash' ? 'trash' : 'keep';
        const remember = Boolean(p.remember);
        const pending = p.pending === true;
        const sessionId = typeof p.sessionId === 'string' ? p.sessionId : undefined;
        const missingIds = Array.isArray(p.missingIds) ? p.missingIds.filter((x): x is string => typeof x === 'string') : undefined;
        return this.autosaveResolveInternal(decision, remember, pending, sessionId, missingIds);
      }
      case 'exportData':
        return this.exportData(p.includeTrash !== false);
      case 'importData':
        return this.importData(p.file);
      default:
        throw new ServiceError('VALIDATION', `Неизвестный метод: ${method}`);
    }
  }

  // ---------- сессии ----------

  private async createSessionInternal(name?: string): Promise<Session> {
    const sessions = sortByKey(await repo.getAllSessions());
    const ts = Date.now();
    const session: Session = {
      id: newId(),
      name: name?.trim() || (sessions.length === 0 ? DEFAULT_SESSION_NAME : `Сессия ${sessions.length + 1}`),
      sortKey: keyAfter(sessions.length ? sessions[sessions.length - 1]!.sortKey : null),
      createdAt: ts,
      updatedAt: ts,
      lastCapturedAt: null,
      lastAppliedAt: null,
      view: createDefaultView(),
    };
    await repo.putSession(session);
    return session;
  }

  private async ensureActiveSession(): Promise<Session> {
    const sessions = sortByKey(await repo.getAllSessions());
    const activeId = await repo.getActiveSessionId();
    let session = sessions.find((s) => s.id === activeId);
    if (!session) {
      session = sessions.length > 0 ? sessions[0]! : await this.createSessionInternal();
      await repo.setActiveSessionId(session.id);
    }
    return session;
  }

  private async getActiveSession(): Promise<Session | null> {
    const activeId = await repo.getActiveSessionId();
    if (!activeId) return null;
    return (await repo.getSession(activeId)) ?? null;
  }

  private async renameSession(sessionId: string, name: string): Promise<Session> {
    const session = await repo.getSession(sessionId);
    if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    const next: Session = { ...session, name: name.trim(), updatedAt: Date.now() };
    await repo.putSession(next);
    return next;
  }

  /** Read-only состав произвольной сессии для просмотра/раскрытия. */
  private async getSessionDetailsInternal(sessionId: string): Promise<SessionDetails> {
    const session = await repo.getSession(sessionId);
    if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(sessionId),
      repo.getGroupsBySession(sessionId),
    ]);
    return {
      session,
      groups: sortByKey(groups),
      tabs: [...tabs].sort(compareBySortKey),
      view: session.view ?? null,
    };
  }

  /** Read-only поиск записей по всем сессиям (M5-03): не меняет БД и не рассылает события. */
  private async searchRecords(query: string): Promise<SearchResult[]> {
    const trimmed = query.trim();
    if (trimmed.length === 0) return [];
    const [sessions, groups, tabs] = await Promise.all([
      repo.getAllSessions(),
      repo.getAllGroups(),
      repo.getAllTabs(),
    ]);
    return searchTabsAcrossSessions({ sessions, groups, tabs, query: trimmed });
  }

  private async switchSession(sessionId: string, saveCurrent: boolean): Promise<SessionSwitchResult> {
    const target = await repo.getSession(sessionId);
    if (!target) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    const currentId = await repo.getActiveSessionId();
    if (currentId === target.id) {
      return { changed: false, sessionId: target.id, capture: null, apply: null };
    }

    const settings = await repo.getSettings();
    let capture: CaptureReport | null = null;
    if (settings.autoSave) {
      // Автосохранение главнее режимов ask/save-and-switch/switch-without-saving:
      // диалог «Сохранить?» не показывается; новые/изменённые вкладки сохраняются,
      // отсутствующие обрабатываются по политике (при ask — отложенный вопрос).
      await this.autosaveInternal(false);
    } else if (saveCurrent) {
      const current = await this.getActiveSession();
      if (current) capture = await this.captureInternal();
    }

    await repo.setActiveSessionId(target.id);
    const runtime = await repo.getRuntime();
    runtime.bindings = {};
    runtime.groupBindings = {};
    runtime.orphanBindings = {};
    await repo.saveRuntime(runtime);

    const apply = await this.applyInternal(false);
    return { changed: true, sessionId: target.id, capture, apply };
  }

  // ---------- живое состояние ----------

  private async ensureManagedWindowId(): Promise<number> {
    const runtime = await repo.getRuntime();
    if (runtime.managedWindowId !== null) {
      const exists = await this.adapter.windowExists(runtime.managedWindowId);
      if (exists) return runtime.managedWindowId;
    }
    const id = await this.adapter.getLastFocusedWindowId();
    runtime.managedWindowId = id;
    runtime.bindings = {};
    runtime.groupBindings = {};
    runtime.orphanBindings = {};
    await repo.saveRuntime(runtime);
    return id;
  }

  private async readLive(): Promise<{
    windowId: number;
    live: LiveTab[];
    liveGroups: LiveGroup[];
    runtime: RuntimeState;
  }> {
    const windowId = await this.ensureManagedWindowId();
    const [live, liveGroups] = await Promise.all([
      this.adapter.listTabs(windowId),
      this.adapter.listGroups(windowId),
    ]);
    const runtime = await repo.getRuntime();
    return { windowId, live, liveGroups, runtime };
  }

  private orphanIdSet(runtime: RuntimeState): Set<number> {
    return new Set(Object.values(runtime.orphanBindings));
  }

  // ---------- Pull ----------

  private async captureInternal(): Promise<CaptureReport> {
    const session = await this.ensureActiveSession();
    const { live, liveGroups, runtime } = await this.readLive();
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);

    const result = pullSession({
      session,
      tabs,
      groups,
      live,
      liveGroups,
      bindings: runtime.bindings,
      groupBindings: runtime.groupBindings,
      ignoredNativeIds: this.orphanIdSet(runtime),
      now: Date.now(),
    });

    const db = await getDb();
    const tx = db.transaction(['sessions', 'tabs', 'groups'], 'readwrite');
    void tx.objectStore('sessions').put(result.session);
    for (const tab of result.tabs) void tx.objectStore('tabs').put(tab);
    for (const group of result.groups) void tx.objectStore('groups').put(group);
    await tx.done;

    // Pull пересобирает ключи, но перебалансировка остаётся страховкой инвариантов.
    await this.rebalanceSessionIfNeeded(session.id);

    runtime.bindings = result.bindings;
    runtime.groupBindings = result.groupBindings;
    const liveIds = new Set(live.map((t) => t.nativeId));
    for (const [recordId, nativeId] of Object.entries(runtime.orphanBindings)) {
      if (!liveIds.has(nativeId)) delete runtime.orphanBindings[recordId];
    }
    await repo.saveRuntime(runtime);
    return result.report;
  }

  // ---------- Автосохранение (M5-08) ----------

  private async autosaveInternal(uiAvailable = false): Promise<AutoSaveResult> {
    const session = await this.ensureActiveSession();
    const { live, liveGroups, runtime } = await this.readLive();
    const [tabs, groups, settings] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
      repo.getSettings(),
    ]);

    const plan = planAutoSave({
      session,
      tabs,
      groups,
      live,
      liveGroups,
      bindings: runtime.bindings,
      groupBindings: runtime.groupBindings,
      ignoredNativeIds: this.orphanIdSet(runtime),
      now: Date.now(),
    });

    if (plan.changed) {
      const db = await getDb();
      const tx = db.transaction(['sessions', 'tabs', 'groups'], 'readwrite');
      void tx.objectStore('sessions').put(plan.session);
      for (const tab of plan.tabs) void tx.objectStore('tabs').put(tab);
      for (const group of plan.groups) void tx.objectStore('groups').put(group);
      await tx.done;
      await this.rebalanceSessionIfNeeded(session.id);
    }

    runtime.bindings = plan.bindings;
    runtime.groupBindings = plan.groupBindings;
    const liveIds = new Set(live.map((t) => t.nativeId));
    for (const [recordId, nativeId] of Object.entries(runtime.orphanBindings)) {
      if (!liveIds.has(nativeId)) delete runtime.orphanBindings[recordId];
    }

    const missingInfo = plan.missing.map((t) => ({ recordId: t.id, title: t.title, url: t.url }));

    let trashed = 0;
    const policy = settings.autoSaveMissingPolicy;
    if (plan.missing.length > 0) {
      if (policy === 'trash') {
        if (plan.missingTrashBatch) {
          await repo.putTrashBatch(plan.missingTrashBatch);
          await this.pruneTrashInternal();
        }
        const db = await getDb();
        const tx = db.transaction(['tabs'], 'readwrite');
        for (const t of plan.missing) void tx.objectStore('tabs').delete(t.id);
        await tx.done;
        for (const t of plan.missing) delete runtime.bindings[t.id];
        trashed = plan.missing.length;
      } else if (policy === 'ask' && !uiAvailable) {
        runtime.pendingAutoSavePrompt = {
          sessionId: session.id,
          missing: missingInfo,
          createdAt: Date.now(),
        };
      }
      // policy 'keep' и ask+uiAvailable: записи остаются, ничего не удаляем.
    } else {
      if (runtime.pendingAutoSavePrompt?.sessionId === session.id) {
        runtime.pendingAutoSavePrompt = null;
      }
    }

    if (plan.missing.length > 0 && policy === 'ask' && uiAvailable) {
      if (runtime.pendingAutoSavePrompt?.sessionId === session.id) runtime.pendingAutoSavePrompt = null;
    }

    await repo.saveRuntime(runtime);

    const deferred = !uiAvailable && policy === 'ask' && plan.missing.length > 0;
    return {
      changed: plan.changed,
      added: plan.added.length,
      updated: plan.updated.length,
      missing: missingInfo,
      trashed,
      deferred,
      policy,
    };
  }

  private async autosaveResolveInternal(
    decision: 'trash' | 'keep',
    remember: boolean,
    pending: boolean,
    sessionId?: string,
    missingIds?: string[],
  ): Promise<{ trashed: number; kept: number }> {
    let targetSessionId = sessionId;
    const runtime = await repo.getRuntime();
    if (pending || runtime.pendingAutoSavePrompt) {
      targetSessionId = runtime.pendingAutoSavePrompt?.sessionId ?? targetSessionId;
    }
    if (!targetSessionId) {
      const active = await repo.getActiveSessionId();
      if (!active) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
      targetSessionId = active;
    }

    const session = await repo.getSession(targetSessionId);
    if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');

    if (remember) {
      await repo.saveSettings({ autoSaveMissingPolicy: decision === 'trash' ? 'trash' : 'keep' });
    }

    // Пересчитываем отсутствующие записи текущего состояния.
    const { live, liveGroups } = await this.readLive();
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);
    const plan = planAutoSave({
      session,
      tabs,
      groups,
      live,
      liveGroups,
      bindings: runtime.bindings,
      groupBindings: runtime.groupBindings,
      ignoredNativeIds: this.orphanIdSet(runtime),
      now: Date.now(),
    });

    let missing = plan.missing;
    if (missingIds && missingIds.length > 0) {
      const set = new Set(missingIds);
      missing = missing.filter((t) => set.has(t.id));
    }

    let trashed = 0;
    if (decision === 'trash' && missing.length > 0) {
      // собрать пакет корзины из отсутствующих
      const ts = Date.now();
      const batchTabs = missing.map((t) => ({ ...t }));
      const batch: TrashBatch = {
        id: newId(),
        createdAt: ts,
        label: `Удалены автосохранением (${tabsLabel(missing.length)})`,
        originSessionId: session.id,
        originSessionName: session.name,
        groups: [],
        tabs: batchTabs,
      };
      await repo.putTrashBatch(batch);
      await this.pruneTrashInternal();
      const db = await getDb();
      const tx = db.transaction(['tabs'], 'readwrite');
      for (const t of missing) void tx.objectStore('tabs').delete(t.id);
      await tx.done;
      for (const t of missing) delete runtime.bindings[t.id];
      trashed = missing.length;
    }

    // очистить отложенный вопрос
    runtime.pendingAutoSavePrompt = null;
    await repo.saveRuntime(runtime);

    return { trashed, kept: decision === 'keep' ? missing.length : 0 };
  }

  // ---------- Apply ----------

  private async applyInternal(addNewLive: boolean): Promise<ApplyReport> {
    const session = await this.getActiveSession();
    if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');

    if (addNewLive) {
      const probeCtx = await this.readLive();
      const probeTabs = await repo.getTabsBySession(session.id);
      const probe = matchSessionToLive(
        probeTabs,
        probeCtx.live,
        probeCtx.runtime.bindings,
        this.orphanIdSet(probeCtx.runtime),
      );
      if (probe.newLive.length > 0) await this.captureInternal();
    }

    const { windowId, live, runtime } = await this.readLive();
    const [freshSession, tabs, groups] = await Promise.all([
      repo.getSession(session.id),
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);
    const activeSession = freshSession ?? session;
    const orphanIds = this.orphanIdSet(runtime);
    const matched = matchSessionToLive(tabs, live, runtime.bindings, orphanIds);
    const bindings: Record<string, number> = { ...matched.effectiveBindings };
    const desired = buildFlatOrder(tabs, groups);
    const ts = Date.now();
    const report: ApplyReport = {
      closed: 0,
      opened: 0,
      grouped: 0,
      pinnedUpdated: 0,
      skipped: [],
      warnings: [],
    };

    // 1. Лишние реальные вкладки: снимок в корзину и закрытие.
    if (matched.newLive.length > 0) {
      const snapshotTabs: TabRecord[] = matched.newLive.map((lt) => {
        const title = lt.title.trim() || fallbackTitle(lt.url);
        return {
          id: newId(),
          sessionId: activeSession.id,
          groupId: null,
          url: lt.url,
          title,
          originalTitle: title,
          titleCustomized: false,
          faviconUrl: lt.faviconUrl,
          sortKey: '',
          pinned: lt.pinned,
          favorite: false,
          read: false,
          custom: {},
          createdAt: ts,
          updatedAt: ts,
        };
      });
      assignSequentialKeys(snapshotTabs);
      const batch: TrashBatch = {
        id: newId(),
        createdAt: ts,
        label: `Закрыты при применении (${tabsLabel(matched.newLive.length)})`,
        originSessionId: activeSession.id,
        originSessionName: activeSession.name,
        groups: [],
        tabs: snapshotTabs,
      };
      await repo.putTrashBatch(batch);
      await this.pruneTrashInternal();
      await this.adapter.removeTabs(matched.newLive.map((t) => t.nativeId));
      report.closed += matched.newLive.length;
    }

    // Вкладки-сироты (записи удалены в корзину, реальные вкладки ждут закрытия).
    const liveNativeIds = new Set(live.map((t) => t.nativeId));
    const orphansAlive = Object.values(runtime.orphanBindings).filter((nid) => liveNativeIds.has(nid));
    if (orphansAlive.length > 0) {
      await this.adapter.removeTabs(orphansAlive);
      report.closed += orphansAlive.length;
    }
    const orphansClosed = new Set(orphansAlive);
    for (const [recordId, nid] of Object.entries(runtime.orphanBindings)) {
      if (orphansClosed.has(nid) || !liveNativeIds.has(nid)) delete runtime.orphanBindings[recordId];
    }

    // 2. Навигация у сопоставленных записей с другим URL.
    for (const rec of desired) {
      const lt = matched.matches.get(rec.id);
      if (!lt) continue;
      if (
        lt.url !== rec.url &&
        rec.url.trim() !== '' &&
        !isNewTabUrl(rec.url) &&
        isRestorableUrl(rec.url)
      ) {
        try {
          await this.adapter.updateTab(lt.nativeId, { url: rec.url });
        } catch (error) {
          report.warnings.push(`Не удалось перейти к ${rec.url}: ${errorMessage(error)}`);
        }
      }
    }

    // 3. Создание отсутствующих вкладок.
    for (const rec of desired) {
      if (bindings[rec.id] !== undefined) continue;
      if (!isRestorableUrl(rec.url)) {
        report.skipped.push({
          recordId: rec.id,
          url: rec.url,
          reason: unrestorableReason(rec.url) ?? 'Некорректный URL',
        });
        continue;
      }
      try {
        const liveTab = isNewTabUrl(rec.url)
          ? await this.adapter.createTab({ windowId, active: false })
          : await this.adapter.createTab({ windowId, url: rec.url, active: false });
        bindings[rec.id] = liveTab.nativeId;
        report.opened += 1;
      } catch (error) {
        report.skipped.push({ recordId: rec.id, url: rec.url, reason: errorMessage(error) });
      }
    }

    const openedRecords = desired.filter((rec) => bindings[rec.id] !== undefined);

    // 4. Закрепление.
    for (const rec of openedRecords) {
      const nativeId = bindings[rec.id]!;
      const lt = matched.matches.get(rec.id);
      const currentPinned = lt ? lt.pinned : false;
      if (currentPinned !== rec.pinned) {
        try {
          await this.adapter.updateTab(nativeId, { pinned: rec.pinned });
          report.pinnedUpdated += 1;
        } catch (error) {
          report.warnings.push(`Не удалось изменить закрепление вкладки: ${errorMessage(error)}`);
        }
      }
    }

    // 5. Снять нативные группы перед пересборкой.
    await this.adapter.ungroupTabs(openedRecords.map((rec) => bindings[rec.id]!));

    // 6. Порядок: каждая вкладка последовательно ставится на свою позицию.
    for (let i = 0; i < openedRecords.length; i += 1) {
      const nativeId = bindings[openedRecords[i]!.id]!;
      try {
        await this.adapter.moveTab(nativeId, i);
      } catch (error) {
        report.warnings.push(`Не удалось переместить вкладку: ${errorMessage(error)}`);
      }
    }

    // 7. Группы.
    const newGroupBindings: Record<string, number> = {};
    if (this.adapter.capabilities.nativeGroups) {
      for (const group of groups) {
        const tabIds = openedRecords
          .filter((rec) => rec.groupId === group.id && !rec.pinned)
          .map((rec) => bindings[rec.id]!);
        if (tabIds.length === 0) continue;
        try {
          const nativeGroupId = await this.adapter.groupTabs({
            windowId,
            tabIds,
            title: group.name,
            color: group.color,
            collapsed: group.collapsed,
          });
          newGroupBindings[group.id] = nativeGroupId;
          report.grouped += 1;
        } catch (error) {
          report.warnings.push(`Не удалось создать группу «${group.name}»: ${errorMessage(error)}`);
        }
      }
    }

    runtime.bindings = bindings;
    runtime.groupBindings = newGroupBindings;
    await repo.saveRuntime(runtime);
    await repo.putSession({ ...activeSession, lastAppliedAt: ts, updatedAt: ts });
    return report;
  }

  // ---------- Записи ----------

  private setPinned(
    tab: TabRecord,
    pinned: boolean,
    allTabs: TabRecord[],
    groups: TabGroup[],
  ): boolean {
    if (tab.pinned === pinned) return false;
    if (pinned) {
      tab.groupId = null;
      const others = allTabs.filter((t) => t.id !== tab.id && t.pinned);
      tab.sortKey = keyAfter(maxKey(others));
      tab.pinned = true;
    } else {
      tab.pinned = false;
      tab.groupId = null;
      const others = allTabs.filter((t) => t.id !== tab.id);
      tab.sortKey = keyAfter(maxTopKey(others, groups));
    }
    tab.updatedAt = Date.now();
    return true;
  }

  private async updateTabInternal(id: string, patch: Record<string, unknown>): Promise<TabRecord> {
    const tab = await repo.getTab(id);
    if (!tab) throw new ServiceError('NOT_FOUND', 'Запись не найдена');
    let changed = false;

    if ('title' in patch) {
      if (typeof patch.title !== 'string') throw new ServiceError('VALIDATION', 'Некорректное название');
      const title = patch.title.trim();
      if (!title) throw new ServiceError('VALIDATION', 'Название не может быть пустым');
      if (title !== tab.title || !tab.titleCustomized) {
        tab.title = title;
        tab.titleCustomized = true;
        changed = true;
      }
    }
    for (const flag of ['favorite', 'read'] as const) {
      if (flag in patch) {
        if (typeof patch[flag] !== 'boolean') {
          throw new ServiceError('VALIDATION', 'Ожидалось логическое значение');
        }
        if (tab[flag] !== patch[flag]) {
          tab[flag] = patch[flag] as boolean;
          changed = true;
        }
      }
    }
    if ('pinned' in patch) {
      if (typeof patch.pinned !== 'boolean') {
        throw new ServiceError('VALIDATION', 'Ожидалось логическое значение');
      }
      if (tab.pinned !== patch.pinned) {
        const [tabs, groups] = await Promise.all([
          repo.getTabsBySession(tab.sessionId),
          repo.getGroupsBySession(tab.sessionId),
        ]);
        const target = tabs.find((t) => t.id === id) ?? tab;
        if (this.setPinned(target, patch.pinned, tabs, groups)) {
          tab.pinned = target.pinned;
          tab.groupId = target.groupId;
          tab.sortKey = target.sortKey;
          changed = true;
        }
      }
    }

    if (changed) {
      tab.updatedAt = Date.now();
      await repo.putTab(tab);
    }
    return tab;
  }

  private async setFlag(p: Record<string, unknown>): Promise<void> {
    const ids = Array.isArray(p.ids)
      ? [...new Set(p.ids.filter((x): x is string => typeof x === 'string'))]
      : [];
    const flag = p.flag;
    if (flag !== 'favorite' && flag !== 'read' && flag !== 'pinned') {
      throw new ServiceError('VALIDATION', 'Неизвестный флаг');
    }
    if (typeof p.value !== 'boolean') throw new ServiceError('VALIDATION', 'Ожидалось логическое значение');
    if (ids.length === 0) return;
    const value = p.value;

    const loaded = (await Promise.all(ids.map((id) => repo.getTab(id)))).filter(
      (t): t is TabRecord => Boolean(t),
    );
    if (loaded.length === 0) return;

    const sessionsTabs = new Map<string, TabRecord[]>();
    for (const tab of loaded) {
      const list = sessionsTabs.get(tab.sessionId);
      if (list) list.push(tab);
      else sessionsTabs.set(tab.sessionId, [tab]);
    }

    const changedRecords: TabRecord[] = [];
    for (const [sessionId, selected] of sessionsTabs) {
      const [allTabs, groups] = await Promise.all([
        repo.getTabsBySession(sessionId),
        repo.getGroupsBySession(sessionId),
      ]);
      const map = new Map(allTabs.map((t) => [t.id, t]));
      const now = Date.now();
      for (const selectedTab of selected) {
        const tab = map.get(selectedTab.id);
        if (!tab) continue;
        if (flag === 'pinned') {
          if (this.setPinned(tab, value, [...map.values()], groups)) {
            tab.updatedAt = now;
            changedRecords.push(tab);
          }
        } else if (tab[flag] !== value) {
          tab[flag] = value;
          tab.updatedAt = now;
          changedRecords.push(tab);
        }
      }
    }
    await repo.putTabs(changedRecords);
  }

  private async deleteTabs(rawIds: unknown, sessionId?: string): Promise<void> {
    const ids = Array.isArray(rawIds)
      ? new Set(rawIds.filter((x): x is string => typeof x === 'string'))
      : new Set<string>();
    if (ids.size === 0) return;
    const activeSession = await this.getActiveSession();
    let session: Session | null;
    if (sessionId !== undefined) {
      session = (await repo.getSession(sessionId)) ?? null;
      if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    } else {
      session = activeSession;
      if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    }
    const tabs = await repo.getTabsBySession(session.id);
    const selected = tabs.filter((t) => ids.has(t.id));
    if (selected.length === 0) return;

    const isActive = activeSession?.id === session.id;
    const ts = Date.now();
    const batch: TrashBatch = {
      id: newId(),
      createdAt: ts,
      label: tabsLabel(selected.length),
      originSessionId: session.id,
      originSessionName: session.name,
      groups: [],
      tabs: selected,
    };

    let runtime: RuntimeState | null = null;
    if (isActive) {
      const liveCtx = await this.readLive();
      const matched = matchSessionToLive(
        tabs,
        liveCtx.live,
        liveCtx.runtime.bindings,
        this.orphanIdSet(liveCtx.runtime),
      );
      runtime = liveCtx.runtime;
      for (const tab of selected) {
        const lt = matched.matches.get(tab.id);
        if (lt) runtime.orphanBindings[tab.id] = lt.nativeId;
        delete runtime.bindings[tab.id];
      }
    }

    const db = await getDb();
    const tx = db.transaction(['tabs', 'trash'], 'readwrite');
    void tx.objectStore('trash').put(batch);
    for (const tab of selected) void tx.objectStore('tabs').delete(tab.id);
    await tx.done;
    if (runtime) await repo.saveRuntime(runtime);
    await this.pruneTrashInternal();
  }

  // ---------- Группы ----------

  private async updateGroup(groupId: string, patch: Record<string, unknown>): Promise<TabGroup> {
    const db = await getDb();
    const group = await db.get('groups', groupId);
    if (!group) throw new ServiceError('NOT_FOUND', 'Группа не найдена');
    const next: TabGroup = { ...group };
    let changed = false;
    if ('name' in patch) {
      if (typeof patch.name !== 'string' || !patch.name.trim()) {
        throw new ServiceError('VALIDATION', 'Название группы не может быть пустым');
      }
      if (patch.name.trim() !== next.name) {
        next.name = patch.name.trim();
        changed = true;
      }
    }
    if ('color' in patch) {
      if (!isGroupColor(patch.color)) throw new ServiceError('VALIDATION', 'Неизвестный цвет группы');
      if (patch.color !== next.color) {
        next.color = patch.color;
        changed = true;
      }
    }
    if ('collapsed' in patch) {
      if (typeof patch.collapsed !== 'boolean') throw new ServiceError('VALIDATION', 'Ожидалось логическое значение');
      if (patch.collapsed !== next.collapsed) {
        next.collapsed = patch.collapsed;
        changed = true;
      }
    }
    if (changed) {
      next.updatedAt = Date.now();
      await repo.putGroup(next);
    }
    return next;
  }

  private async deleteGroup(groupId: string): Promise<void> {
    const db = await getDb();
    const group = await db.get('groups', groupId);
    if (!group) throw new ServiceError('NOT_FOUND', 'Группа не найдена');
    const session = await repo.getSession(group.sessionId);
    if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');

    const tabs = await repo.getTabsBySession(session.id);
    const children = tabs.filter((t) => t.groupId === groupId);
    const activeSession = await this.getActiveSession();
    const isActive = activeSession?.id === session.id;
    const ts = Date.now();
    let runtime: RuntimeState | null = null;
    if (isActive) {
      const liveCtx = await this.readLive();
      const matched = matchSessionToLive(
        tabs,
        liveCtx.live,
        liveCtx.runtime.bindings,
        this.orphanIdSet(liveCtx.runtime),
      );
      runtime = liveCtx.runtime;
      for (const tab of children) {
        const lt = matched.matches.get(tab.id);
        if (lt) runtime.orphanBindings[tab.id] = lt.nativeId;
        delete runtime.bindings[tab.id];
      }
      delete runtime.groupBindings[groupId];
    }

    const batch: TrashBatch = {
      id: newId(),
      createdAt: ts,
      label: `Группа «${group.name}»`,
      originSessionId: session.id,
      originSessionName: session.name,
      groups: [{ ...group }],
      tabs: children,
    };
    const tx = db.transaction(['tabs', 'groups', 'trash'], 'readwrite');
    void tx.objectStore('trash').put(batch);
    for (const tab of children) void tx.objectStore('tabs').delete(tab.id);
    void tx.objectStore('groups').delete(groupId);
    await tx.done;
    if (runtime) await repo.saveRuntime(runtime);
    await this.pruneTrashInternal();
  }

  // ---------- Дублирование ----------

  /**
   * Дублирование выбранных записей в любой сессии (M5-04): новые ID, без
   * runtime-привязок, запись копий одной readwrite-транзакцией IDB.
   */
  private async duplicateTabs(rawIds: unknown, sessionId?: string): Promise<TabRecord[]> {
    const ids = Array.isArray(rawIds)
      ? [...new Set(rawIds.filter((x): x is string => typeof x === 'string' && x.length > 0))]
      : [];
    if (ids.length === 0) return [];
    let session: Session | null;
    if (sessionId !== undefined) {
      session = (await repo.getSession(sessionId)) ?? null;
      if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    } else {
      session = await this.getActiveSession();
      if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    }
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);
    const created = planDuplicateTabs(tabs, groups, ids, Date.now());
    if (created.length === 0) return [];
    const db = await getDb();
    const tx = db.transaction('tabs', 'readwrite');
    for (const tab of created) void tx.store.put(tab);
    await tx.done;
    await this.rebalanceSessionIfNeeded(session.id);
    return created;
  }

  /**
   * Дублирование группы вместе с вкладками в любой сессии (M5-04): копия группы
   * и все её вкладки пишутся одной readwrite-транзакцией IDB, runtime не меняется.
   */
  private async duplicateGroup(groupId: string): Promise<DuplicateGroupResult> {
    const db = await getDb();
    const group = await db.get('groups', groupId);
    if (!group) throw new ServiceError('NOT_FOUND', 'Группа не найдена');
    const session = await repo.getSession(group.sessionId);
    if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);
    const result = planDuplicateGroup(groups, tabs, groupId, Date.now());
    if (!result) throw new ServiceError('NOT_FOUND', 'Группа не найдена');
    const tx = db.transaction(['groups', 'tabs'], 'readwrite');
    void tx.objectStore('groups').put(result.group);
    for (const tab of result.tabs) void tx.objectStore('tabs').put(tab);
    await tx.done;
    await this.rebalanceSessionIfNeeded(session.id);
    return result;
  }

  // ---------- Корзина ----------

  private async restoreTrash(batchId: string): Promise<void> {
    const db = await getDb();
    const batch = await db.get('trash', batchId);
    if (!batch) throw new ServiceError('NOT_FOUND', 'Пакет корзины не найден');
    const ts = Date.now();

    let session = await repo.getSession(batch.originSessionId);
    if (!session) {
      const sessions = sortByKey(await repo.getAllSessions());
      session = {
        id: batch.originSessionId,
        name: batch.originSessionName || 'Восстановленная сессия',
        sortKey: keyAfter(sessions.length ? sessions[sessions.length - 1]!.sortKey : null),
        createdAt: ts,
        updatedAt: ts,
        lastCapturedAt: null,
        lastAppliedAt: null,
        view: createDefaultView(),
      };
      await repo.putSession(session);
    }

    const existingGroups = await repo.getGroupsBySession(session.id);
    const groupMap = new Map(existingGroups.map((g) => [g.id, g]));
    const existingTabs = await repo.getTabsBySession(session.id);
    const tabMap = new Map(existingTabs.map((t) => [t.id, t]));

    const newGroups: TabGroup[] = [];
    for (const g of batch.groups) {
      if (groupMap.has(g.id)) continue;
      const top = maxTopKey([...tabMap.values()], [...groupMap.values()]);
      const restored: TabGroup = {
        ...g,
        sessionId: session.id,
        sortKey: keyAfter(top),
        updatedAt: ts,
      };
      groupMap.set(restored.id, restored);
      newGroups.push(restored);
    }

    const newTabs: TabRecord[] = [];
    for (const t of batch.tabs) {
      if (tabMap.has(t.id)) continue;
      const pinned = Boolean(t.pinned);
      const groupId = !pinned && t.groupId && groupMap.has(t.groupId) && groupMap.get(t.groupId)!.sessionId === session.id
        ? t.groupId
        : null;
      let sortKey: string;
      if (pinned) {
        sortKey = keyAfter(maxKey([...tabMap.values()].filter((x) => x.pinned).map((x) => ({ sortKey: x.sortKey }))));
      } else if (groupId === null) {
        sortKey = keyAfter(maxTopKey([...tabMap.values()], [...groupMap.values()]));
      } else {
        const children = [...tabMap.values()].filter((x) => x.groupId === groupId && !x.pinned);
        sortKey = keyAfter(maxKey(children));
      }
      const restored: TabRecord = {
        ...t,
        sessionId: session.id,
        groupId,
        pinned,
        sortKey,
        custom: { ...t.custom },
        updatedAt: ts,
      };
      tabMap.set(restored.id, restored);
      newTabs.push(restored);
    }

    const tx = db.transaction(['sessions', 'groups', 'tabs', 'trash'], 'readwrite');
    void tx.objectStore('sessions').put(session);
    for (const g of newGroups) void tx.objectStore('groups').put(g);
    for (const t of newTabs) void tx.objectStore('tabs').put(t);
    void tx.objectStore('trash').delete(batchId);
    await tx.done;

    const runtime = await repo.getRuntime();
    let runtimeChanged = false;
    for (const t of batch.tabs) {
      if (runtime.orphanBindings[t.id] !== undefined) {
        delete runtime.orphanBindings[t.id];
        runtimeChanged = true;
      }
    }
    if (runtimeChanged) await repo.saveRuntime(runtime);
  }

  private async clearTrash(): Promise<void> {
    const batches = await repo.getAllTrash();
    if (batches.length === 0) return;
    const ts = Date.now();
    const tombstones = new Map<string, Tombstone>();
    for (const batch of batches) {
      for (const tombstone of tombstonesForBatch(batch, ts)) {
        const existing = tombstones.get(tombstone.id);
        if (!existing || tombstone.deletedAt > existing.deletedAt) {
          tombstones.set(tombstone.id, tombstone);
        }
      }
    }
    const db = await getDb();
    const tx = db.transaction(['trash', 'tombstones'], 'readwrite');
    for (const tombstone of tombstones.values()) void tx.objectStore('tombstones').put(tombstone);
    void tx.objectStore('trash').clear();
    await tx.done;
  }

  /**
   * Автоочистка корзины по лимитам (возраст и число пакетов) с записью Tombstone.
   * Выполняется внутри очереди сервиса; если удалять нечего — в БД не пишет.
   */
  private async pruneTrashInternal(): Promise<number> {
    const db = await getDb();
    const batches = await db.getAll('trash');
    const plan = planTrashCleanup(batches, Date.now());
    if (plan.removed.length === 0) return 0;
    const tx = db.transaction(['trash', 'tombstones'], 'readwrite');
    for (const batch of plan.removed) void tx.objectStore('trash').delete(batch.id);
    for (const tombstone of plan.tombstones) void tx.objectStore('tombstones').put(tombstone);
    await tx.done;
    return plan.removed.length;
  }

  // ---------- Открытие, вид, настройки ----------

  private async openRecord(id: string): Promise<{ nativeId: number }> {
    const rec = await repo.getTab(id);
    if (!rec) throw new ServiceError('NOT_FOUND', 'Запись не найдена');
    if (!isOpenableUrl(rec.url)) {
      throw new ServiceError(
        'VALIDATION',
        'Эту ссылку нельзя открыть из расширения: внутренние и небезопасные страницы запрещены.',
      );
    }
    const windowId = await this.ensureManagedWindowId();
    const liveTab = isNewTabUrl(rec.url)
      ? await this.adapter.createTab({ windowId, active: true })
      : await this.adapter.createTab({ windowId, url: rec.url, active: true });
    return { nativeId: liveTab.nativeId };
  }

  /**
   * Открыть/активировать запись из любой сессии: если в управляемом окне есть live-вкладка
   * (по привязке или точному URL) — активировать её, иначе открыть URL в новой вкладке.
   */
  private async activateRecord(id: string): Promise<{ nativeId: number }> {
    const rec = await repo.getTab(id);
    if (!rec) throw new ServiceError('NOT_FOUND', 'Запись не найдена');
    const activeSession = await this.getActiveSession();
    const isActive = activeSession?.id === rec.sessionId;
    let liveTab: LiveTab | undefined;
    if (isActive) {
      const { live, runtime } = await this.readLive();
      const tabs = await repo.getTabsBySession(rec.sessionId);
      const matched = matchSessionToLive(tabs, live, runtime.bindings, this.orphanIdSet(runtime));
      liveTab = matched.matches.get(id);
    } else {
      // Для неактивной сессии привязки активной не используем — только точное совпадение URL.
      const windowId = await this.ensureManagedWindowId();
      const live = await this.adapter.listTabs(windowId);
      liveTab = live.find((lt) => lt.url === rec.url);
    }
    if (liveTab) {
      try {
        await this.adapter.activateTab(liveTab.nativeId);
      } catch (error) {
        throw new ServiceError('BROWSER_API', `Не удалось переключиться на вкладку: ${errorMessage(error)}`);
      }
      return { nativeId: liveTab.nativeId };
    }
    return this.openRecord(id);
  }

  /** Перемещение записей сессии (reorder и смена группы) одной транзакцией. */
  private async moveTabs(rawRequest: unknown, sessionId?: string): Promise<MoveReport> {
    const request = parseMoveRequest(rawRequest);
    if (!request) throw new ServiceError('VALIDATION', 'Некорректный запрос перемещения');
    let session: Session | null;
    if (sessionId !== undefined) {
      session = (await repo.getSession(sessionId)) ?? null;
      if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    } else {
      session = await this.getActiveSession();
      if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    }
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);
    const result = planMove(tabs, groups, request, Date.now());
    if (result.changed.length > 0) await repo.putTabs(result.changed);
    await this.rebalanceSessionIfNeeded(session.id);
    return { moved: result.moved, skipped: result.skipped, reason: result.reason };
  }

  /**
   * Перенос или копирование записей и групп между сессиями (M5-05):
   * `transferRecords` — режим из `params.mode` (`move`/`copy`),
   * `pasteTabs` — принудительное копирование. Одна readwrite-транзакция IDB
   * (включая перебалансировку целевой сессии), браузерные API не вызываются.
   * При переносе из активной сессии runtime-привязка записей/групп удаляется;
   * копии привязок не получают.
   */
  private async transferRecords(params: unknown, forcedMode?: TransferMode): Promise<TransferReport> {
    const p = asObject(params);
    const ids = Array.isArray(p.ids)
      ? [...new Set(p.ids.filter((x): x is string => typeof x === 'string' && x.length > 0))]
      : [];
    if (ids.length === 0) throw new ServiceError('VALIDATION', 'Не выбраны записи для переноса');
    const requestedMode = p.mode === 'move' || p.mode === 'copy' ? p.mode : null;
    const mode: TransferMode | null = forcedMode ?? requestedMode;
    if (!mode) throw new ServiceError('VALIDATION', 'Некорректный режим переноса');
    const target = parseTransferTarget(p.target);
    if (!target) throw new ServiceError('VALIDATION', 'Некорректная цель переноса');
    const targetSessionId = requireString(p.targetSessionId, 'targetSessionId');
    const sourceSessionId = optionalSessionId(p);

    let source: Session | null;
    if (sourceSessionId !== undefined) {
      source = (await repo.getSession(sourceSessionId)) ?? null;
      if (!source) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    } else {
      source = await this.getActiveSession();
      if (!source) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    }
    const targetSession = await repo.getSession(targetSessionId);
    if (!targetSession) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    if (targetSession.id === source.id) {
      throw new ServiceError('VALIDATION', 'Целевая сессия должна отличаться от исходной');
    }

    const [sourceTabs, sourceGroups, targetTabs, targetGroups] = await Promise.all([
      repo.getTabsBySession(source.id),
      repo.getGroupsBySession(source.id),
      repo.getTabsBySession(targetSession.id),
      repo.getGroupsBySession(targetSession.id),
    ]);
    const now = Date.now();

    // Предварительная перебалансировка целевой сессии в памяти: ключи становятся
    // валидными и уникальными до расчёта позиции вставки (FR-XFER-3).
    const preRebalance = planSessionRebalance(targetTabs, targetGroups);
    const preTabKeys = new Map(preRebalance.tabs.map((change) => [change.id, change.sortKey]));
    const preGroupKeys = new Map(preRebalance.groups.map((change) => [change.id, change.sortKey]));
    const rebalancedTabs = targetTabs.map((tab): TabRecord => {
      const sortKey = preTabKeys.get(tab.id);
      return sortKey !== undefined && sortKey !== tab.sortKey
        ? { ...tab, sortKey, updatedAt: now }
        : tab;
    });
    const rebalancedGroups = targetGroups.map((group): TabGroup => {
      const sortKey = preGroupKeys.get(group.id);
      return sortKey !== undefined && sortKey !== group.sortKey
        ? { ...group, sortKey, updatedAt: now }
        : group;
    });

    const request: TransferRequest = { mode, ids, target };
    const plan = planTransfer(
      { sessionId: source.id, tabs: sourceTabs, groups: sourceGroups },
      { sessionId: targetSession.id, tabs: rebalancedTabs, groups: rebalancedGroups },
      request,
      now,
    );
    if (plan.tabs.length === 0 && plan.groups.length === 0) return plan.report;

    // Состояние целевой сессии после вставки — для финальной перебалансировки
    // в той же readwrite-транзакции (если ключи вставки оказались слишком длинными).
    const resultTabs = new Map(rebalancedTabs.map((tab) => [tab.id, tab]));
    for (const tab of plan.tabs) resultTabs.set(tab.id, tab);
    const resultGroups = new Map(rebalancedGroups.map((group) => [group.id, group]));
    for (const group of plan.groups) resultGroups.set(group.id, group);
    const postRebalance = planSessionRebalance(
      [...resultTabs.values()],
      [...resultGroups.values()],
    );

    const upsertTabs = new Map<string, TabRecord>();
    for (const tab of rebalancedTabs) {
      if (preTabKeys.has(tab.id)) upsertTabs.set(tab.id, tab);
    }
    for (const tab of plan.tabs) upsertTabs.set(tab.id, tab);
    for (const change of postRebalance.tabs) {
      const existing = resultTabs.get(change.id);
      if (!existing) continue;
      const current = upsertTabs.get(change.id) ?? existing;
      if (current.sortKey === change.sortKey) continue;
      const next: TabRecord = { ...current, sortKey: change.sortKey, updatedAt: now };
      resultTabs.set(change.id, next);
      upsertTabs.set(change.id, next);
    }
    const upsertGroups = new Map<string, TabGroup>();
    for (const group of rebalancedGroups) {
      if (preGroupKeys.has(group.id)) upsertGroups.set(group.id, group);
    }
    for (const group of plan.groups) upsertGroups.set(group.id, group);
    for (const change of postRebalance.groups) {
      const existing = resultGroups.get(change.id);
      if (!existing) continue;
      const current = upsertGroups.get(change.id) ?? existing;
      if (current.sortKey === change.sortKey) continue;
      const next: TabGroup = { ...current, sortKey: change.sortKey, updatedAt: now };
      resultGroups.set(change.id, next);
      upsertGroups.set(change.id, next);
    }

    const db = await getDb();
    const tx = db.transaction(['tabs', 'groups'], 'readwrite');
    for (const tab of upsertTabs.values()) void tx.objectStore('tabs').put(tab);
    for (const group of upsertGroups.values()) void tx.objectStore('groups').put(group);
    await tx.done;

    if (mode === 'move') {
      const activeId = await repo.getActiveSessionId();
      if (activeId === source.id) {
        const runtime = await repo.getRuntime();
        let runtimeChanged = false;
        for (const tab of plan.tabs) {
          if (runtime.bindings[tab.id] !== undefined) {
            delete runtime.bindings[tab.id];
            runtimeChanged = true;
          }
          if (runtime.orphanBindings[tab.id] !== undefined) {
            delete runtime.orphanBindings[tab.id];
            runtimeChanged = true;
          }
        }
        for (const group of plan.groups) {
          if (runtime.groupBindings[group.id] !== undefined) {
            delete runtime.groupBindings[group.id];
            runtimeChanged = true;
          }
        }
        if (runtimeChanged) await repo.saveRuntime(runtime);
      }
    }
    return plan.report;
  }

  /**
   * Перебалансировка fractional-ключей сессии по контейнерам:
   * закреплённые (`pinned && groupId === null`), верхний уровень
   * (незакреплённые `groupId === null` + все группы), записи каждой группы.
   * Изменённые сущности пишутся одной readwrite-транзакцией с `updatedAt = Date.now()`;
   * если изменений нет — в БД не пишет. Возвращает число изменённых сущностей.
   */
  private async rebalanceSessionIfNeeded(sessionId: string): Promise<number> {
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(sessionId),
      repo.getGroupsBySession(sessionId),
    ]);
    if (tabs.length === 0 && groups.length === 0) return 0;

    const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
    const groupById = new Map(groups.map((group) => [group.id, group]));
    const rebalance = planSessionRebalance(tabs, groups);
    const now = Date.now();
    const changedTabs: TabRecord[] = [];
    for (const change of rebalance.tabs) {
      const tab = tabById.get(change.id);
      if (!tab || tab.sortKey === change.sortKey) continue;
      changedTabs.push({ ...tab, sortKey: change.sortKey, updatedAt: now });
    }
    const changedGroups: TabGroup[] = [];
    for (const change of rebalance.groups) {
      const group = groupById.get(change.id);
      if (!group || group.sortKey === change.sortKey) continue;
      changedGroups.push({ ...group, sortKey: change.sortKey, updatedAt: now });
    }
    if (changedTabs.length === 0 && changedGroups.length === 0) return 0;

    const db = await getDb();
    const tx = db.transaction(['tabs', 'groups'], 'readwrite');
    for (const tab of changedTabs) void tx.objectStore('tabs').put(tab);
    for (const group of changedGroups) void tx.objectStore('groups').put(group);
    await tx.done;
    return changedTabs.length + changedGroups.length;
  }

  private async updateView(patch: Record<string, unknown>, sessionId?: string): Promise<ViewConfig> {
    let session: Session | null;
    if (sessionId !== undefined) {
      session = (await repo.getSession(sessionId)) ?? null;
      if (!session) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    } else {
      session = await this.getActiveSession();
      if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    }
    const allowed: Record<string, unknown> = {};
    for (const key of ['mode', 'urlDisplay', 'visibleFields', 'fieldWidths', 'sort', 'pinnedCollapsed']) {
      if (key in patch) allowed[key] = patch[key];
    }
    const view = normalizeView({ ...session.view, ...allowed });
    await repo.putSession({ ...session, view, updatedAt: Date.now() });
    return view;
  }

  private async updateSettings(p: Record<string, unknown>): Promise<LocalSettings> {
    const patch: Partial<LocalSettings> = {};
    if (p.theme === 'light' || p.theme === 'dark' || p.theme === 'system') patch.theme = p.theme;
    if (isUiKit(p.uiKit)) patch.uiKit = p.uiKit;
    if (isSessionSwitchMode(p.sessionSwitchMode)) patch.sessionSwitchMode = p.sessionSwitchMode;
    if (p.sessionDisplay === 'list' || p.sessionDisplay === 'tabs') patch.sessionDisplay = p.sessionDisplay;
    if (p.paneLayout === 1 || p.paneLayout === 2) patch.paneLayout = p.paneLayout;
    if (typeof p.confirmApply === 'boolean') patch.confirmApply = p.confirmApply;
    if (typeof p.includeTrashInExport === 'boolean') patch.includeTrashInExport = p.includeTrashInExport;
    if (typeof p.compressExport === 'boolean') patch.compressExport = p.compressExport;
    if (typeof p.prettyExport === 'boolean') patch.prettyExport = p.prettyExport;
    if (typeof p.autoSave === 'boolean') patch.autoSave = p.autoSave;
    if (isAutoSaveMissingPolicy(p.autoSaveMissingPolicy)) {
      patch.autoSaveMissingPolicy = p.autoSaveMissingPolicy;
    }
    return repo.saveSettings(patch);
  }

  // ---------- Снимок ----------

  private async getTrashInternal(): Promise<TrashBatch[]> {
    const batches = await repo.getAllTrash();
    return [...batches].sort((a, b) => b.createdAt - a.createdAt);
  }

  private async getSnapshot(): Promise<Snapshot> {
    // Корзина целиком в горячий путь не читается: только db.count('trash'), а список — через getTrash.
    const [settings, sessionsRaw, fields, activeId, tabCounts, db] = await Promise.all([
      repo.getSettings(),
      repo.getAllSessions(),
      repo.getAllFields(),
      repo.getActiveSessionId(),
      repo.getTabCountsBySession(),
      getDb(),
    ]);
    const trashCount = await db.count('trash');
    const sessions = sortByKey(sessionsRaw);
    const summaries: SessionSummary[] = sessions.map((s) => ({
      ...s,
      tabCount: tabCounts[s.id] ?? 0,
    }));

    let activeSession = sessions.find((s) => s.id === activeId) ?? null;
    if (!activeSession && sessions.length > 0) {
      activeSession = sessions[0]!;
      await repo.setActiveSessionId(activeSession.id);
    }

    let tabs: TabRecord[] = [];
    let groups: TabGroup[] = [];
    if (activeSession) {
      [tabs, groups] = await Promise.all([
        repo.getTabsBySession(activeSession.id),
        repo.getGroupsBySession(activeSession.id),
      ]);
      groups = sortByKey(groups);
    }

    let live: LiveTab[] = [];
    try {
      const windowId = await this.ensureManagedWindowId();
      live = await this.adapter.listTabs(windowId);
    } catch (error) {
      console.warn('WTabs: не удалось получить вкладки браузера', error);
    }

    const runtime = await repo.getRuntime();
    const match = matchSessionToLive(tabs, live, runtime.bindings, this.orphanIdSet(runtime));
    const diff = computeDiff(tabs, groups, live, match);

    return {
      activeSessionId: activeSession ? activeSession.id : null,
      sessions: summaries,
      groups,
      tabs,
      fields: [...fields].sort((a, b) => a.createdAt - b.createdAt),
      trashCount,
      live,
      newLive: match.newLive,
      missingIds: match.missing.map((t) => t.id),
      diff,
      settings,
      activeView: activeSession?.view ?? null,
    };
  }

  // ---------- Экспорт / импорт ----------

  private async exportData(includeTrash: boolean): Promise<ExportFileV2> {
    // Все шесть хранилищ читаются одной readonly-транзакцией — согласованный срез.
    const db = await getDb();
    const storeNames = ['sessions', 'groups', 'tabs', 'fields', 'trash', 'tombstones'] as const;
    const tx = db.transaction(storeNames, 'readonly');
    const [sessions, groups, tabs, fields, trash, tombstones] = await Promise.all([
      tx.objectStore('sessions').getAll(),
      tx.objectStore('groups').getAll(),
      tx.objectStore('tabs').getAll(),
      tx.objectStore('fields').getAll(),
      tx.objectStore('trash').getAll(),
      tx.objectStore('tombstones').getAll(),
    ]);
    await tx.done;

    const sortedTabs = [...tabs].sort((a, b) => {
      if (a.sessionId < b.sessionId) return -1;
      if (a.sessionId > b.sessionId) return 1;
      return compareBySortKey(a, b);
    });
    const data = {
      sessions: sortByKey(sessions),
      groups: sortByKey(groups),
      tabs: sortedTabs,
      fields,
      trash: includeTrash ? trash : [],
      tombstones,
    };
    return {
      format: EXPORT_FORMAT,
      schemaVersion: EXPORT_SCHEMA_VERSION,
      exportedAt: Date.now(),
      appVersion: APP_VERSION,
      meta: {
        includeTrash,
        counts: countExportData(data),
      },
      data,
    };
  }

  private async importData(rawFile: unknown): Promise<ImportReport> {
    const result = normalizeExportFile(rawFile);
    if (!result.ok) throw new ServiceError(result.code, result.message);
    const { sessions, groups, tabs, fields, trash, tombstones } = result.data;

    // Замена целиком в одной транзакции.
    const db = await getDb();
    const storeNames = ['sessions', 'groups', 'tabs', 'fields', 'trash', 'tombstones'] as const;
    const tx = db.transaction(storeNames, 'readwrite');
    for (const name of storeNames) void tx.objectStore(name).clear();
    for (const s of sessions) void tx.objectStore('sessions').put(s);
    for (const g of groups) void tx.objectStore('groups').put(g);
    for (const t of tabs) void tx.objectStore('tabs').put(t);
    for (const f of fields) void tx.objectStore('fields').put(f);
    for (const b of trash) void tx.objectStore('trash').put(b);
    for (const t of tombstones) void tx.objectStore('tombstones').put(t);
    await tx.done;

    // Активную сессию выбираем из нового набора, привязки сбрасываем.
    const sessionIds = new Set(sessions.map((s) => s.id));
    const prevActive = await repo.getActiveSessionId();
    const nextActive =
      prevActive && sessionIds.has(prevActive) ? prevActive : (sessions[0]?.id ?? null);
    await repo.setActiveSessionId(nextActive);
    const runtime = await repo.getRuntime();
    runtime.bindings = {};
    runtime.groupBindings = {};
    runtime.orphanBindings = {};
    await repo.saveRuntime(runtime);

    // Замена БД могла принести старую или слишком большую корзину.
    await this.pruneTrashInternal();

    return result.report;
  }
}
