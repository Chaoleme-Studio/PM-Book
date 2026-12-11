'use strict';

const { and, asc, eq, inArray, or, sql } = require('drizzle-orm');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');
const { projectsTable: projects } = require('./projects.cjs');
const { worklogsTable: worklogs } = require('./worklogs.cjs');
const { workItemsTable: items } = require('./work-items.cjs');
const { meetingsTable: meetings } = require('./meetings.cjs');
const { contractTable: contracts } = require('./relational-contracts.cjs');
const { filesTable: files } = require('./files.cjs');
const { milestonesTable: milestones } = require('./milestones.cjs');
const { getAncillaryTable } = require('./relational-ancillary.cjs');

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

function present(row, preservedNulls = []) {
  return Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== null || preservedNulls.includes(key)));
}

/** Fetch only search matches and their display fields in the caller's read transaction. */
function readSearchMatches(db, keyword, projectId, hits) {
  const orm = drizzleNodeSqlite(db);
  const notes = getAncillaryTable('notes');
  const risks = getAncillaryTable('risks');
  const signals = getAncillaryTable('signals');
  const q = String(keyword || '').toLowerCase();
  // SQLite's built-in lower() is ASCII-only. This deterministic function keeps
  // the former JavaScript Unicode case-folding behavior while filtering rows in SQLite.
  db.function('pmbook_search_contains', { deterministic: true }, (value, term) =>
    String(value ?? '').toLowerCase().includes(String(term)) ? 1 : 0);
  const contains = (column) => sql`pmbook_search_contains(${column}, ${q}) = 1`;
  const projectRows = tableExists(db, 'projects') ? orm.select({
    id: projects.id, code: projects.code, name: projects.name, client: projects.client,
    phase: projects.phase, myRole: projects.myRole, rootPath: projects.rootPath, health: projects.health,
  }).from(projects).where(and(projectId ? eq(projects.id, projectId) : undefined,
    or(...[projects.id, projects.code, projects.name, projects.client, projects.phase, projects.myRole, projects.rootPath].map(contains))))
    .orderBy(asc(projects.sortOrder), sql`rowid`).all().map((row) => present(row)) : [];
  const logRows = tableExists(db, 'worklogs') ? orm.select({
    id: worklogs.id, date: worklogs.date, projectId: worklogs.projectId,
    personId: worklogs.personId, hours: worklogs.hours, note: worklogs.note,
  }).from(worklogs).where(and(projectId ? eq(worklogs.projectId, projectId) : undefined,
    or(...[worklogs.id, worklogs.note, worklogs.date].map(contains))))
    .orderBy(asc(worklogs.sortOrder), sql`rowid`).all().map((row) => present(row, ['hours'])) : [];

  const definitions = {
    work_item: { name: 'work_items', table: items, fields: { id: items.id, projectId: items.projectId, title: items.title,
      status: items.status, frequency: items.recurrenceFrequency, startDate: items.recurrenceStartDate,
      until: items.recurrenceUntil, showOnCalendar: items.recurrenceShowOnCalendar } },
    note: { name: 'notes', table: notes, fields: { id: notes.id, projectId: notes.projectId, title: notes.title,
      updatedAt: notes.updatedAt } },
    meeting: { name: 'meetings', table: meetings, fields: { id: meetings.id, projectId: meetings.projectId, title: meetings.title, date: meetings.date } },
    milestone: { name: 'milestones', table: milestones, fields: { id: milestones.id, projectId: milestones.projectId,
      targetDate: milestones.targetDate, status: milestones.status, title: milestones.title } },
    risk: { name: 'risks', table: risks, fields: { id: risks.id, projectId: risks.projectId, kind: risks.kind,
      level: risks.level, status: risks.status, title: risks.title } },
    contract: { name: 'contracts', table: contracts, fields: { id: contracts.id, projectId: contracts.project_id,
      code: contracts.code, name: contracts.name } },
    file: { name: 'files', table: files, fields: { id: files.id, projectId: files.projectId, folder: files.folder,
      name: files.name, status: files.status } },
    signal: { name: 'signals', table: signals, fields: { id: signals.id, projectId: signals.projectId,
      sourceHint: signals.sourceHint, raw: signals.raw } },
  };
  const out = { projects: projectRows, worklogs: logRows };
  const groups = { work_item: 'workItems', note: 'notes', meeting: 'meetings', milestone: 'milestones',
    risk: 'risks', contract: 'contracts', file: 'files', signal: 'signals' };
  for (const [kind, definition] of Object.entries(definitions)) {
    const ids = [...new Set(hits.filter((hit) => hit.entityType === kind).map((hit) => hit.entityId))];
    const rows = [];
    if (ids.length && tableExists(db, definition.name)) {
      for (let i = 0; i < ids.length; i += 400) {
        rows.push(...orm.select(definition.fields).from(definition.table)
          .where(inArray(definition.table.id, ids.slice(i, i + 400))).all());
      }
    }
    out[groups[kind]] = rows.map((raw) => {
      if (kind !== 'work_item') return present(raw);
      const { frequency, startDate, until, showOnCalendar, ...basic } = raw;
      const item = present(basic);
      if (frequency !== null) {
        item.recurrence = present({ frequency, startDate, until,
          showOnCalendar: showOnCalendar === null ? null : Boolean(showOnCalendar) });
      }
      return item;
    });
  }
  const noteBodiesNeeded = [...new Set(hits.filter((hit) => hit.entityType === 'note' && !hit.snippet).map((hit) => hit.entityId))];
  if (noteBodiesNeeded.length && tableExists(db, 'notes')) {
    const bodies = [];
    for (let i = 0; i < noteBodiesNeeded.length; i += 400) {
      bodies.push(...orm.select({ id: notes.id, contentHtml: notes.contentHtml }).from(notes)
        .where(inArray(notes.id, noteBodiesNeeded.slice(i, i + 400))).all());
    }
    const bodyById = new Map(bodies.map((row) => [row.id, row.contentHtml]));
    for (const note of out.notes) if (bodyById.has(note.id)) note.contentHtml = bodyById.get(note.id);
  }
  return out;
}

module.exports = { readSearchMatches };
