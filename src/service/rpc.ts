export const RPC_PORT_NAME = 'wtabs';

export type RpcErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'NO_ACTIVE_SESSION'
  | 'BROWSER_API'
  | 'IMPORT_INVALID'
  | 'IMPORT_VERSION'
  | 'INTERNAL';

export interface RpcError {
  code: RpcErrorCode;
  message: string;
}

export class ServiceError extends Error {
  readonly code: RpcErrorCode;

  constructor(code: RpcErrorCode, message: string) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
  }
}

export interface RpcRequest {
  kind: 'req';
  id: string;
  method: string;
  params?: unknown;
}

export interface RpcSuccess {
  kind: 'res';
  id: string;
  ok: true;
  result: unknown;
}

export interface RpcFailure {
  kind: 'res';
  id: string;
  ok: false;
  error: RpcError;
}

export type RpcResponse = RpcSuccess | RpcFailure;

export type RpcEventName = 'state-changed' | 'live-changed';

export interface RpcEvent {
  kind: 'event';
  event: RpcEventName;
}

export type RpcMessage = RpcRequest | RpcResponse | RpcEvent;

/**
 * RPC-методы только для чтения. После их успешного выполнения фон не рассылает
 * `state-changed`: иначе UI перезапускает загрузку снимка по кругу (например,
 * `getTrash` при открытой корзине вызывает новый `getTrash`).
 * Список должен совпадать с read-only ветками `WTabsService.dispatch`.
 */
export const READ_ONLY_RPC_METHODS = [
  'getSnapshot',
  'getTrash',
  'getSessionDetails',
  'exportData',
  'searchRecords',
] as const;

export type ReadOnlyRpcMethod = (typeof READ_ONLY_RPC_METHODS)[number];

const READ_ONLY_RPC_SET: ReadonlySet<string> = new Set(READ_ONLY_RPC_METHODS);

/** Является ли RPC-метод только читающим (без broadcast `state-changed`). */
export function isReadOnlyRpcMethod(method: string): method is ReadOnlyRpcMethod {
  return READ_ONLY_RPC_SET.has(method);
}

/** Нужно ли рассылать `state-changed` после успешного выполнения RPC-метода. */
export function shouldBroadcastStateChanged(method: string): boolean {
  return !isReadOnlyRpcMethod(method);
}

export function isRpcResponse(value: unknown): value is RpcResponse {
  if (!value || typeof value !== 'object') return false;
  const v = value as { kind?: unknown; id?: unknown };
  return v.kind === 'res' && typeof v.id === 'string';
}

export function isRpcEvent(value: unknown): value is RpcEvent {
  if (!value || typeof value !== 'object') return false;
  return (value as { kind?: unknown }).kind === 'event';
}
