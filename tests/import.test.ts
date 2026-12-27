import { describe, expect, it } from 'vitest';
import {
  MAX_IMPORT_ENTITIES,
  MAX_IMPORT_FILE_BYTES,
  normalizeExportFile,
  normalizeImportedField,
  normalizeImportedGroup,
  normalizeImportedSession,
  normalizeImportedTab,
  normalizeImportedTombstone,
  normalizeImportedTrash,
  sanitizeCustom,
} from '../src/core/import';
import type { FieldDef } from '../src/core/types';

function makeFile(
  data: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    format: 'wtabs-backup',
    schemaVersion: 1,
    exportedAt: 1_700_000_000_000,
    appVersion: '0.2.3',
    data: {
      sessions: [],
      groups: [],
      tabs: [],
      fields: [],
      trash: [],
      tombstones: [],
      ...data,
    },
    ...overrides,
  };
}

function makeV2File(
  data: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const base = makeFile(data);
  const fullData = base.data as Record<string, unknown>;
  const counts = {
    sessions: (fullData.sessions as unknown[]).length,
    groups: (fullData.groups as unknown[]).length,
    tabs: (fullData.tabs as unknown[]).length,
    fields: (fullData.fields as unknown[]).length,
    trash: (fullData.trash as unknown[]).length,
    tombstones: (fullData.tombstones as unknown[]).length,
  };
  return {
    ...base,
    schemaVersion: 2,
    meta: { includeTrash: counts.trash > 0, counts },
    ...overrides,
  };
}

function rawSession(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: `Сессия ${id}`, sortKey: 'a0', ...overrides };
}

function rawGroup(
  id: string,
  sessionId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id, sessionId, name: `Группа ${id}`, sortKey: 'a0', ...overrides };
}

function rawTab(
  id: string,
  sessionId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    sessionId,
    url: `https://example.com/${id}`,
    title: `Tab ${id}`,
    sortKey: 'a0',
    ...overrides,
  };
}

function rawField(id: string, type: string, options: unknown[] = []): Record<string, unknown> {
  return { id, name: `Поле ${id}`, type, options };
}

function okResult(file: unknown) {
  const result = normalizeExportFile(file);
  if (!result.ok) throw new Error(`Ожидался успешный импорт, получено: ${result.code} ${result.message}`);
  return result;
}

describe('import: константы и конверт файла', () => {
  it('экспортирует лимиты OPT-01', () => {
    expect(MAX_IMPORT_FILE_BYTES).toBe(50 * 1024 * 1024);
    expect(MAX_IMPORT_ENTITIES).toBe(200_000);
  });

  it('отклоняет неверный format с IMPORT_INVALID', () => {
    for (const raw of [
      makeFile({}, { format: 'x' }),
      {},
      null,
      'not-json',
      [],
      makeFile({}, { format: undefined }),
    ]) {
      const result = normalizeExportFile(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
    }
  });

  it('отклоняет неподдерживаемый schemaVersion с IMPORT_VERSION', () => {
    for (const schemaVersion of [0, 3, -1, 1.5, '1', null, undefined, Number.NaN]) {
      const result = normalizeExportFile(makeFile({}, { schemaVersion }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('IMPORT_VERSION');
    }
  });

  it('принимает v2-файл с корректным meta', () => {
    const result = okResult(
      makeV2File({
        sessions: [rawSession('s1')],
        tabs: [rawTab('t1', 's1')],
        tombstones: [{ id: 'tab:dead1', entityType: 'tab', entityId: 'dead1', deletedAt: 10 }],
      }),
    );
    expect(result.report).toEqual({
      sessions: 1,
      groups: 0,
      tabs: 1,
      fields: 0,
      trash: 0,
      skipped: 0,
    });
    expect(result.file?.schemaVersion).toBe(2);
    expect(result.data.tombstones).toHaveLength(1);
  });

  it('импортирует v1-файл после поднятия версии формата (через миграцию)', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        tabs: [rawTab('t1', 's1')],
        trash: [
          {
            id: 'b1',
            originSessionId: 's1',
            groups: [],
            tabs: [rawTab('tt1', 's1')],
          },
        ],
      }),
    );
    expect(result.report.sessions).toBe(1);
    expect(result.report.tabs).toBe(1);
    expect(result.report.trash).toBe(1);
    expect(result.file?.schemaVersion).toBe(2);
    expect(result.file?.meta.includeTrash).toBe(true);
    expect(result.data.trash[0]!.tabs).toHaveLength(1);
  });

  it('отклоняет v2-файл без meta с IMPORT_INVALID', () => {
    const file = makeV2File();
    delete file.meta;
    const result = normalizeExportFile(file);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
  });

  it('отклоняет v2-файл с некорректным meta с IMPORT_INVALID', () => {
    for (const meta of [
      null,
      {},
      { includeTrash: true },
      { includeTrash: 'true', counts: { sessions: 0, groups: 0, tabs: 0, fields: 0, trash: 0, tombstones: 0 } },
      { includeTrash: true, counts: { sessions: 0, groups: 0, tabs: 0, fields: 0, trash: 0, tombstones: 'x' } },
    ]) {
      const result = normalizeExportFile(makeV2File({}, { meta }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
    }
  });

  it('отклоняет отсутствие обязательных массивов sessions/tabs/groups', () => {
    for (const data of [
      undefined,
      {},
      { sessions: [], tabs: [] },
      { sessions: [], groups: [] },
      { tabs: [], groups: [] },
      { sessions: 'no', groups: [], tabs: [] },
      { sessions: [], groups: {}, tabs: [] },
    ]) {
      const result = normalizeExportFile(makeFile({}, { data }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
    }
  });

  it('отклоняет файл с превышением MAX_IMPORT_ENTITIES', () => {
    const many = new Array<unknown>(MAX_IMPORT_ENTITIES + 1).fill({});
    const result = normalizeExportFile(makeFile({ fields: many }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
  });

  it('учитывает вложенные сущности корзины в лимите', () => {
    const batch = {
      id: 'b1',
      originSessionId: 's1',
      tabs: new Array<unknown>(MAX_IMPORT_ENTITIES + 1).fill({}),
    };
    const result = normalizeExportFile(makeFile({ trash: [batch] }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('IMPORT_INVALID');
  });

  it('полный валидный v1-файл возвращает report и нормализованные data', () => {
    const result = okResult(
      makeFile({
        fields: [
          rawField('f-text', 'text'),
          rawField('f-select', 'select', [
            { id: 'opt1', name: 'Опция 1', color: 'blue' },
            { id: 'opt2', name: 'Опция 2' },
            { id: '', name: 'Битая' },
            { id: 'opt3' },
          ]),
          { id: 'f-bad', name: 'Битое поле', type: 'unknown', options: [] },
        ],
        sessions: [
          rawSession('s1', {
            view: {
              mode: 'expanded',
              urlDisplay: 'hidden',
              visibleFields: ['sys.title', 'f-text', 'ghost'],
            },
          }),
        ],
        groups: [rawGroup('g1', 's1')],
        tabs: [
          rawTab('t1', 's1', {
            groupId: 'g1',
            custom: { 'f-text': 'заметка', 'f-select': 'opt1', ghost: 'x' },
          }),
          rawTab('t2', 's1', {
            url: 'https://example.com/pinned',
            pinned: true,
            groupId: 'g1',
            sortKey: 'a1',
          }),
        ],
        trash: [
          {
            id: 'b1',
            createdAt: 100,
            label: '',
            originSessionId: 's1',
            groups: [rawGroup('tg1', 's1')],
            tabs: [rawTab('tt1', 's1', { groupId: 'tg1' })],
          },
        ],
        tombstones: [
          { id: 'tab:dead1', entityType: 'tab', entityId: 'dead1', deletedAt: 500 },
        ],
      }),
    );

    expect(result.report).toEqual({
      sessions: 1,
      groups: 1,
      tabs: 2,
      fields: 2,
      trash: 1,
      skipped: 1, // битое поле; лишние опции отбрасываются молча
    });
    expect(result.data.fields[1]!.options).toEqual([
      { id: 'opt1', name: 'Опция 1', color: 'blue' },
      { id: 'opt2', name: 'Опция 2' },
    ]);
    expect(result.data.sessions[0]!.view.visibleFields).toEqual(['sys.title', 'f-text']);
    expect(result.data.sessions[0]!.view.mode).toBe('expanded');

    const t1 = result.data.tabs.find((t) => t.id === 't1')!;
    expect(t1.groupId).toBe('g1');
    expect(t1.custom).toEqual({ 'f-text': 'заметка', 'f-select': 'opt1' });

    const t2 = result.data.tabs.find((t) => t.id === 't2')!;
    expect(t2.pinned).toBe(true);
    expect(t2.groupId).toBeNull();

    expect(result.data.trash[0]!.label).toBe('Удалённые вкладки');
    expect(result.data.trash[0]!.originSessionName).toBe('Сессия');
    expect(result.data.trash[0]!.tabs[0]!.groupId).toBe('tg1');
    expect(result.data.tombstones).toEqual([
      { id: 'tab:dead1', entityType: 'tab', entityId: 'dead1', deletedAt: 500 },
    ]);
  });
});

describe('import: id, дубли и ссылки', () => {
  it('отбрасывает сущности с отсутствующим/пустым id и дубли id, считая skipped', () => {
    const result = okResult(
      makeFile({
        sessions: [
          rawSession('s1'),
          rawSession('s1'),
          rawSession('   '),
          { name: 'Без id' },
        ],
        groups: [
          rawGroup('g1', 's1'),
          rawGroup('g1', 's1'),
          rawGroup('', 's1'),
          rawGroup('g-no-session', 'missing'),
        ],
        tabs: [
          rawTab('t1', 's1'),
          rawTab('t1', 's1'),
          rawTab('', 's1'),
          rawTab('t-no-session', 'missing'),
        ],
        fields: [
          rawField('f1', 'text'),
          rawField('f1', 'number'),
          rawField('', 'text'),
          { id: 'f-bad', name: 'Плохой тип', type: 'nope' },
        ],
        trash: [
          { id: 'b1', originSessionId: 's1', groups: [], tabs: [] },
          { id: 'b1', originSessionId: 's1', groups: [], tabs: [] },
          { id: 'b2', groups: [], tabs: [] },
          { id: '', originSessionId: 's1', groups: [], tabs: [] },
        ],
        tombstones: [
          { id: 'tab:t1', entityType: 'tab', entityId: 't1' },
          { id: 'tab:t1', entityType: 'tab', entityId: 't1' },
          { id: 'tab:t2', entityType: 'tab', entityId: 'wrong' },
          { id: 'group:g1', entityType: 'unknown', entityId: 'g1' },
          { id: 'tab:', entityType: 'tab', entityId: '' },
        ],
      }),
    );

    expect(result.report).toEqual({
      sessions: 1,
      groups: 1,
      tabs: 1,
      fields: 1,
      trash: 1,
      skipped: 3 + 3 + 3 + 3 + 3 + 4,
    });
    expect(result.data.sessions.map((s) => s.id)).toEqual(['s1']);
    expect(result.data.groups.map((g) => g.id)).toEqual(['g1']);
    expect(result.data.tabs.map((t) => t.id)).toEqual(['t1']);
    expect(result.data.fields.map((f) => f.id)).toEqual(['f1']);
    expect(result.data.trash.map((b) => b.id)).toEqual(['b1']);
    expect(result.data.tombstones.map((t) => t.id)).toEqual(['tab:t1']);
  });

  it('у записи из чужой группы groupId = null, запись остаётся', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1'), rawSession('s2')],
        groups: [rawGroup('g2', 's2')],
        tabs: [rawTab('t1', 's1', { groupId: 'g2' }), rawTab('t2', 's1', { groupId: 'nope' })],
      }),
    );
    expect(result.report.tabs).toBe(2);
    expect(result.report.skipped).toBe(0);
    expect(result.data.tabs[0]!.groupId).toBeNull();
    expect(result.data.tabs[1]!.groupId).toBeNull();
  });

  it('pinned = true с группой даёт groupId = null', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        groups: [rawGroup('g1', 's1')],
        tabs: [rawTab('t1', 's1', { pinned: true, groupId: 'g1' })],
      }),
    );
    expect(result.report.tabs).toBe(1);
    expect(result.report.skipped).toBe(0);
    expect(result.data.tabs[0]!.pinned).toBe(true);
    expect(result.data.tabs[0]!.groupId).toBeNull();
  });
});

describe('import: sortKey и порядок', () => {
  it('пустой sortKey заменяется на детерминированный ключ', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1', { sortKey: '' })],
        groups: [rawGroup('g1', 's1', { sortKey: '  ' })],
        tabs: [rawTab('t1', 's1', { groupId: 'g1', sortKey: '' })],
      }),
    );
    expect(result.data.sessions[0]!.sortKey).toBe('a0');
    expect(result.data.groups[0]!.sortKey).toBe('a0');
    expect(result.data.tabs[0]!.sortKey).toBe('a0');
  });

  it('дубли sortKey в закреплённых переназначаются только в этом контейнере', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        tabs: [
          rawTab('p-b', 's1', { pinned: true, sortKey: 'm0' }),
          rawTab('p-a', 's1', { pinned: true, sortKey: 'm0' }),
          rawTab('top', 's1', { sortKey: 'z0' }),
        ],
      }),
    );
    const pinned = result.data.tabs.filter((t) => t.pinned);
    const byId = new Map(pinned.map((t) => [t.id, t]));
    expect(new Set(pinned.map((t) => t.sortKey)).size).toBe(2);
    expect(byId.get('p-a')!.sortKey < byId.get('p-b')!.sortKey).toBe(true);
    // Верхний уровень не затронут.
    expect(result.data.tabs.find((t) => t.id === 'top')!.sortKey).toBe('z0');
  });

  it('дубли sortKey на верхнем уровне tabs+groups переназначаются детерминированно и сохраняют порядок', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        groups: [rawGroup('g-b', 's1', { sortKey: 'a0' })],
        tabs: [
          rawTab('t-z', 's1', { sortKey: 'b0' }),
          rawTab('t-b', 's1', { sortKey: 'a0' }),
          rawTab('t-a', 's1', { sortKey: 'a0' }),
        ],
      }),
    );
    const top: Array<{ id: string; sortKey: string }> = [
      ...result.data.groups.map((g) => ({ id: g.id, sortKey: g.sortKey })),
      ...result.data.tabs.map((t) => ({ id: t.id, sortKey: t.sortKey })),
    ];
    top.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    expect(new Set(top.map((x) => x.sortKey)).size).toBe(4);
    // При равных a0 порядок по id: g-b, t-a, t-b, затем b0 — t-z.
    expect(top.map((x) => x.id)).toEqual(['g-b', 't-a', 't-b', 't-z']);
  });

  it('дубли sortKey внутри группы переназначаются отдельно от других групп', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        groups: [rawGroup('g1', 's1'), rawGroup('g2', 's1', { sortKey: 'a1' })],
        tabs: [
          rawTab('a2', 's1', { groupId: 'g1', sortKey: 'a0' }),
          rawTab('a1', 's1', { groupId: 'g1', sortKey: 'a0' }),
          rawTab('other', 's1', { groupId: 'g2', sortKey: 'a0' }),
        ],
      }),
    );
    const g1Tabs = result.data.tabs.filter((t) => t.groupId === 'g1');
    const other = result.data.tabs.find((t) => t.id === 'other')!;
    expect(g1Tabs[0]!.sortKey).not.toBe(g1Tabs[1]!.sortKey);
    const sorted = [...g1Tabs].sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
    expect(sorted.map((t) => t.id)).toEqual(['a1', 'a2']);
    expect(other.sortKey).toBe('a0');
  });
});

describe('import: запрещённые URL и faviconUrl', () => {
  it('отбрасывает вкладки с javascript:/data: без учёта регистра и пробелов', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        tabs: [
          rawTab('js', 's1', { url: 'javascript:alert(1)' }),
          rawTab('js2', 's1', { url: '  JaVaScRiPt:alert(1)' }),
          rawTab('js3', 's1', { url: 'java\tscript:alert(1)' }),
          rawTab('data', 's1', { url: 'data:text/html,<b>x</b>' }),
          rawTab('data2', 's1', { url: ' DATA:image/png;base64,AAAA' }),
          rawTab('ok-http', 's1', { url: 'https://example.com' }),
          rawTab('ok-file', 's1', { url: 'file:///C:/a.txt' }),
          rawTab('ok-empty', 's1', { url: '' }),
        ],
      }),
    );
    expect(result.data.tabs.map((t) => t.id)).toEqual(['ok-http', 'ok-file', 'ok-empty']);
    expect(result.report.tabs).toBe(3);
    expect(result.report.skipped).toBe(5);
  });

  it('в корзине вкладки с запрещёнными URL удаляются из снимка, пакет остаётся', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        trash: [
          {
            id: 'b1',
            originSessionId: 's1',
            groups: [],
            tabs: [
              rawTab('bad-js', 's1', { url: 'javascript:void(0)' }),
              rawTab('bad-data', 's1', { url: 'DATA:text/plain,x' }),
              rawTab('good', 's1'),
            ],
          },
          {
            id: 'b2',
            originSessionId: 's1',
            tabs: [rawTab('bad-only', 's1', { url: ' javascript:x' })],
          },
        ],
      }),
    );
    expect(result.report.trash).toBe(2);
    expect(result.report.tabs).toBe(0);
    expect(result.report.skipped).toBe(3);
    expect(result.data.trash[0]!.tabs.map((t) => t.id)).toEqual(['good']);
    expect(result.data.trash[1]!.tabs).toEqual([]);
  });

  it('faviconUrl с data: молча заменяется на null и не увеличивает skipped', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        tabs: [
          rawTab('t1', 's1', { faviconUrl: 'data:image/png;base64,AAAA' }),
          rawTab('t2', 's1', { faviconUrl: '  DATA:image/png;base64,BBBB', sortKey: 'a1' }),
          rawTab('t3', 's1', { faviconUrl: 'https://example.com/favicon.ico', sortKey: 'a2' }),
          rawTab('t4', 's1', { faviconUrl: 123, sortKey: 'a3' }),
        ],
      }),
    );
    expect(result.report.skipped).toBe(0);
    const byId = new Map(result.data.tabs.map((t) => [t.id, t]));
    expect(byId.get('t1')!.faviconUrl).toBeNull();
    expect(byId.get('t2')!.faviconUrl).toBeNull();
    expect(byId.get('t3')!.faviconUrl).toBe('https://example.com/favicon.ico');
    expect(byId.get('t4')!.faviconUrl).toBeNull();
  });
});

describe('import: custom и пользовательские поля', () => {
  const fieldsRaw = [
    rawField('f-text', 'text'),
    rawField('f-url', 'url'),
    rawField('f-number', 'number'),
    rawField('f-date', 'date'),
    rawField('f-check', 'checkbox'),
    rawField('f-select', 'select', [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ]),
    rawField('f-multi', 'multiSelect', [
      { id: 'x', name: 'X' },
      { id: 'y', name: 'Y' },
    ]),
  ];

  it('отбрасывает ключи, неверные типы, опции и запрещённые URL молча', () => {
    const result = okResult(
      makeFile({
        fields: fieldsRaw,
        sessions: [rawSession('s1')],
        tabs: [
          rawTab('t1', 's1', {
            custom: {
              'f-text': 'ok',
              'f-url': 'https://example.com',
              'f-number': 42,
              'f-date': 1_700_000_000_000,
              'f-check': true,
              'f-select': 'b',
              'f-multi': ['y', 'x', 'y'],
              'f-multi-dupe': 'nope',
              ghost: 'unknown',
            },
          }),
          rawTab('t2', 's1', {
            sortKey: 'a1',
            custom: {
              'f-text': 123,
              'f-url': 'javascript:alert(1)',
              'f-number': '42',
              'f-date': '2026-01-01',
              'f-check': 'yes',
              'f-select': 'c',
              'f-multi': ['x', 'z'],
            },
          }),
          rawTab('t3', 's1', {
            sortKey: 'a2',
            custom: {
              'f-text': '',
              'f-number': 0,
              'f-check': false,
              'f-select': null,
              'f-multi': null,
              'f-date': null,
              'f-url': 'data:text/html,x',
            },
          }),
        ],
      }),
    );
    expect(result.report.skipped).toBe(0);
    const byId = new Map(result.data.tabs.map((t) => [t.id, t]));
    expect(byId.get('t1')!.custom).toEqual({
      'f-text': 'ok',
      'f-url': 'https://example.com',
      'f-number': 42,
      'f-date': 1_700_000_000_000,
      'f-check': true,
      'f-select': 'b',
      'f-multi': ['y', 'x'],
    });
    expect(byId.get('t2')!.custom).toEqual({});
    expect(byId.get('t3')!.custom).toEqual({
      'f-text': '',
      'f-number': 0,
      'f-check': false,
      'f-select': null,
      'f-multi': null,
      'f-date': null,
    });
  });

  it('custom в корзине фильтруется по импортированным fields', () => {
    const result = okResult(
      makeFile({
        fields: [rawField('f-number', 'number')],
        sessions: [rawSession('s1')],
        trash: [
          {
            id: 'b1',
            originSessionId: 's1',
            groups: [],
            tabs: [
              rawTab('tt1', 's1', {
                custom: { 'f-number': 7, ghost: 'x', 'f-text': 'y' },
              }),
            ],
          },
        ],
      }),
    );
    expect(result.data.trash[0]!.tabs[0]!.custom).toEqual({ 'f-number': 7 });
  });

  it('sanitizeCustom и normalizeImportedField работают напрямую', () => {
    const field = normalizeImportedField(rawField('f', 'multiSelect', [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ]))!;
    const fields = new Map<string, FieldDef>([[field.id, field]]);
    expect(sanitizeCustom({ f: ['a', 'b', 'a'], x: 'y' }, fields)).toEqual({ f: ['a', 'b'] });
    expect(sanitizeCustom({ f: ['a', 'bad'] }, fields)).toEqual({});
    expect(sanitizeCustom(null, fields)).toEqual({});
    expect(normalizeImportedField({ id: 'x', name: 'X', type: 'bad' })).toBeNull();
  });
});

describe('import: tombstones и корзина', () => {
  it('валидные tombstones остаются, невалидные и с неверным id попадают в skipped', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        tombstones: [
          { id: 'session:s1', entityType: 'session', entityId: 's1', deletedAt: 10 },
          { id: 'group:g1', entityType: 'group', entityId: 'g1' },
          { id: 'tab:wrong', entityType: 'tab', entityId: 't1' },
          { id: 'tab:t2', entityType: 'tab', entityId: 't2' },
          { id: 'tab:t3', entityType: 'bad', entityId: 't3' },
          { id: 'tab:', entityType: 'tab', entityId: '' },
          { id: '', entityType: 'tab', entityId: 't4' },
        ],
      }),
    );
    expect(result.data.tombstones.map((t) => t.id)).toEqual([
      'session:s1',
      'group:g1',
      'tab:t2',
    ]);
    expect(result.data.tombstones[1]!.deletedAt).toBeTypeOf('number');
    expect(result.report.skipped).toBe(4);
  });

  it('невалидный пакет корзины и битые вложенные сущности считаются в skipped', () => {
    const result = okResult(
      makeFile({
        fields: [rawField('f-check', 'checkbox')],
        sessions: [rawSession('s1')],
        trash: [
          { originSessionId: 's1', tabs: [] }, // нет id
          { id: 'b-no-origin', tabs: [] }, // нет originSessionId
          {
            id: 'b1',
            originSessionId: 's1',
            groups: [
              rawGroup('tg1', 's1'),
              rawGroup('tg1', 's1'), // дубль
              rawGroup('tg-foreign', 'other-session'), // чужая сессия
            ],
            tabs: [
              rawTab('tt1', 's1', { groupId: 'tg1', custom: { 'f-check': true } }),
              rawTab('tt1', 's1'), // дубль
              rawTab('tt-missing-id', 's1', { id: '' }),
              rawTab('tt-foreign', 'other-session'),
              rawTab('tt-js', 's1', { url: 'javascript:alert(1)' }),
              rawTab('tt-unknown-group', 's1', { groupId: 'ghost', sortKey: 'a1' }),
            ],
          },
        ],
      }),
    );
    expect(result.report.trash).toBe(1);
    expect(result.report.skipped).toBe(2 + 2 + 4);
    const batch = result.data.trash[0]!;
    expect(batch.groups.map((g) => g.id)).toEqual(['tg1']);
    const byId = new Map(batch.tabs.map((t) => [t.id, t]));
    expect([...byId.keys()].sort()).toEqual(['tt-unknown-group', 'tt1']);
    expect(byId.get('tt1')!.groupId).toBe('tg1');
    expect(byId.get('tt1')!.custom).toEqual({ 'f-check': true });
    expect(byId.get('tt-unknown-group')!.groupId).toBeNull();
  });

  it('нормализует дубли sortKey внутри снимка корзины', () => {
    const result = okResult(
      makeFile({
        sessions: [rawSession('s1')],
        trash: [
          {
            id: 'b1',
            originSessionId: 's1',
            groups: [],
            tabs: [
              rawTab('tt-b', 's1', { sortKey: 'a0' }),
              rawTab('tt-a', 's1', { sortKey: 'a0' }),
            ],
          },
        ],
      }),
    );
    const tabs = result.data.trash[0]!.tabs;
    expect(new Set(tabs.map((t) => t.sortKey)).size).toBe(2);
    const sorted = [...tabs].sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));
    expect(sorted.map((t) => t.id)).toEqual(['tt-a', 'tt-b']);
  });
});

describe('import: экспортированные нормализаторы', () => {
  it('normalizeImportedSession/Group/Tab/Trash/Tombstone возвращают null на битых данных', () => {
    expect(normalizeImportedSession({})).toBeNull();
    expect(normalizeImportedGroup({ id: 'g1', sessionId: 's1' }, new Set())).toBeNull();
    expect(normalizeImportedTab({ id: 't1', sessionId: 's1', url: 'javascript:x' }, new Set(['s1']), new Map())).toBeNull();
    expect(normalizeImportedTrash({ id: 'b1' })).toBeNull();
    expect(normalizeImportedTombstone({ id: 'tab:x', entityType: 'tab', entityId: 'y' })).toBeNull();
  });

  it('normalizeImportedTab применяет правила группы, pinned и faviconUrl', () => {
    const sessions = new Set(['s1']);
    const groups = new Map([
      ['g1', normalizeImportedGroup({ id: 'g1', sessionId: 's1' }, sessions)!],
    ]);
    const pinned = normalizeImportedTab(
      { id: 't1', sessionId: 's1', pinned: true, groupId: 'g1', faviconUrl: 'data:image/png;base64,x' },
      sessions,
      groups,
    )!;
    expect(pinned.groupId).toBeNull();
    expect(pinned.faviconUrl).toBeNull();
    const inGroup = normalizeImportedTab(
      { id: 't2', sessionId: 's1', groupId: 'g1', url: 'https://example.com' },
      sessions,
      groups,
    )!;
    expect(inGroup.groupId).toBe('g1');
  });
});
