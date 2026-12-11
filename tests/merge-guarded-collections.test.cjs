'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('confirmed clause and chapter edits keep independent external rows and fields', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-guarded-collections-'));
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
  try {
    const { mergeGuardedCollection } = await server.ssrLoadModule('/src/utils/mergeGuardedCollections.ts');
    const before = [{ id: 'A', title: '标题一', summary: '原摘要' }, { id: 'B', title: '标题二', summary: '' }];
    const local = [{ id: 'A', title: '我的标题', summary: '原摘要' }, { id: 'B', title: '标题二', summary: '' }];
    const remote = [{ id: 'A', title: '外部标题', summary: '外部摘要' }, { id: 'B', title: '外部另一章', summary: '' }, { id: 'C', title: '外部新增章', summary: '' }];
    assert.deepEqual(mergeGuardedCollection(before, local, remote, 'id'), [
      { id: 'A', title: '我的标题', summary: '外部摘要' }, { id: 'B', title: '外部另一章', summary: '' }, { id: 'C', title: '外部新增章', summary: '' },
    ]);
    const baseClauses = [{ no: '1', title: '原条款', linkedItemIds: [] }, { no: '2', title: '第二条', linkedItemIds: [] }];
    const localClauses = [{ no: '1', title: '本地条款', linkedItemIds: [] }, baseClauses[1]];
    const remoteClauses = [{ no: '1', title: '外部条款', linkedItemIds: ['WI-1'] }, { no: '2', title: '外部第二条', linkedItemIds: [] }, { no: '3', title: '新增条款', linkedItemIds: [] }];
    assert.deepEqual(mergeGuardedCollection(baseClauses, localClauses, remoteClauses, 'no'), [
      { no: '1', title: '本地条款', linkedItemIds: ['WI-1'] }, { no: '2', title: '外部第二条', linkedItemIds: [] }, { no: '3', title: '新增条款', linkedItemIds: [] },
    ]);
    assert.equal(mergeGuardedCollection([], [{ no: '1', title: '本地新增' }], [{ no: '1', title: '外部新增' }], 'no'), null, '同编号新条款内容不同不能覆盖');
    assert.equal(mergeGuardedCollection([], [{ id: 'C1', title: '本地章节' }], [{ id: 'C1', title: '外部章节' }], 'id'), null, '同编号新章节内容不同不能覆盖');
    assert.deepEqual(mergeGuardedCollection([], [{ id: 'C1', title: '同一章节' }], [{ id: 'C1', title: '同一章节' }], 'id'), [{ id: 'C1', title: '同一章节' }]);
    assert.equal(mergeGuardedCollection([{ no: '1' }], [{ no: '2' }], [{ no: '3' }], 'no'), null, '同时重编号不能猜测');
    assert.equal(mergeGuardedCollection([{ no: '1' }], [{ no: '1' }, { no: '1' }], [{ no: '1' }], 'no'), null, '重复编号不能猜测');
  } finally { await server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
