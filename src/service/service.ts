import type { BrowserAdapter } from '../browser/adapter';
import { createDefaultView, fallbackTitle, isFieldType } from '../core/fields';
import { newId } from '../core/ids';
import { planMove } from '../core/move';
import type { MoveRequest } from '../core/move';
import { assignSequentialKeys, keyAfter, maxKey, sortByKey } from '../core/order';
import { buildFlatOrder, isNewTabUrl, isOpenableUrl, isRestorableUrl, unrestorableReason } from '../core/plan';
import { pullSession } from '../core/pull';
import { computeDiff, matchSessionToLive } from '../core/reconcile';
import { EXPORT_FORMAT, EXPORT_SCHEMA_VERSION, isGroupColor } from '../core/types';
import type {
  ApplyReport,
  CaptureReport,
  ExportFile,
  FieldDef,
  FieldValue,
  ImportReport,
  LiveGroup,
  LiveTab,
  LocalSettings,
  MoveReport,
  RuntimeState,
  SelectOption,
  Session,
  SessionSwitchMode,
  SessionSwitchResult,
  SessionSummary,
  Snapshot,
  TabGroup,
  TabRecord,
  Tombstone,
  TombstoneEntity,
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

function maxTopKey(tabs: readonly TabRecord[], groups: readonly TabGroup[]): string | null {
  return maxKey([
    ...tabs.filter((t) => !t.pinned && t.groupId === null).map((t) => ({ sortKey: t.sortKey })),
    ...groups.map((g) => ({ sortKey: g.sortKey })),
  ]);
}

function normalizeView(raw: unknown): ViewConfig {
  const def = createDefaultView();
  const src = asObject(raw);
  const mode = src.mode === 'expanded' ? 'expanded' : 'compact';
  const urlDisplay =
    src.urlDisplay === 'hover' || src.urlDisplay === 'hidden' || src.urlDisplay === 'under-title'
      ? src.urlDisplay
      : def.urlDisplay;
  const visibleFields = Array.isArray(src.visibleFields)
    ? src.visibleFields.filter((x): x is string => typeof x === 'string')
    : def.visibleFields;
  const fieldWidths: Record<string, number> = {};
  if (src.fieldWidths && typeof src.fieldWidths === 'object') {
    for (const [key, val] of Object.entries(src.fieldWidths as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) fieldWidths[key] = val;
    }
  }
  let sort: ViewConfig['sort'] = null;
  if (src.sort && typeof src.sort === 'object') {
    const s = src.sort as Record<string, unknown>;
    if (isNonEmptyString(s.fieldId) && (s.direction === 'asc' || s.direction === 'desc')) {
      sort = { fieldId: s.fieldId, direction: s.direction };
    }
  }
  return { mode, urlDisplay, visibleFields, fieldWidths, sort, pinnedCollapsed: src.pinnedCollapsed === true };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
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

// ---------- валидация импорта ----------

function normalizeImportedSession(raw: unknown): Session | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id)) return null;
  const now = Date.now();
  return {
    id: o.id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Сессия',
    sortKey: isNonEmptyString(o.sortKey) ? o.sortKey : 'a0',
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
    lastCapturedAt: typeof o.lastCapturedAt === 'number' ? o.lastCapturedAt : null,
    lastAppliedAt: typeof o.lastAppliedAt === 'number' ? o.lastAppliedAt : null,
    view: normalizeView(o.view),
  };
}

function normalizeImportedGroup(raw: unknown, sessionIds: ReadonlySet<string>): TabGroup | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.sessionId) || !sessionIds.has(o.sessionId)) return null;
  const now = Date.now();
  return {
    id: o.id,
    sessionId: o.sessionId,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'Группа',
    color: isGroupColor(o.color) ? o.color : 'grey',
    collapsed: Boolean(o.collapsed),
    sortKey: isNonEmptyString(o.sortKey) ? o.sortKey : 'a0',
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
  };
}

function sanitizeCustom(raw: unknown): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      out[key] = [...(value as string[])];
    }
  }
  return out;
}

function normalizeImportedTab(
  raw: unknown,
  sessionIds: ReadonlySet<string>,
  groups: ReadonlyMap<string, TabGroup>,
): TabRecord | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.sessionId) || !sessionIds.has(o.sessionId)) return null;
  const now = Date.now();
  const url = typeof o.url === 'string' ? o.url : '';
  const title = typeof o.title === 'string' && o.title.trim() ? o.title : fallbackTitle(url);
  const originalTitle =
    typeof o.originalTitle === 'string' && o.originalTitle.trim() ? o.originalTitle : title;
  const pinned = Boolean(o.pinned);
  let groupId: string | null = null;
  if (!pinned && isNonEmptyString(o.groupId)) {
    const group = groups.get(o.groupId);
    if (group && group.sessionId === o.sessionId) groupId = group.id;
  }
  return {
    id: o.id,
    sessionId: o.sessionId,
    groupId,
    url,
    title,
    originalTitle,
    titleCustomized: Boolean(o.titleCustomized),
    faviconUrl: typeof o.faviconUrl === 'string' && o.faviconUrl ? o.faviconUrl : null,
    sortKey: isNonEmptyString(o.sortKey) ? o.sortKey : 'a0',
    pinned,
    favorite: Boolean(o.favorite),
    read: Boolean(o.read),
    custom: sanitizeCustom(o.custom),
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
  };
}

function normalizeImportedOptions(raw: unknown): SelectOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SelectOption[] = [];
  for (const item of raw) {
    const o = asObject(item);
    if (!isNonEmptyString(o.id) || !isNonEmptyString(o.name)) continue;
    const option: SelectOption = { id: o.id, name: o.name };
    if (typeof o.color === 'string' && o.color) option.color = o.color;
    out.push(option);
  }
  return out;
}

function normalizeImportedField(raw: unknown): FieldDef | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.name) || !isFieldType(o.type)) return null;
  const now = Date.now();
  return {
    id: o.id,
    name: o.name.trim(),
    type: o.type,
    options: normalizeImportedOptions(o.options),
    createdAt: numberOr(o.createdAt, now),
    updatedAt: numberOr(o.updatedAt, now),
  };
}

function normalizeImportedTrash(raw: unknown): TrashBatch | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.id) || !isNonEmptyString(o.originSessionId)) return null;
  const sessionIds = new Set([o.originSessionId]);
  const groups: TabGroup[] = [];
  const groupMap = new Map<string, TabGroup>();
  if (Array.isArray(o.groups)) {
    for (const item of o.groups) {
      const g = normalizeImportedGroup(item, sessionIds);
      if (g && !groupMap.has(g.id)) {
        groups.push(g);
        groupMap.set(g.id, g);
      }
    }
  }
  const tabs: TabRecord[] = [];
  if (Array.isArray(o.tabs)) {
    for (const item of o.tabs) {
      const t = normalizeImportedTab(item, sessionIds, groupMap);
      if (t) tabs.push(t);
    }
  }
  return {
    id: o.id,
    createdAt: numberOr(o.createdAt, Date.now()),
    label: typeof o.label === 'string' && o.label.trim() ? o.label : 'Удалённые вкладки',
    originSessionId: o.originSessionId,
    originSessionName:
      typeof o.originSessionName === 'string' && o.originSessionName.trim()
        ? o.originSessionName
        : 'Сессия',
    groups,
    tabs,
  };
}

const TOMBSTONE_TYPES: readonly TombstoneEntity[] = ['session', 'group', 'tab', 'field'];

function normalizeImportedTombstone(raw: unknown): Tombstone | null {
  const o = asObject(raw);
  if (!isNonEmptyString(o.entityId) || !isNonEmptyString(o.id)) return null;
  if (typeof o.entityType !== 'string' || !(TOMBSTONE_TYPES as readonly string[]).includes(o.entityType)) {
    return null;
  }
  return {
    id: o.id,
    entityType: o.entityType as TombstoneEntity,
    entityId: o.entityId,
    deletedAt: numberOr(o.deletedAt, Date.now()),
  };
}

// ---------- сервис ----------

export class WTabsService {
  private readonly adapter: BrowserAdapter;
  private readonly ready: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(adapter: BrowserAdapter) {
    this.adapter = adapter;
    this.ready = ensureSchemaVersion();
  }

  /** Все команды выполняются последовательно (single writer). */
  handle(method: string, params?: unknown): Promise<unknown> {
    return this.enqueue(async () => {
      await this.ready;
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
      case 'capture':
        return this.captureInternal();
      case 'apply':
        return this.applyInternal(p.addNewLive === true);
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
        return this.deleteTabs(p.ids);
      case 'deleteGroup':
        return this.deleteGroup(requireString(p.groupId, 'groupId'));
      case 'updateGroup':
        return this.updateGroup(requireString(p.groupId, 'groupId'), asObject(p.patch));
      case 'restoreTrash':
        return this.restoreTrash(requireString(p.batchId, 'batchId'));
      case 'clearTrash':
        return this.clearTrash();
      case 'openRecord':
        return this.openRecord(requireString(p.id, 'id'));
      case 'activateRecord':
        return this.activateRecord(requireString(p.id, 'id'));
      case 'moveTabs':
        return this.moveTabs(p.request);
      case 'updateView':
        return this.updateView(asObject(p.patch));
      case 'updateSettings':
        return this.updateSettings(asObject(p.patch));
      case 'exportData':
        return this.exportData();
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

  private async switchSession(sessionId: string, saveCurrent: boolean): Promise<SessionSwitchResult> {
    const target = await repo.getSession(sessionId);
    if (!target) throw new ServiceError('NOT_FOUND', 'Сессия не найдена');
    const currentId = await repo.getActiveSessionId();
    if (currentId === target.id) {
      return { changed: false, sessionId: target.id, capture: null, apply: null };
    }

    let capture: CaptureReport | null = null;
    if (saveCurrent) {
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

    runtime.bindings = result.bindings;
    runtime.groupBindings = result.groupBindings;
    const liveIds = new Set(live.map((t) => t.nativeId));
    for (const [recordId, nativeId] of Object.entries(runtime.orphanBindings)) {
      if (!liveIds.has(nativeId)) delete runtime.orphanBindings[recordId];
    }
    await repo.saveRuntime(runtime);
    return result.report;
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

  private async deleteTabs(rawIds: unknown): Promise<void> {
    const ids = Array.isArray(rawIds)
      ? new Set(rawIds.filter((x): x is string => typeof x === 'string'))
      : new Set<string>();
    if (ids.size === 0) return;
    const session = await this.getActiveSession();
    if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    const tabs = await repo.getTabsBySession(session.id);
    const selected = tabs.filter((t) => ids.has(t.id));
    if (selected.length === 0) return;

    const { live, runtime } = await this.readLive();
    const matched = matchSessionToLive(
      tabs,
      live,
      runtime.bindings,
      this.orphanIdSet(runtime),
    );
    const ts = Date.now();
    for (const tab of selected) {
      const lt = matched.matches.get(tab.id);
      if (lt) runtime.orphanBindings[tab.id] = lt.nativeId;
      delete runtime.bindings[tab.id];
    }

    const batch: TrashBatch = {
      id: newId(),
      createdAt: ts,
      label: tabsLabel(selected.length),
      originSessionId: session.id,
      originSessionName: session.name,
      groups: [],
      tabs: selected,
    };
    const db = await getDb();
    const tx = db.transaction(['tabs', 'trash'], 'readwrite');
    void tx.objectStore('trash').put(batch);
    for (const tab of selected) void tx.objectStore('tabs').delete(tab.id);
    await tx.done;
    await repo.saveRuntime(runtime);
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
    const { live, runtime } = await this.readLive();
    const matched = matchSessionToLive(tabs, live, runtime.bindings, this.orphanIdSet(runtime));
    const ts = Date.now();
    for (const tab of children) {
      const lt = matched.matches.get(tab.id);
      if (lt) runtime.orphanBindings[tab.id] = lt.nativeId;
      delete runtime.bindings[tab.id];
    }
    delete runtime.groupBindings[groupId];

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
    await repo.saveRuntime(runtime);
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
      for (const t of batch.tabs) {
        const id = `tab:${t.id}`;
        if (!tombstones.has(id)) {
          tombstones.set(id, { id, entityType: 'tab', entityId: t.id, deletedAt: ts });
        }
      }
      for (const g of batch.groups) {
        const id = `group:${g.id}`;
        if (!tombstones.has(id)) {
          tombstones.set(id, { id, entityType: 'group', entityId: g.id, deletedAt: ts });
        }
      }
    }
    const db = await getDb();
    const tx = db.transaction(['trash', 'tombstones'], 'readwrite');
    for (const tombstone of tombstones.values()) void tx.objectStore('tombstones').put(tombstone);
    void tx.objectStore('trash').clear();
    await tx.done;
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

  /** Переключиться на реальную вкладку, сопоставленную с записью. */
  private async activateRecord(id: string): Promise<{ nativeId: number }> {
    const rec = await repo.getTab(id);
    if (!rec) throw new ServiceError('NOT_FOUND', 'Запись не найдена');
    const { live, runtime } = await this.readLive();
    const tabs = await repo.getTabsBySession(rec.sessionId);
    const matched = matchSessionToLive(tabs, live, runtime.bindings, this.orphanIdSet(runtime));
    const liveTab = matched.matches.get(id);
    if (!liveTab) {
      throw new ServiceError(
        'NOT_FOUND',
        'Вкладка не открыта в браузере. Примените сессию, чтобы открыть её.',
      );
    }
    try {
      await this.adapter.activateTab(liveTab.nativeId);
    } catch (error) {
      throw new ServiceError('BROWSER_API', `Не удалось переключиться на вкладку: ${errorMessage(error)}`);
    }
    return { nativeId: liveTab.nativeId };
  }

  /** Перемещение записей активной сессии (reorder и смена группы) одной транзакцией. */
  private async moveTabs(rawRequest: unknown): Promise<MoveReport> {
    const request = parseMoveRequest(rawRequest);
    if (!request) throw new ServiceError('VALIDATION', 'Некорректный запрос перемещения');
    const session = await this.getActiveSession();
    if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
    const [tabs, groups] = await Promise.all([
      repo.getTabsBySession(session.id),
      repo.getGroupsBySession(session.id),
    ]);
    const result = planMove(tabs, groups, request, Date.now());
    if (result.changed.length > 0) await repo.putTabs(result.changed);
    return { moved: result.moved, skipped: result.skipped, reason: result.reason };
  }

  private async updateView(patch: Record<string, unknown>): Promise<ViewConfig> {
    const session = await this.getActiveSession();
    if (!session) throw new ServiceError('NO_ACTIVE_SESSION', 'Нет активной сессии');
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
    if (p.uiKit === 'flat' || p.uiKit === 'contrast') patch.uiKit = p.uiKit;
    if (isSessionSwitchMode(p.sessionSwitchMode)) patch.sessionSwitchMode = p.sessionSwitchMode;
    if (p.sessionDisplay === 'list' || p.sessionDisplay === 'tabs') patch.sessionDisplay = p.sessionDisplay;
    if (p.paneLayout === 1 || p.paneLayout === 2) patch.paneLayout = p.paneLayout;
    if (typeof p.confirmApply === 'boolean') patch.confirmApply = p.confirmApply;
    return repo.saveSettings(patch);
  }

  // ---------- Снимок ----------

  private async getSnapshot(): Promise<Snapshot> {
    const [settings, sessionsRaw, fields, trashRaw, activeId, db] = await Promise.all([
      repo.getSettings(),
      repo.getAllSessions(),
      repo.getAllFields(),
      repo.getAllTrash(),
      repo.getActiveSessionId(),
      getDb(),
    ]);
    const sessions = sortByKey(sessionsRaw);
    const summaries: SessionSummary[] = [];
    for (const s of sessions) {
      const tabCount = await db.countFromIndex('tabs', 'bySession', s.id);
      summaries.push({ ...s, tabCount });
    }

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
    const trash = [...trashRaw].sort((a, b) => b.createdAt - a.createdAt);

    return {
      activeSessionId: activeSession ? activeSession.id : null,
      sessions: summaries,
      groups,
      tabs,
      fields: [...fields].sort((a, b) => a.createdAt - b.createdAt),
      trash,
      live,
      newLive: match.newLive,
      missingIds: match.missing.map((t) => t.id),
      diff,
      settings,
      activeView: activeSession?.view ?? null,
    };
  }

  // ---------- Экспорт / импорт ----------

  private async exportData(): Promise<ExportFile> {
    const [sessions, groups, tabs, fields, trash, tombstones] = await Promise.all([
      repo.getAllSessions(),
      repo.getAllGroups(),
      repo.getAllTabs(),
      repo.getAllFields(),
      repo.getAllTrash(),
      repo.getAllTombstones(),
    ]);
    return {
      format: EXPORT_FORMAT,
      schemaVersion: EXPORT_SCHEMA_VERSION,
      exportedAt: Date.now(),
      appVersion: APP_VERSION,
      data: {
        sessions: sortByKey(sessions),
        groups: sortByKey(groups),
        tabs,
        fields,
        trash,
        tombstones,
      },
    };
  }

  private async importData(rawFile: unknown): Promise<ImportReport> {
    const file = asObject(rawFile);
    if (file.format !== EXPORT_FORMAT) {
      throw new ServiceError('IMPORT_INVALID', 'Файл не является резервной копией WTabs');
    }
    if (file.schemaVersion !== EXPORT_SCHEMA_VERSION) {
      throw new ServiceError(
        'IMPORT_VERSION',
        `Неподдерживаемая версия формата: ${String(file.schemaVersion)}. Ожидается ${EXPORT_SCHEMA_VERSION}.`,
      );
    }
    const data = asObject(file.data);
    if (!Array.isArray(data.sessions) || !Array.isArray(data.tabs) || !Array.isArray(data.groups)) {
      throw new ServiceError('IMPORT_INVALID', 'Файл повреждён: отсутствуют обязательные разделы');
    }

    let skipped = 0;

    const sessions: Session[] = [];
    const sessionIds = new Set<string>();
    for (const raw of data.sessions) {
      const s = normalizeImportedSession(raw);
      if (!s || sessionIds.has(s.id)) {
        skipped += 1;
        continue;
      }
      sessions.push(s);
      sessionIds.add(s.id);
    }

    const groups: TabGroup[] = [];
    const groupMap = new Map<string, TabGroup>();
    if (Array.isArray(data.groups)) {
      for (const raw of data.groups) {
        const g = normalizeImportedGroup(raw, sessionIds);
        if (!g || groupMap.has(g.id)) {
          skipped += 1;
          continue;
        }
        groups.push(g);
        groupMap.set(g.id, g);
      }
    }

    const tabs: TabRecord[] = [];
    const tabIds = new Set<string>();
    for (const raw of data.tabs) {
      const t = normalizeImportedTab(raw, sessionIds, groupMap);
      if (!t || tabIds.has(t.id)) {
        skipped += 1;
        continue;
      }
      tabs.push(t);
      tabIds.add(t.id);
    }

    const fields: FieldDef[] = [];
    const fieldIds = new Set<string>();
    if (Array.isArray(data.fields)) {
      for (const raw of data.fields) {
        const f = normalizeImportedField(raw);
        if (!f || fieldIds.has(f.id)) {
          skipped += 1;
          continue;
        }
        fields.push(f);
        fieldIds.add(f.id);
      }
    }

    const trash: TrashBatch[] = [];
    if (Array.isArray(data.trash)) {
      for (const raw of data.trash) {
        const b = normalizeImportedTrash(raw);
        if (!b) {
          skipped += 1;
          continue;
        }
        trash.push(b);
      }
    }

    const tombstones: Tombstone[] = [];
    if (Array.isArray(data.tombstones)) {
      for (const raw of data.tombstones) {
        const t = normalizeImportedTombstone(raw);
        if (t) tombstones.push(t);
      }
    }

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
    const prevActive = await repo.getActiveSessionId();
    const nextActive =
      prevActive && sessionIds.has(prevActive) ? prevActive : (sessions[0]?.id ?? null);
    await repo.setActiveSessionId(nextActive);
    const runtime = await repo.getRuntime();
    runtime.bindings = {};
    runtime.groupBindings = {};
    runtime.orphanBindings = {};
    await repo.saveRuntime(runtime);

    return {
      sessions: sessions.length,
      groups: groups.length,
      tabs: tabs.length,
      fields: fields.length,
      trash: trash.length,
      skipped,
    };
  }
}
