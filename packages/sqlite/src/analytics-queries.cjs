'use strict';

const { resolveWorklogAttribution } = require('../../core/src/hierarchyRollup.ts');
const { isRecurringTaskEnded } = require('../../core/src/recurringTasks.ts');
const { isValidCalendarDate } = require('../../core/src/meetingSchedule.ts');
const { and, asc, desc, eq, gte, lt, lte, isNotNull, sql } = require('drizzle-orm');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');
const { workItemsTable: items } = require('./work-items.cjs');
const { worklogsTable: worklogs, queryWorklogAttributionGroups } = require('./worklogs.cjs');
const { projectsTable: projects } = require('./projects.cjs');
const { peopleTable: people } = require('./people.cjs');
const { loadAttributionContext } = require('./analytics-attribution.cjs');

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

function localTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function nextCalendarDate(value) {
  if (!value || !isValidCalendarDate(value)) return undefined;
  return new Date(Date.parse(`${value}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
}

function worklogConditions(options) {
  const before = nextCalendarDate(options.endDate);
  return [
    options.projectId ? eq(worklogs.projectId, options.projectId) : undefined,
    options.personId ? eq(worklogs.personId, options.personId) : undefined,
    options.startDate ? gte(worklogs.date, options.startDate) : undefined,
    before ? lt(worklogs.date, before) : options.endDate ? lte(worklogs.date, options.endDate) : undefined,
  ];
}

const actualHours = sql`coalesce(sum(case when coalesce(${worklogs.entryType}, '') not in ('planned', 'prefill') and ${worklogs.hours} > 0 then ${worklogs.hours} else 0 end), 0)`.mapWith(Number);
const plannedHours = sql`coalesce(sum(case when ${worklogs.entryType} in ('planned', 'prefill') and ${worklogs.hours} > 0 then ${worklogs.hours} else 0 end), 0)`.mapWith(Number);
const rowCount = sql`count(*)`.mapWith(Number);

function queryWorkspaceAnalyticsSnapshot(db, options = {}) {
  const hasWorklogs = tableExists(db, 'worklogs');
  const hasProjects = tableExists(db, 'projects');
  const hasPeople = tableExists(db, 'people');
  const hasWorkItems = tableExists(db, 'work_items');

  const orm = drizzleNodeSqlite(db);
  const wlConditions = worklogConditions(options);
  const itemConditions = options.projectId ? [eq(items.projectId, options.projectId)] : [];
  const today = options.asOf || localTodayStr();

  // Recurring series do not use the ordinary status machine. Reuse the domain
  // rule so an ended series is not counted as active or overdue.
  const recurringRows = hasWorkItems
    ? orm.select({
        projectId: items.projectId, status: items.status, dueDate: items.dueDate,
        frequency: items.recurrenceFrequency, startDate: items.recurrenceStartDate,
        until: items.recurrenceUntil,
      }).from(items).where(and(isNotNull(items.recurrenceFrequency),
        options.projectId ? eq(items.projectId, options.projectId) : undefined)).all()
    : [];
  const recurringAdjustment = { active: 0, done: 0, terminated: 0, waiting: 0, overdue: 0 };
  const recurringByProject = new Map();
  for (const row of recurringRows) {
    const oldActive = row.status !== '已完成' && row.status !== '已终止';
    const active = !isRecurringTaskEnded({ frequency: row.frequency, startDate: row.startDate, until: row.until }, today);
    const diff = Number(active) - Number(oldActive);
    recurringAdjustment.active += diff;
    recurringAdjustment.done -= Number(row.status === '已完成');
    recurringAdjustment.terminated -= Number(row.status === '已终止');
    recurringAdjustment.waiting -= Number(row.status === '待反馈');
    recurringAdjustment.overdue -= Number(oldActive && Boolean(row.dueDate) && row.dueDate < today);
    const project = recurringByProject.get(row.projectId) || { active: 0, done: 0 };
    project.active += diff;
    project.done -= Number(row.status === '已完成');
    recurringByProject.set(row.projectId, project);
  }

  const hoursSummary = hasWorklogs
    ? (() => {
        const row = orm.select({
          totalActualHours: actualHours.as('totalActualHours'),
          totalPlannedHours: plannedHours.as('totalPlannedHours'),
          worklogCount: rowCount,
        }).from(worklogs).where(and(...wlConditions)).get();
        return {
          totalActualHours: Number(row?.totalActualHours ?? 0),
          totalPlannedHours: Number(row?.totalPlannedHours ?? 0),
          worklogCount: Number(row?.worklogCount ?? 0),
        };
      })()
    : { totalActualHours: 0, totalPlannedHours: 0, worklogCount: 0 };

  const byProject = hasProjects
    ? (() => {
        const worklogRows = hasWorklogs ? orm.select({
          projectId: worklogs.projectId, actualHours, plannedHours, worklogCount: rowCount,
        }).from(worklogs).where(and(...wlConditions)).groupBy(worklogs.projectId).all() : [];
        const itemRows = hasWorkItems ? orm.select({
          projectId: items.projectId,
          openItemCount: sql`coalesce(sum(case when coalesce(${items.status}, '') not in ('已完成', '已终止') then 1 else 0 end), 0)`.mapWith(Number),
          doneItemCount: sql`coalesce(sum(case when ${items.status} = '已完成' then 1 else 0 end), 0)`.mapWith(Number),
        }).from(items).where(and(...itemConditions)).groupBy(items.projectId).all() : [];
        const worklogsByProject = new Map(worklogRows.map((row) => [row.projectId, row]));
        const itemsByProject = new Map(itemRows.map((row) => [row.projectId, row]));
        const rows = orm.select({
          projectId: projects.id, projectName: projects.name,
          budgetDays: projects.budgetDays, sortOrder: projects.sortOrder,
        }).from(projects).where(options.projectId ? eq(projects.id, options.projectId) : undefined)
          .orderBy(asc(projects.sortOrder), sql`rowid`).all();
        return rows.map((row) => {
          const logs = worklogsByProject.get(row.projectId);
          const workItems = itemsByProject.get(row.projectId);
          const correction = recurringByProject.get(row.projectId);
          return {
            projectId: row.projectId, projectName: row.projectName, budgetDays: row.budgetDays ?? null,
            actualHours: logs?.actualHours ?? 0, plannedHours: logs?.plannedHours ?? 0,
            worklogCount: logs?.worklogCount ?? 0,
            openItemCount: (workItems?.openItemCount ?? 0) + (correction?.active || 0),
            doneItemCount: (workItems?.doneItemCount ?? 0) + (correction?.done || 0),
          };
        }).sort((a, b) => b.actualHours - a.actualHours);
      })()
    : [];

  const byPerson = hasWorklogs
    ? (() => {
        const personId = sql`coalesce(${worklogs.personId}, '')`;
        const personName = hasPeople ? sql`coalesce(${people.name}, ${worklogs.personId}, '')` : personId;
        const base = orm.select({ personId, personName, actualHours, plannedHours, worklogCount: rowCount }).from(worklogs);
        const source = hasPeople ? base.leftJoin(people, eq(people.id, worklogs.personId)) : base;
        const rows = source.where(and(...wlConditions)).groupBy(personId)
          .orderBy(desc(actualHours), desc(rowCount), asc(personId)).all();
        return rows.map((row) => ({
          personId: row.personId, personName: row.personName,
          actualHours: Number(row.actualHours ?? 0), plannedHours: Number(row.plannedHours ?? 0),
          worklogCount: Number(row.worklogCount ?? 0),
        }));
      })()
    : [];

  const byContractScope = hasWorklogs
    ? (() => {
        const groups = queryWorklogAttributionGroups(db, {
          project: options.projectId, person: options.personId,
          from: options.startDate, before: nextCalendarDate(options.endDate),
          to: nextCalendarDate(options.endDate) ? undefined : options.endDate,
        });
        const context = loadAttributionContext(db, groups);
        const itemById = new Map(context.workItems.map((item) => [item.id, item]));
        const totals = new Map();
        for (const group of groups) {
          // fromRow omits absent values; undefined attributionMode is meaningful
          // to the shared attribution resolver and must not become null.
          const log = Object.fromEntries(Object.entries(group).filter(([, value]) => value !== null));
          const scope = resolveWorklogAttribution(log, itemById, context.contracts).contractScope;
          const row = totals.get(scope) || { scope, actualHours: 0, worklogCount: 0 };
          row.actualHours += group.actualHours;
          row.worklogCount += group.worklogCount;
          totals.set(scope, row);
        }
        return [...totals.values()].sort((a, b) => b.actualHours - a.actualHours || b.worklogCount - a.worklogCount || a.scope.localeCompare(b.scope));
      })()
    : [];

  const byWorkCategory = hasWorklogs
    ? (() => {
        const category = sql`coalesce(nullif(trim(${worklogs.workCategory}), ''), '未分类')`;
        const rows = orm.select({ category, actualHours, worklogCount: rowCount }).from(worklogs)
          .where(and(...wlConditions)).groupBy(category)
          .orderBy(desc(actualHours), desc(rowCount), asc(category)).all();
        return rows.map((row) => ({
          category: row.category, actualHours: Number(row.actualHours ?? 0),
          worklogCount: Number(row.worklogCount ?? 0),
        }));
      })()
    : [];

  const itemHealth = hasWorkItems
    ? (() => {
        const row = orm.select({
          totalItems: rowCount,
          activeItems: sql`coalesce(sum(case when coalesce(${items.status}, '') not in ('已完成', '已终止') then 1 else 0 end), 0)`.mapWith(Number),
          doneItems: sql`coalesce(sum(case when ${items.status} = '已完成' then 1 else 0 end), 0)`.mapWith(Number),
          terminatedItems: sql`coalesce(sum(case when ${items.status} = '已终止' then 1 else 0 end), 0)`.mapWith(Number),
          waitingFeedbackItems: sql`coalesce(sum(case when ${items.status} = '待反馈' then 1 else 0 end), 0)`.mapWith(Number),
          overdueCount: sql`coalesce(sum(case when coalesce(${items.status}, '') not in ('已完成', '已终止') and ${items.dueDate} is not null and ${items.dueDate} <> '' and ${items.dueDate} < ${today} then 1 else 0 end), 0)`.mapWith(Number),
        }).from(items).where(and(...itemConditions)).get();
        return {
          totalItems: Number(row?.totalItems ?? 0),
          activeItems: Number(row?.activeItems ?? 0) + recurringAdjustment.active,
          doneItems: Number(row?.doneItems ?? 0) + recurringAdjustment.done,
          terminatedItems: Number(row?.terminatedItems ?? 0) + recurringAdjustment.terminated,
          waitingFeedbackItems: Number(row?.waitingFeedbackItems ?? 0) + recurringAdjustment.waiting,
          overdueCount: Number(row?.overdueCount ?? 0) + recurringAdjustment.overdue,
        };
      })()
    : { totalItems: 0, activeItems: 0, doneItems: 0, terminatedItems: 0, waitingFeedbackItems: 0, overdueCount: 0 };

  let workspaceUid;
  let revision;
  if (tableExists(db, 'meta')) {
    const values = db.prepare("SELECT key, value FROM meta WHERE key IN ('workspace_uid', 'revision')").all();
    const uid = values.find((row) => row.key === 'workspace_uid')?.value;
    const rawRevision = values.find((row) => row.key === 'revision')?.value;
    const parsedRevision = Number(rawRevision);
    if (typeof uid === 'string' && uid.trim() && rawRevision != null && Number.isSafeInteger(parsedRevision) && parsedRevision >= 0) {
      workspaceUid = uid.trim();
      revision = parsedRevision;
    }
  }

  return {
    ...(workspaceUid !== undefined ? { workspaceUid, revision } : {}),
    hoursSummary,
    byProject,
    byPerson,
    byContractScope,
    byWorkCategory,
    itemHealth,
  };
}

// All dimensions must observe one committed workspace revision, even when
// invoked independently by the desktop IPC or within a CLI read transaction.
function queryWorkspaceAnalytics(db, options = {}) {
  db.exec('SAVEPOINT pmbook_analytics');
  try {
    const result = queryWorkspaceAnalyticsSnapshot(db, options);
    db.exec('RELEASE pmbook_analytics');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK TO pmbook_analytics'); db.exec('RELEASE pmbook_analytics'); } catch { /* preserve original error */ }
    throw error;
  }
}

module.exports = {
  queryWorkspaceAnalytics,
};
