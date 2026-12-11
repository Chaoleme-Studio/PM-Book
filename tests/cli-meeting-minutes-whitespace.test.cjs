'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('CLI meeting create and update preserve line breaks, whitespace and empty content', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-minutes-'));
  const file = path.join(dir, 'workspace.db'); const db = openDatabase(file);
  const input = { workspaceUid: 'minutes-ws', projects: [], people: [], workItems: [], worklogs: [], signals: [], files: [], contracts: [], meetings: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [] };
  try {
    writeWorkspaceToDb(db, input);
    const call = (...args) => {
      const result = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', file, '--json'], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
        env: { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), TMPDIR: dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' },
      });
      assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout);
    };
    const text = '  第一行说明  \n\n<保留>&\n末尾空格  \n';
    const created = call('meetings', 'create', '--title', '保真测试', '--date', '2026-12-01', '--note', text);
    const id = created.meeting.id;
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === id).notesHtml, text.split('\n'));
    const updated = '  修改纪要  \n\n第二行  \n';
    call('meetings', 'update', '--id', id, '--note', updated);
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === id).notesHtml, updated.split('\n'));
    call('meetings', 'update', '--id', id, '--note', '');
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === id).notesHtml, []);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
