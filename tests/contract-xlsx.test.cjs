const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Independently inspect the ZIP directory, decompressed lengths and CRCs.
function readVerifiedZip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'valid XLSX must contain a ZIP central directory');
  const count = buffer.readUInt16LE(eocd + 10);
  let pos = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(pos), 0x02014b50);
    const method = buffer.readUInt16LE(pos + 10);
    const expectedCrc = buffer.readUInt32LE(pos + 16);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50);
    const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const compressed = buffer.subarray(start, start + compressedSize);
    const bytes = method === 0 ? compressed : method === 8 ? zlib.inflateRawSync(compressed) : null;
    assert.ok(bytes, `unsupported ZIP compression: ${method}`);
    assert.equal(bytes.length, uncompressedSize);
    assert.equal(crc32(bytes), expectedCrc, `ZIP CRC mismatch: ${name}`);
    files.set(name, bytes.toString('utf8'));
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function treeSignature(modules, parentId = null) {
  return modules.filter((module) => (module.parentId ?? null) === parentId).map((module) => ({
    name: module.name,
    code: module.code,
    scope: module.scope,
    description: module.description ?? '',
    children: treeSignature(modules, module.id),
  })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

test('contract XLSX preserves literal text, codes and arbitrary-depth hierarchy and blocks invalid identities', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-xlsx-export-'));
  const { createServer } = await import('vite');
  const { createPinia, setActivePinia } = await import('pinia');
  const previous = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: (key) => storage.delete(key) };
  globalThis.document = { documentElement: { setAttribute() {} } };
  globalThis.window = { desktop: {}, localStorage: globalThis.localStorage };
  const server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  let store;
  try {
    const { exportContractModulesXlsx, contractModuleWorkbookRows } = await server.ssrLoadModule('/src/utils/contractModulesXlsx.ts');
    const { parseXlsxBufferToRows } = await server.ssrLoadModule('/src/utils/xlsxParser.ts');
    const { parseContractModuleRows } = await server.ssrLoadModule('/packages/core/src/hierarchyRollup.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    store = usePmBookStore();
    const source = store.createContract({ projectId: '', name: '导出源合同', totalAmount: 1 });
    const mk = (id, parentId, code, name, description = '', scope = 'in') => ({ id, parentId, code, name, contractId: source.id, scope, description });
    const modules = [
      mk('MOD-A', null, '', '根 & <一级>', '中文 & <尖括号> "引号"\r\n第二行 🐱'),
      mk('MOD-B', 'MOD-A', '', '同名', '第一分支'),
      mk('MOD-C', 'MOD-A', '', '同名', '第二分支', 'out'),
      mk('MOD-D', 'MOD-B', '01.03', '=1+1', '保留公式样式文本 & 引号'),
      mk('MOD-E', 'MOD-D', '', '五级'),
      mk('MOD-F', 'MOD-E', '', '六级'),
      mk('MOD-G', 'MOD-F', '', '七级'),
      mk('MOD-H', 'MOD-G', '', '八级'),
      mk('MOD-I', 'MOD-H', '', '九级'),
      mk('MOD-J', 'MOD-I', 'SKU-001', '十级'),
      mk('MOD-K', null, '01.77', '带点号但无父级'),
      mk('MOD-L', 'MOD-A', 'DUP', '重复编码甲'),
      mk('MOD-M', 'MOD-A', 'DUP', '重复编码乙'),
    ];
    source.modules = modules;
    assert.throws(() => contractModuleWorkbookRows([{ ...modules[0], name: '不支持\u0001的控制字符' }]), /无法无损导出/);
    assert.throws(() => contractModuleWorkbookRows([{ ...modules[0], description: 'x'.repeat(32768) }]), /长度上限/);
    const expectedRows = contractModuleWorkbookRows(modules);
    const blob = await exportContractModulesXlsx(modules);
    assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    const files = readVerifiedZip(bytes);
    assert.ok(files.has('[Content_Types].xml'));
    assert.ok(files.has('xl/workbook.xml'));
    assert.ok(files.has('xl/worksheets/sheet1.xml'));
    assert.doesNotMatch(files.get('xl/worksheets/sheet1.xml'), /<f(?:\s|>)/, 'all values, including =1+1, must be literal strings');
    const styles = files.get('xl/styles.xml');
    assert.match(styles, /<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"\/><\/cellStyleXfs>/);
    assert.match(styles, /<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"\/><\/cellStyles>/);
    assert.ok(styles.indexOf('<cellStyleXfs') < styles.indexOf('<cellXfs'));
    assert.ok(styles.indexOf('</cellXfs>') < styles.indexOf('<cellStyles'));
    const { default: writeExcelFile } = await import('write-excel-file/universal-single-thread');
    const cells = expectedRows.map((row, index) => row.map((value) => ({ type: String, value, ...(index === 0 ? { fontWeight: 'bold' } : {}) })));
    const baselineBuffer = await writeExcelFile(cells, { sheet: '合同功能模块', stickyRowsCount: 1, columns: [18, 28, 18, 12, 46, 18, 20, 12].map((width) => ({ width })) }).toArrayBuffer();
    const baseline = readVerifiedZip(Buffer.from(baselineBuffer));
    const cellFormats = (xml) => xml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)[0];
    assert.equal(cellFormats(styles), cellFormats(baseline.get('xl/styles.xml')), 'existing cell format records must be unchanged');
    assert.equal(files.get('xl/worksheets/sheet1.xml'), baseline.get('xl/worksheets/sheet1.xml'), 'cell styles and worksheet contents must be unchanged');
    assert.equal(files.get('xl/sharedStrings.xml'), baseline.get('xl/sharedStrings.xml').replace(/\r/g, '&#13;'), 'only CR characters should change in shared strings');
    const noCrBlob = await exportContractModulesXlsx(modules.map((module) => ({ ...module, description: module.description.replace(/\r/g, '') })));
    const noCrStyles = readVerifiedZip(Buffer.from(await noCrBlob.arrayBuffer())).get('xl/styles.xml');
    assert.match(noCrStyles, /<cellStyle name="Normal" xfId="0" builtinId="0"\/>/);
    const rows = await parseXlsxBufferToRows(bytes);
    assert.deepEqual(rows, expectedRows, 'export must be readable by the real import parser');
    assert.ok(rows.some((row) => row[1] === '=1+1'));
    assert.ok(rows.some((row) => row[4] === '中文 & <尖括号> "引号"\r\n第二行 🐱'));
    // Reordering rows must not change parent references.
    const drafts = parseContractModuleRows([rows[0], ...rows.slice(1).reverse()]);
    const destination = store.createContract({ projectId: '', name: '空目标合同', totalAmount: 1 });
    const imported = store.importContractModuleDrafts(destination.id, drafts, 'replace');
    assert.equal(imported.imported, modules.length);
    assert.deepEqual(treeSignature(destination.modules), treeSignature(modules));
    assert.equal(destination.modules.find((module) => module.name === '带点号但无父级').parentId, null);
    const mergedDestination = store.createContract({ projectId: '', name: '空合同合并导入', totalAmount: 1 });
    assert.equal(store.importContractModuleDrafts(mergedDestination.id, drafts, 'merge').imported, modules.length);
    assert.deepEqual(treeSignature(mergedDestination.modules), treeSignature(modules));

    // Same-name, empty-code existing siblings cannot be matched safely; no MOD ID or links may change.
    const linked = store.createWorkItem({ title: '关联模块', projectId: '', contractId: destination.id, contractModuleId: destination.modules.find((module) => module.description === '第一分支').id, openInInspector: false });
    const originalModules = JSON.stringify(destination.modules);
    const originalLinked = linked.contractModuleId;
    assert.equal(store.importContractModuleDrafts(destination.id, drafts, 'replace').imported, 0);
    assert.equal(JSON.stringify(destination.modules), originalModules);
    assert.equal(linked.contractModuleId, originalLinked);

    const safety = store.createContract({ projectId: '', name: '安全校验', totalAmount: 1 });
    const root = store.addContractModule(safety.id, { code: '', name: '根模块' });
    const child = store.addContractModule(safety.id, { parentId: root.id, code: '', name: '子模块' });
    const oldLink = store.createWorkItem({ title: '不能误解绑', projectId: '', contractId: safety.id, contractModuleId: child.id, openInInspector: false });
    const safetyRows = contractModuleWorkbookRows(safety.modules);
    const safetyDrafts = parseContractModuleRows(safetyRows);
    const before = JSON.stringify(safety.modules);
    const missingParentColumn = safetyRows.map((row) => row.filter((_cell, index) => index !== 6));
    const duplicateKeyColumn = safetyRows.map((row) => [...row, row[5]]);
    const missingBothKeyColumns = safetyRows.map((row) => row.filter((_cell, index) => index !== 5 && index !== 6));
    const malformed = [
      parseContractModuleRows(missingParentColumn),
      parseContractModuleRows(duplicateKeyColumn),
      parseContractModuleRows(missingBothKeyColumns),
      safetyDrafts.map((draft, index) => index === 1 ? { ...draft, transferKey: safetyDrafts[0].transferKey } : { ...draft }),
      safetyDrafts.map((draft, index) => index === 1 ? { ...draft, transferKey: '' } : { ...draft }),
      safetyDrafts.map((draft, index) => index === 1 ? { ...draft, parentTransferKey: 'MISSING' } : { ...draft }),
      safetyDrafts.map((draft, index) => index === 0 ? { ...draft, parentTransferKey: safetyDrafts[1].transferKey } : { ...draft }),
    ];
    for (const invalid of malformed) {
      assert.equal(store.importContractModuleDrafts(safety.id, invalid, 'replace').imported, 0);
      assert.equal(JSON.stringify(safety.modules), before);
      assert.equal(oldLink.contractModuleId, child.id);
    }
    const wrongCode = safetyDrafts.map((draft, index) => index === 1 ? { ...draft, code: '外部不同编码' } : { ...draft });
    assert.equal(store.importContractModuleDrafts(safety.id, wrongCode, 'merge').imported, 0);
    assert.equal(JSON.stringify(safety.modules), before);
    assert.equal(oldLink.contractModuleId, child.id);
    // Workbook row identifiers resembling MOD IDs cannot choose which existing module to overwrite.
    const forged = safetyDrafts.map((draft, index) => ({ ...draft, transferKey: index === 0 ? child.id : root.id, parentTransferKey: index === 0 ? '' : child.id }));
    assert.equal(store.importContractModuleDrafts(safety.id, forged, 'replace').imported, 2);
    assert.equal(safety.modules.find((module) => module.name === '根模块').id, root.id);
    assert.equal(safety.modules.find((module) => module.name === '子模块').id, child.id);
    assert.equal(oldLink.contractModuleId, child.id);
    await store.flushPendingPersistence();
  } finally {
    if (store) await store.flushPendingPersistence();
    await server.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.localStorage = previous.localStorage;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
