// RPC-клиент UI: одно долгоживущее подключение к Service Worker по порту.
// UI никогда не пишет в IndexedDB и не вызывает tabs.* для изменений — только эти вызовы.

import { browser, type Browser } from 'wxt/browser';
import { RPC_PORT_NAME, isRpcEvent, isRpcResponse } from '../service/rpc';
import type { RpcErrorCode, RpcEventName, RpcRequest } from '../service/rpc';

export class RpcCallError extends Error {
  readonly code: RpcErrorCode;

  constructor(code: RpcErrorCode, message: string) {
    super(message);
    this.name = 'RpcCallError';
    this.code = code;
  }
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type EventListener = (event: RpcEventName) => void;

const CALL_TIMEOUT_MS = 30_000;
const RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_ATTEMPTS = 20;

export class RpcClient {
  private port: Browser.runtime.Port | null = null;
  private readonly pending = new Map<string, PendingCall>();
  private readonly listeners = new Set<EventListener>();
  private seq = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private disposed = false;

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private ensurePort(): Browser.runtime.Port {
    if (this.port) return this.port;
    let port: Browser.runtime.Port;
    try {
      port = browser.runtime.connect({ name: RPC_PORT_NAME });
    } catch {
      throw new RpcCallError(
        'INTERNAL',
        'Фоновая служба расширения недоступна. Перезагрузите расширение и обновите страницу.',
      );
    }
    this.port = port;
    this.reconnectAttempts = 0;
    port.onMessage.addListener((raw: unknown) => this.handleMessage(raw));
    port.onDisconnect.addListener(() => {
      // Читаем lastError, чтобы Chrome не писал предупреждение в консоль.
      void browser.runtime.lastError;
      if (this.port === port) this.port = null;
      this.rejectAll('Соединение с фоновой службой потеряно. Повторите действие.');
      this.scheduleReconnect();
    });
    return port;
  }

  private rejectAll(message: string): void {
    for (const [id, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new RpcCallError('INTERNAL', message));
      this.pending.delete(id);
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.port) return;
      this.reconnectAttempts += 1;
      try {
        this.ensurePort();
      } catch {
        this.scheduleReconnect();
      }
    }, RECONNECT_DELAY_MS);
  }

  private handleMessage(raw: unknown): void {
    if (isRpcResponse(raw)) {
      const call = this.pending.get(raw.id);
      if (!call) return;
      this.pending.delete(raw.id);
      clearTimeout(call.timer);
      if (raw.ok) {
        call.resolve(raw.result);
      } else {
        call.reject(new RpcCallError(raw.error.code, raw.error.message));
      }
      return;
    }
    if (isRpcEvent(raw)) {
      for (const listener of [...this.listeners]) {
        try {
          listener(raw.event);
        } catch (error) {
          console.error('WTabs: ошибка обработчика события', error);
        }
      }
    }
  }

  call<T>(method: string, params?: unknown, timeoutMs: number = CALL_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let port: Browser.runtime.Port;
      try {
        port = this.ensurePort();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const id = `r${(this.seq += 1)}`;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new RpcCallError('INTERNAL', 'Превышено время ожидания ответа службы. Повторите действие.'));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      const request: RpcRequest = { kind: 'req', id, method, params };
      try {
        port.postMessage(request);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RpcCallError('INTERNAL', 'Не удалось отправить запрос фоновой службе.'));
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.rejectAll('Соединение закрыто.');
    const port = this.port;
    this.port = null;
    if (port) {
      try {
        port.disconnect();
      } catch {
        // ignore
      }
    }
    this.listeners.clear();
  }
}

/** Общий клиент для страницы приложения и попапа (у каждого документа свой экземпляр). */
export const rpc = new RpcClient();
