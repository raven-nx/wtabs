import { describe, expect, it } from 'vitest';
import {
  isReadOnlyRpcMethod,
  READ_ONLY_RPC_METHODS,
  shouldBroadcastStateChanged,
} from '../src/service/rpc';

describe('rpc: read-only методы не вызывают state-changed', () => {
  it('getSnapshot, getTrash, getSessionDetails, exportData и searchRecords — read-only', () => {
    expect([...READ_ONLY_RPC_METHODS]).toEqual([
      'getSnapshot',
      'getTrash',
      'getSessionDetails',
      'exportData',
      'searchRecords',
    ]);
    for (const method of [
      'getSnapshot',
      'getTrash',
      'getSessionDetails',
      'exportData',
      'searchRecords',
    ]) {
      expect(isReadOnlyRpcMethod(method)).toBe(true);
      expect(shouldBroadcastStateChanged(method)).toBe(false);
    }
  });

  it('мутирующие методы вызывают state-changed', () => {
    const mutating = [
      'capture',
      'apply',
      'createSession',
      'renameSession',
      'switchSession',
      'updateTab',
      'setFlag',
      'deleteTabs',
      'deleteGroup',
      'updateGroup',
      'restoreTrash',
      'clearTrash',
      'openRecord',
      'activateRecord',
      'moveTabs',
      'transferRecords',
      'pasteTabs',
      'duplicateTabs',
      'duplicateGroup',
      'updateView',
      'updateSettings',
      'importData',
    ];
    for (const method of mutating) {
      expect(isReadOnlyRpcMethod(method)).toBe(false);
      expect(shouldBroadcastStateChanged(method)).toBe(true);
    }
  });

  it('неизвестный метод не считается read-only', () => {
    expect(isReadOnlyRpcMethod('unknownMethod')).toBe(false);
    expect(shouldBroadcastStateChanged('unknownMethod')).toBe(true);
  });
});
