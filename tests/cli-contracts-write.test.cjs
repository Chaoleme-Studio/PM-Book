const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cli = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');

test('CLI supports contracts create, update, modules-import, and linking items', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-contracts-'));
  const dbPath = path.join(dir, 'test.db');
  const modulesFile = path.join(dir, 'modules.json');
  const installmentsFile = path.join(dir, 'installments.json');

  try {
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, PMBOOK_HOME: path.join(dir, '.pmbook') };
    const run = (...args) => {
      const res = spawnSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], { encoding: 'utf8', env });
      assert.equal(res.status, 0, res.stderr || res.stdout);
      return JSON.parse(res.stdout);
    };

    const proj = run('projects', 'create', '--name', '测试项目', '--client', '测试甲方');
    const created = run(
      'contracts', 'create',
      '--project', proj.project.id,
      '--name', '技术开发合同',
      '--code', 'HT-2026-TEST',
      '--vendor', '测试甲方',
      '--total', '1200000',
      '--paid', '360000',
      '--sign-date', '2026-01-15',
    );
    assert.equal(created.ok, true);
    assert.equal(created.contract.id, 'CT-001');
    assert.equal(created.contract.totalAmount, 1200000);

    fs.writeFileSync(installmentsFile, JSON.stringify([
      {
        id: 'INS-1',
        name: '第一期付款',
        teamName: '',
        amount: 360000,
        status: '已到账',
        conditions: [{ id: 'COND-1', text: '合同签署', met: true }],
        applyMaterials: [],
        extraMaterials: [],
        attachments: [],
        payments: [],
      },
    ]));
    const updated = run(
      'contracts', 'update',
      '--id', 'CT-001',
      '--paid', '600000',
      '--installments-file', installmentsFile,
    );
    assert.equal(updated.contract.paidAmount, 600000);
    assert.equal(updated.contract.installments.length, 1);

    fs.writeFileSync(modulesFile, JSON.stringify([
      { ref: 'L1', code: '01', name: '体征感知门户', scope: 'in', description: '一级' },
      { ref: 'L2', parentRef: 'L1', code: '01.01', name: '优化首页', scope: 'in', description: '二级' },
      { ref: 'L3', parentRef: 'L2', code: '01.01.01', name: '首页导航', scope: 'in', description: '三级功能' },
    ]));
    const imported = run('contracts', 'modules-import', '--contract', 'CT-001', '--file', modulesFile);
    assert.equal(imported.ok, true);
    assert.equal(imported.importedCount, 3);
    assert.equal(imported.modules[2].parentId, imported.modules[1].id);

    const tree = run('contracts', 'modules', '--contract', 'CT-001');
    assert.equal(tree.modules.length, 3);
    assert.equal(tree.modules[2].depth, 2);

    const item = run('items', 'create', '--project', proj.project.id, '--title', '导航优化', '--module', imported.modules[2].id);
    assert.equal(item.item.contractId, 'CT-001');
    assert.equal(item.item.contractModuleId, imported.modules[2].id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
