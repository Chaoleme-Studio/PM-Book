'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { meetingsCreateDDL, meetingsTableState, readMeetings, upsertMeeting, deleteMeeting } = require('../packages/sqlite/src/meetings.cjs');

const base = {
  id: 'MTG-1', projectId: 'P-1', relatedProjectIds: ['P-2', 'P-missing', 'P-2'], title: '商品标准化会议',
  summary: '提前记录的议程', date: '2026-12-04 14:00', createdAt: '2026-12-01', location: '会议室',
  recurrence: {
    frequency: 'weekly', until: '2027-01-31', exceptions: {
      '2026-12-04': null, '2026-12-11': '2026-12-18', '2026-12-18': '2026-12-18',
    },
  },
  attendees: ['U-ME', 'U-temp', 'U-missing', 'U-temp'],
  mediaFiles: [{ id: 'MED-1', name: '录音.wav', kind: 'audio', path: '/abs/会议/录音.wav', size: '6 MB' }],
  transcriptSnippet: '转写 @临时人员', notesHtml: ['<p>第一段</p>', '<p>第二段</p>'],
  chapters: [{ id: 'C-1', title: '议程', timestamp: '00:00', summary: '说明' }, { id: 'C-2', title: '决议', summary: '后续' }],
  candidates: [
    { ownerId: 'U-temp', text: '历史无 ID 行动项', targetItemId: 'WI-missing', deletedTargetItemTitle: '历史已删任务', mode: 'new', confirmed: false, parentId: null },
    { id: 'CAN-2', projectId: 'P-2', ownerId: 'U-ME', text: '确认需求', targetItemId: 'WI-1', mode: 'append', itemType: '需求', dueDate: '2027-01-01', contractModuleId: 'MOD-1', confirmed: true },
  ],
  createdBy: '外部工具', updatedBy: '外部工具', source: 'cli',
  __itemsQuickCreateToken: 'items-session-token', __quickCaptureToken: 'capture-session-token',
};

test('relational roundtrip preserves meeting fields, ordered relations, cancellation, rescheduling and history', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(WORKSPACE_SCHEMA);
    assert.equal(meetingsTableState(db), 'relational');
    const occurrence = {
      id: 'MTG-1@2026-12-11', projectId: 'P-1', relatedProjectIds: [], title: '已改期', date: '2026-12-18 14:00',
      location: '线上', attendees: ['U-ME'], mediaFiles: [], transcriptSnippet: '', notesHtml: ['会议纪要'], candidates: [],
      seriesId: 'MTG-1', occurrenceDate: '2026-12-11', cancelledOccurrence: true,
    };
    db.exec('BEGIN IMMEDIATE');
    upsertMeeting(db, base, 0);
    upsertMeeting(db, occurrence, 1);
    db.prepare('INSERT INTO worklogs(id,date,person_id,project_id,item_id,meeting_id,meeting_occurrence_date,hours,sort_order) VALUES(?,?,?,?,?,?,?,?,?)')
      .run('WL-1', '2026-12-18', 'U-ME', 'P-1', '', 'MTG-1', '2026-12-11', 2, 0);
    db.exec('COMMIT');

    const [meeting, instance] = readMeetings(db);
    for (const key of ['id', 'projectId', 'relatedProjectIds', 'title', 'summary', 'date', 'createdAt', 'location', 'recurrence', 'attendees', 'mediaFiles', 'transcriptSnippet', 'notesHtml', 'chapters', 'createdBy', 'updatedBy', 'source', '__itemsQuickCreateToken', '__quickCaptureToken']) {
      assert.deepEqual(meeting[key], base[key], key);
    }
    assert.equal(readMeetings(db).find((record) => record.__itemsQuickCreateToken === 'items-session-token')?.id, 'MTG-1');
    assert.equal(readMeetings(db).find((record) => record.__quickCaptureToken === 'capture-session-token')?.id, 'MTG-1');
    assert.equal(meeting.candidates[0].id, undefined);
    assert.equal(meeting.candidates[0].targetItemId, 'WI-missing');
    assert.equal(meeting.candidates[0].deletedTargetItemTitle, '历史已删任务');
    assert.equal(meeting.candidates[1].id, 'CAN-2');
    assert.equal(instance.seriesId, 'MTG-1');
    assert.equal(instance.occurrenceDate, '2026-12-11');
    assert.equal(instance.cancelledOccurrence, true);
    assert.equal(Object.hasOwn(meeting.recurrence.exceptions, '2026-12-04'), true);
    assert.equal(meeting.recurrence.exceptions['2026-12-04'], null);
    assert.equal(Object.hasOwn(meeting.recurrence.exceptions, '2026-12-25'), false);
    assert.equal(meeting.recurrence.exceptions['2026-12-11'], '2026-12-18');
    assert.equal(meeting.recurrence.exceptions['2026-12-18'], '2026-12-18');
    const cols = db.prepare("PRAGMA table_info('meetings')").all().map((row) => row.name);
    assert.ok(cols.includes('title') && cols.includes('recurrence_frequency') && cols.includes('quick_create_token') && cols.includes('quick_capture_token'));
    assert.ok(!cols.includes('payload') && !cols.includes('present_json') && !cols.includes('extra_json'));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    db.exec('BEGIN IMMEDIATE');
    deleteMeeting(db, 'MTG-1');
    db.exec('COMMIT');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worklogs WHERE id='WL-1'").get().n, 1);
    assert.equal(readMeetings(db)[0].id, 'MTG-1@2026-12-11');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meeting_recurrence_exceptions WHERE meeting_id='MTG-1'").get().n, 0);
  } finally {
    db.close();
  }
});

test('writes are transactional, changed relationships are scoped and large collections are not truncated', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(meetingsCreateDDL);
    const many = { ...base, attendees: Array.from({ length: 1500 }, (_, i) => `U-${i}`) };
    assert.throws(() => upsertMeeting(db, many, 0), /事务/);
    db.exec('BEGIN IMMEDIATE');
    upsertMeeting(db, many, 0);
    db.exec('COMMIT');
    assert.deepEqual(readMeetings(db)[0].attendees, many.attendees);
    db.exec("CREATE TABLE audits(tbl TEXT); CREATE TRIGGER count_attendees AFTER DELETE ON meeting_attendees BEGIN INSERT INTO audits VALUES('attendees'); END; CREATE TRIGGER count_chapters AFTER DELETE ON meeting_chapters BEGIN INSERT INTO audits VALUES('chapters'); END");
    db.exec('BEGIN IMMEDIATE');
    upsertMeeting(db, many, 0);
    upsertMeeting(db, { ...many, title: '重命名' }, 0);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT * FROM audits').all(), []);
    db.exec('BEGIN IMMEDIATE');
    upsertMeeting(db, { ...many, chapters: [...many.chapters, { id: 'C-3', title: '尾声', summary: '' }] }, 0);
    db.exec('COMMIT');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audits WHERE tbl='attendees'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audits WHERE tbl='chapters'").get().n, many.chapters.length);
    db.exec("CREATE TRIGGER reject_note BEFORE INSERT ON meeting_notes BEGIN SELECT RAISE(ABORT,'reject note'); END");
    db.exec('BEGIN IMMEDIATE');
    assert.throws(() => upsertMeeting(db, { ...many, title: '不能提交', notesHtml: ['reject'] }, 0), /reject note/);
    db.exec('ROLLBACK');
    assert.equal(readMeetings(db)[0].title, '商品标准化会议');
    assert.deepEqual(readMeetings(db)[0].notesHtml, many.notesHtml);
  } finally {
    db.close();
  }
});

test('unknown fields, invalid exceptions and legacy payload tables are rejected cleanly', () => {
  const bad = [
    { ...base, futureField: { value: 'must preserve' } },
    { ...base, candidates: [{ ...base.candidates[0], futureField: 'x' }] },
    { ...base, recurrence: { frequency: 'weekly', exceptions: { '2026-12-04': false } } },
    { ...base, attendees: ['U-ME', 42] },
  ];
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(meetingsCreateDDL);
    for (const meeting of bad) {
      db.exec('BEGIN IMMEDIATE');
      assert.throws(() => upsertMeeting(db, meeting, 0));
      db.exec('ROLLBACK');
    }
    assert.deepEqual(readMeetings(db), []);
  } finally {
    db.close();
  }

  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('CREATE TABLE meetings(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, sort_order INTEGER NOT NULL, payload TEXT NOT NULL)');
    assert.equal(meetingsTableState(legacy), 'legacy');
    assert.throws(() => readMeetings(legacy), /payload/);
  } finally {
    legacy.close();
  }
});

test('meeting occurrence semantics distinguish cancellation, ordinary dates and two occurrences moved to the same day', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(meetingsCreateDDL);
    db.exec('BEGIN IMMEDIATE');
    upsertMeeting(db, base, 0);
    db.exec('COMMIT');
    const meeting = readMeetings(db)[0];
    const { meetingOccurrences, meetingCalendarOccurrences, meetingWorklogDate } = await import('../packages/core/src/meetingSchedule.ts');
    assert.deepEqual(meetingOccurrences(meeting, '2026-12-04', '2026-12-04'), []);
    assert.deepEqual(meetingCalendarOccurrences(meeting, '2026-12-04', '2026-12-04'), [{ key: '2026-12-04', date: '2026-12-04', cancelled: true }]);
    assert.equal(meetingWorklogDate(meeting, '2026-12-04', []), undefined);
    assert.deepEqual(meetingOccurrences(meeting, '2026-12-18', '2026-12-18'), [
      { key: '2026-12-11', date: '2026-12-18' }, { key: '2026-12-18', date: '2026-12-18' },
    ]);
    assert.equal(meetingWorklogDate(meeting, '2026-12-11', []), '2026-12-18');
    assert.equal(meetingWorklogDate(meeting, '2026-12-18', []), '2026-12-18');
    assert.deepEqual(meetingOccurrences(meeting, '2026-12-25', '2026-12-25'), [{ key: '2026-12-25', date: '2026-12-25' }]);
    assert.equal(meetingWorklogDate(meeting, '2026-12-25', []), '2026-12-25');
  } finally {
    db.close();
  }
});

test('older relational meetings receive the deleted target title column cleanly', () => {
  const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-column-'));
  const file = path.join(dir, 'workspace.db');
  let db;
  try {
    db = openDatabase(file);
    writeWorkspaceToDb(db, { workspaceUid: 'ws-column', projects: [], people: [], workItems: [], worklogs: [], contracts: [], signals: [], meetings: [{ id: 'MTG-1', title: '旧会议', candidates: [{ id: 'C-1', text: '历史候选' }] }], files: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [] });
    db.close();
    db = null;
    const old = new DatabaseSync(file);
    old.exec("ALTER TABLE meeting_candidates DROP COLUMN deleted_target_item_title; DELETE FROM schema_migrations WHERE name = 'meeting_candidate_deleted_title_v1'");
    old.close();
    db = openDatabase(file);
    assert.ok(db.prepare("PRAGMA table_info('meeting_candidates')").all().some((col) => col.name === 'deleted_target_item_title'));
    assert.equal(readWorkspaceFromDb(db).meetings[0].candidates[0].text, '历史候选');
  } finally {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
