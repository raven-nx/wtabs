import { defineBackground } from 'wxt/utils/define-background';
import { browser, type Browser } from 'wxt/browser';
import { adapter } from '../src/browser/adapter';
import { RPC_PORT_NAME, ServiceError, shouldBroadcastStateChanged } from '../src/service/rpc';
import type { RpcEvent, RpcEventName, RpcRequest, RpcResponse } from '../src/service/rpc';
import { WTabsService } from '../src/service/service';

type Port = Browser.runtime.Port;

export default defineBackground(() => {
  const ports = new Set<Port>();
  let service: WTabsService | null = null;
  const getService = (): WTabsService => {
    if (!service) service = new WTabsService(adapter);
    return service;
  };

  const post = (port: Port, message: RpcResponse | RpcEvent): void => {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  };

  const broadcast = (event: RpcEventName): void => {
    const message: RpcEvent = { kind: 'event', event };
    for (const port of [...ports]) post(port, message);
  };

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== RPC_PORT_NAME) return;
    ports.add(port);
    port.onDisconnect.addListener(() => {
      ports.delete(port);
    });
    port.onMessage.addListener((raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Partial<RpcRequest>;
      if (msg.kind !== 'req' || typeof msg.id !== 'string' || typeof msg.method !== 'string') return;
      const requestId = msg.id;
      const method = msg.method;
      void (async () => {
        try {
          const result = await getService().handle(method, msg.params);
          post(port, { kind: 'res', id: requestId, ok: true, result } satisfies RpcResponse);
          if (shouldBroadcastStateChanged(method)) broadcast('state-changed');
        } catch (error) {
          const code = error instanceof ServiceError ? error.code : 'INTERNAL';
          post(port, {
            kind: 'res',
            id: requestId,
            ok: false,
            error: { code, message: error instanceof Error ? error.message : String(error) },
          } satisfies RpcResponse);
          if (code === 'INTERNAL') console.error('WTabs: ошибка команды', method, error);
        }
      })();
    });
  });

  // События браузера: только уведомляем UI, в доменную БД не пишем.
  let liveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleLive = (): void => {
    if (liveTimer !== null) return;
    liveTimer = setTimeout(() => {
      liveTimer = null;
      broadcast('live-changed');
    }, 150);
  };
  adapter.onChange(scheduleLive);
  adapter.onTabRemoved((nativeId) => {
    void getService()
      .pruneNativeTab(nativeId)
      .then(() => broadcast('state-changed'))
      .catch((error: unknown) => console.error('WTabs: pruneNativeTab', error));
  });
});
