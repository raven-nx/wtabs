// Минимальная подмена `wxt/browser` для тестов сервиса и репозиториев: только storage.local/session.

export interface FakeStorageArea {
  get(keys?: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const localData = new Map<string, unknown>();
const sessionData = new Map<string, unknown>();

function createArea(data: Map<string, unknown>): FakeStorageArea {
  return {
    async get(keys) {
      if (keys === undefined) return Object.fromEntries(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (data.has(key)) result[key] = data.get(key);
      }
      return result;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) data.delete(key);
    },
  };
}

export const browser = {
  storage: {
    local: createArea(localData),
    session: createArea(sessionData),
  },
};

export function resetBrowserStorage(): void {
  localData.clear();
  sessionData.clear();
}
