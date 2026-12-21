'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const cliScript = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');

test('recurring meeting holiday policy handles Friday prev_workday, makeup workdays, overrides, and boundary windows', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-holiday-core-'));
  let server;
  try {
    const { createServer } = await import('vite');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'custom',
      logLevel: 'silent',
    });

    const sched = await server.ssrLoadModule('/packages/core/src/meetingSchedule.ts');
    assert.equal(sched.suggestedMeetingHolidayPolicy('2026-12-18', 'weekly'), 'prev_workday');
    assert.equal(sched.suggestedMeetingHolidayPolicy('2026-12-14', 'weekly'), 'next_workday');
    assert.equal(sched.suggestedMeetingHolidayPolicy('2026-12-18', 'daily'), 'next_workday');

    const holidays = {
      '2027-01-01': { date: '2027-01-01', type: 'holiday', name: '元旦' },
      '2026-02-14': { date: '2026-02-14', type: 'workday', name: '春节调休' },
      '2026-02-16': { date: '2026-02-16', type: 'holiday', name: '春节' },
      '2026-02-17': { date: '2026-02-17', type: 'holiday', name: '春节' },
      '2026-02-18': { date: '2026-02-18', type: 'holiday', name: '春节' },
    };

    const fridaySeries = {
      id: 'MTG-FRI',
      projectId: 'P-001',
      relatedProjectIds: [],
      title: '周五周报会',
      date: '2026-12-18 16:00',
      attendees: [],
      mediaFiles: [],
      notesHtml: [],
      candidates: [],
      recurrence: { frequency: 'weekly', holidayPolicy: 'prev_workday', exceptions: {} },
    };

    // 2027-01-01 Friday New Year moves earlier to 2026-12-31 Thursday; must appear inside 2026-12 window!
    const decCal = sched.meetingCalendarOccurrences(fridaySeries, '2026-12-01', '2026-12-31', holidays);
    const janFirstEntry = decCal.find((entry) => entry.key === '2027-01-01');
    assert.ok(janFirstEntry, 'shifted New Year occurrence should appear in December window');
    assert.equal(janFirstEntry.date, '2026-12-31');
    assert.equal(janFirstEntry.key, '2027-01-01');
    assert.equal(sched.meetingWorklogDate(fridaySeries, '2027-01-01', [], holidays), '2026-12-31');

    // Monday holiday 2026-02-16: next_workday jumps over 02-16..02-18 holidays to 02-19 Thursday;
    // prev_workday lands on makeup workday Saturday 2026-02-14 (ignoring Sunday 02-15).
    const mondayNext = {
      ...fridaySeries,
      id: 'MTG-MON-NEXT',
      date: '2026-02-09 10:00',
      recurrence: { frequency: 'weekly', holidayPolicy: 'next_workday', exceptions: {} },
    };
    const mondayPrev = {
      ...fridaySeries,
      id: 'MTG-MON-PREV',
      date: '2026-02-09 10:00',
      recurrence: { frequency: 'weekly', holidayPolicy: 'prev_workday', exceptions: {} },
    };
    const nextOccs = sched.meetingOccurrences(mondayNext, '2026-02-01', '2026-02-28', holidays);
    assert.equal(nextOccs.find((o) => o.key === '2026-02-16').date, '2026-02-19');
    const prevOccs = sched.meetingOccurrences(mondayPrev, '2026-02-01', '2026-02-28', holidays);
    assert.equal(prevOccs.find((o) => o.key === '2026-02-16').date, '2026-02-14');

    // skip policy omits holiday occurrence
    const skipSeries = {
      ...fridaySeries,
      id: 'MTG-SKIP',
      recurrence: { frequency: 'weekly', holidayPolicy: 'skip', exceptions: {} },
    };
    const skipOccs = sched.meetingOccurrences(skipSeries, '2026-12-18', '2027-01-08', holidays);
    assert.equal(skipOccs.some((o) => o.key === '2027-01-01'), false);
    assert.equal(skipOccs.some((o) => o.key === '2027-01-08'), true);

    // Manual exception & materialized instance override holidayPolicy while preserving key/occurrenceDate
    const overridden = {
      ...fridaySeries,
      recurrence: {
        frequency: 'weekly',
        holidayPolicy: 'prev_workday',
        exceptions: {
          '2027-01-01': '2027-01-04',
        },
      },
    };
    const overriddenOccs = sched.meetingOccurrences(overridden, '2026-12-25', '2027-01-08', holidays);
    const manual = overriddenOccs.find((o) => o.key === '2027-01-01');
    assert.equal(manual.date, '2027-01-04');
    const materialized = {
      ...fridaySeries,
      id: 'MTG-FRI@2027-01-01',
      seriesId: 'MTG-FRI',
      occurrenceDate: '2027-01-01',
      date: '2027-01-05 14:00',
      recurrence: undefined,
    };
    assert.equal(sched.meetingWorklogDate(fridaySeries, '2027-01-01', [fridaySeries, materialized], holidays), '2027-01-05');
  } finally {
    await server?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('SQLite v5->v6 upgrades cleanly and CLI manages holidayPolicy and --restore-series', { timeout: 60000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-holiday-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const env = { ...process.env, PMBOOK_DB: dbPath, NODE_NO_WARNINGS: '1' };
  try {
    const { openDatabase, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
    const { createSeedWorkspace } = (() => {
      // Seed minimal valid relational DB, then strip recurrence_holiday_policy & v6 marker to simulate v5 DB
      return { createSeedWorkspace: null };
    })();
    void createSeedWorkspace;

    const db = openDatabase(dbPath);
    writeWorkspaceToDb(db, {
      version: 1,
      workspaceUid: 'ws-v5-upgrade',
      revision: 1,
      currentDate: '2026-12-15',
      idSequences: {},
      projects: [{ id: 'P-001', code: 'PRJ-01', name: '测试项目', client: '测试方', myRole: 'PM', phase: '进行中', progress: 50, health: '正常', pinned: true, color: '#0F766E', budgetDays: 100, usedDays: 10, nextMilestone: '', members: [] }],
      people: [{ id: 'U-ME', name: '我', short: '我', title: 'PM', dept: '研发', capacityHours: 40, tags: [] }],
      workItems: [],
      signals: [],
      notes: [],
      meetings: [{
        id: 'MTG-001',
        projectId: 'P-001',
        relatedProjectIds: [],
        title: '周一例会',
        date: '2026-12-14 09:30',
        attendees: ['U-ME'],
        mediaFiles: [],
        notesHtml: [],
        candidates: [],
        recurrence: { frequency: 'weekly', exceptions: {} },
        cancelledSeries: true,
      }],
      files: [],
      contracts: [],
      worklogs: [],
      reportSnapshots: [],
      milestones: [],
      risks: [],
      notifications: [],
      workspaceConfig: {
        hoursPerDay: 8,
        holidays: {
          '2026-12-21': { date: '2026-12-21', type: 'holiday', name: '临时假日' },
        },
        aiProviders: [],
        customTabs: [],
      },
      customViews: [],
      aiAuditLogs: [],
    });
    db.close();

    // Simulate v5 DB without v6/v7 columns or schema markers
    const raw = new DatabaseSync(dbPath);
    raw.exec('ALTER TABLE meetings DROP COLUMN recurrence_holiday_policy');
    raw.exec('ALTER TABLE notes DROP COLUMN note_scope');
    raw.exec("DELETE FROM schema_migrations WHERE name IN ('workspace_schema_v6', 'workspace_schema_v7')");
    raw.close();

    const up = JSON.parse(execFileSync(process.execPath, [cliScript, 'db', 'upgrade', '--json'], { env, encoding: 'utf8' }));
    assert.equal(up.ok, true);
    const upgradedDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(upgradedDb.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE name='workspace_schema_v6'").get().n, 1);
      assert.equal(upgradedDb.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE name='workspace_schema_v7'").get().n, 1);
      const cols = upgradedDb.prepare("PRAGMA table_info('meetings')").all();
      assert.ok(cols.some((col) => col.name === 'recurrence_holiday_policy'));
      const noteCols = upgradedDb.prepare("PRAGMA table_info('notes')").all();
      assert.ok(noteCols.some((col) => col.name === 'note_scope'));
    } finally {
      upgradedDb.close();
    }

    const listStopped = JSON.parse(execFileSync(process.execPath, [cliScript, 'meetings', 'list', '--json'], { env, encoding: 'utf8' }));
    assert.equal(listStopped[0].cancelledSeries, true);

    const restoredRes = JSON.parse(execFileSync(
      process.execPath,
      [cliScript, 'meetings', 'update', '--id', 'MTG-001', '--restore-series', '--holiday-policy', 'prev_workday', '--json'],
      { env, encoding: 'utf8' }
    ));
    const restored = restoredRes.meeting ?? restoredRes;
    assert.equal(Boolean(restored.cancelledSeries), false);
    assert.equal(restored.recurrence.holidayPolicy, 'prev_workday');

    const createdRes = JSON.parse(execFileSync(
      process.execPath,
      [cliScript, 'meetings', 'create', '--title', '周五同步会', '--project', 'P-001', '--date', '2026-12-18', '--time', '16:00', '--frequency', 'weekly', '--holiday-policy', 'prev_workday', '--json'],
      { env, encoding: 'utf8' }
    ));
    const created = createdRes.meeting ?? createdRes;
    assert.equal(created.recurrence.holidayPolicy, 'prev_workday');
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    } catch {
      // Transient Windows file lock on temp DB after child process exit
    }
  }
});
