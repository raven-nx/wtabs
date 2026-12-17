import { describe, expect, it } from 'vitest';
import { computeDiff, matchSessionToLive } from '../src/core/reconcile';
import { makeGroup, makeLive, makeTab } from './helpers';

describe('matchSessionToLive', () => {
  it('сопоставляет по привязкам даже при смене URL', () => {
    const tabs = [makeTab({ id: 'r1', url: 'https://a.test' })];
    const live = [makeLive({ nativeId: 7, url: 'https://b.test' })];
    const m = matchSessionToLive(tabs, live, { r1: 7 });
    expect(m.matches.get('r1')?.nativeId).toBe(7);
    expect(m.newLive).toEqual([]);
    expect(m.missing).toEqual([]);
  });

  it('сопоставляет по URL жадно и в порядке live', () => {
    const tabs = [
      makeTab({ id: 'r1', url: 'https://same.test' }),
      makeTab({ id: 'r2', url: 'https://same.test' }),
    ];
    const live = [
      makeLive({ nativeId: 1, index: 0, url: 'https://other.test' }),
      makeLive({ nativeId: 2, index: 1, url: 'https://same.test' }),
      makeLive({ nativeId: 3, index: 2, url: 'https://same.test' }),
    ];
    const m = matchSessionToLive(tabs, live, {});
    expect(m.matches.get('r1')?.nativeId).toBe(2);
    expect(m.matches.get('r2')?.nativeId).toBe(3);
    expect(m.newLive.map((t) => t.nativeId)).toEqual([1]);
  });

  it('игнорирует orphan-вкладки', () => {
    const tabs = [makeTab({ id: 'r1', url: 'https://a.test' })];
    const live = [
      makeLive({ nativeId: 1, url: 'https://a.test' }),
      makeLive({ nativeId: 2, index: 1, url: 'https://a.test' }),
    ];
    const m = matchSessionToLive(tabs, live, {}, new Set([1]));
    expect(m.matches.get('r1')?.nativeId).toBe(2);
    expect(m.newLive).toEqual([]);
  });

  it('записи без live попадают в missing', () => {
    const tabs = [makeTab({ id: 'r1' }), makeTab({ id: 'r2', url: 'https://lost.test' })];
    const live = [makeLive({ nativeId: 1, url: 'https://example.com/1' })];
    const m = matchSessionToLive(tabs, live, {});
    expect(m.missing.map((t) => t.id)).toEqual(['r2']);
  });
});

describe('computeDiff', () => {
  it('считает расхождения URL, закрепления, порядка и количества', () => {
    const tabs = [
      makeTab({ id: 'r1', url: 'https://new.test', sortKey: 'a0' }),
      makeTab({ id: 'r2', url: 'https://two.test', pinned: true, sortKey: 'a1' }),
      makeTab({ id: 'r3', url: 'https://absent.test', sortKey: 'a2' }),
    ];
    const groups = [makeGroup()];
    // В браузере закреплённая вкладка идёт первой — как и в желаемом порядке (сначала pinned).
    const live = [
      makeLive({ nativeId: 2, index: 0, url: 'https://two.test', pinned: false }),
      makeLive({ nativeId: 1, index: 1, url: 'https://old.test', pinned: true }),
      makeLive({ nativeId: 3, index: 2, url: 'https://extra.test' }),
    ];
    const match = matchSessionToLive(tabs, live, { r1: 1, r2: 2 });
    const diff = computeDiff(tabs, groups, live, match);
    expect(diff).toEqual({
      liveCount: 3,
      dbCount: 3,
      newLiveCount: 1,
      missingCount: 1,
      urlMismatchCount: 1,
      pinnedMismatchCount: 2,
      orderChanged: false,
    });
  });

  it('фиксирует изменение порядка', () => {
    const tabs = [
      makeTab({ id: 'r1', url: 'https://one.test', sortKey: 'a0' }),
      makeTab({ id: 'r2', url: 'https://two.test', sortKey: 'a1' }),
    ];
    const live = [
      makeLive({ nativeId: 2, index: 0, url: 'https://two.test' }),
      makeLive({ nativeId: 1, index: 1, url: 'https://one.test' }),
    ];
    const diff = computeDiff(tabs, [], live, matchSessionToLive(tabs, live, {}));
    expect(diff.orderChanged).toBe(true);
    expect(diff.urlMismatchCount).toBe(0);
  });
});
