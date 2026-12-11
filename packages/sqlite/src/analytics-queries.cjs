'use strict';

const { resolveWorklogAttribution } = require('../../core/src/hierarchyRollup.ts');
const { readWorkItems } = require('./work-items.cjs');
const { readContracts } = require('./relational-contracts.cjs');
const { queryWorklogs } = require('./worklogs.cjs');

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

function buildWorklogFilters(options, alias = '') {
  const prefix = alias ? `${alias}.` : '';
  const clauses = [];
  const params = [];
  if (options.projectId) {
    clauses.push(`${prefix}project_id = ?`);
    params.push(options.projectId);
  }
  if (options.personId) {
    clauses.push(`${prefix}person_id = ?`);
    params.push(options.personId);
  }
  if (options.startDate) {
    clauses.push(`${prefix}date >= ?`);
    params.push(options.startDate);
  }
  if (options.endDate) {
    clauses.push(`${prefix}date <= ?`);
    params.push(options.endDate);
  }
  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

const ACTUAL_CASE = "CASE WHEN COALESCE(entry_type, '') NOT IN ('planned', 'prefill') THEN COALESCE(hours, 0) ELSE 0 END";
const PLANNED_CASE = "CASE WHEN entry_type IN ('planned', 'prefill') THEN COALESCE(hours, 0) ELSE 0 END";

function queryWorkspaceAnalyticsSnapshot(db, options = {}) {
  const hasWorklogs = tableExists(db, 'worklogs');
  const hasProjects = tableExists(db, 'projects');
  const hasPeople = tableExists(db, 'people');
  const hasWorkItems = tableExists(db, 'work_items');
  const hasContractModules = tableExists(db, 'contract_modules');

  const wlFilter = buildWorklogFilters(options);
  const wlAliasedFilter = buildWorklogFilters(options, 'w');
  const today = localTodayStr();

  const hoursSummary = hasWorklogs
    ? (() => {
        const row = db.prepare(`
          SELECT
            COALESCE(SUM(${ACTUAL_CASE}), 0) AS totalActualHours,
            COALESCE(SUM(${PLANNED_CASE}), 0) AS totalPlannedHours,
            COUNT(*) AS worklogCount
          FROM worklogs
          ${wlFilter.whereSql}
        `).get(...wlFilter.params);
        return {
          totalActualHours: Number(row?.totalActualHours ?? 0),
          totalPlannedHours: Number(row?.totalPlannedHours ?? 0),
          worklogCount: Number(row?.worklogCount ?? 0),
        };
      })()
    : { totalActualHours: 0, totalPlannedHours: 0, worklogCount: 0 };

  const byProject = hasProjects
    ? (() => {
        const projectWhere = options.projectId ? 'WHERE p.id = ?' : '';
        const projectParams = options.projectId ? [options.projectId] : [];
        const wiWhere = options.projectId ? 'WHERE project_id = ?' : '';
        const wiParams = options.projectId ? [options.projectId] : [];

        const wlSubquery = hasWorklogs
          ? `SELECT
               project_id,
               COALESCE(SUM(${ACTUAL_CASE}), 0) AS actual_hours,
               COALESCE(SUM(${PLANNED_CASE}), 0) AS planned_hours,
               COUNT(*) AS worklog_count
             FROM worklogs
             ${wlFilter.whereSql}
             GROUP BY project_id`
          : `SELECT NULL AS project_id, 0 AS actual_hours, 0 AS planned_hours, 0 AS worklog_count WHERE 0`;

        const wiSubquery = hasWorkItems
          ? `SELECT
               project_id,
               COALESCE(SUM(CASE WHEN COALESCE(status, '') NOT IN ('已完成', '已终止') THEN 1 ELSE 0 END), 0) AS open_item_count,
               COALESCE(SUM(CASE WHEN status = '已完成' THEN 1 ELSE 0 END), 0) AS done_item_count
             FROM work_items
             ${wiWhere}
             GROUP BY project_id`
          : `SELECT NULL AS project_id, 0 AS open_item_count, 0 AS done_item_count WHERE 0`;

        const rows = db.prepare(`
          SELECT
            p.id AS projectId,
            p.name AS projectName,
            p.budget_days AS budgetDays,
            COALESCE(wl.actual_hours, 0) AS actualHours,
            COALESCE(wl.planned_hours, 0) AS plannedHours,
            COALESCE(wl.worklog_count, 0) AS worklogCount,
            COALESCE(wi.open_item_count, 0) AS openItemCount,
            COALESCE(wi.done_item_count, 0) AS doneItemCount
          FROM projects p
          LEFT JOIN (${wlSubquery}) wl ON wl.project_id = p.id
          LEFT JOIN (${wiSubquery}) wi ON wi.project_id = p.id
          ${projectWhere}
          ORDER BY actualHours DESC, p.sort_order ASC
        `).all(
          ...(hasWorklogs ? wlFilter.params : []),
          ...(hasWorkItems ? wiParams : []),
          ...projectParams
        );

        return rows.map((row) => ({
          projectId: row.projectId,
          projectName: row.projectName,
          budgetDays: row.budgetDays ?? null,
          actualHours: Number(row.actualHours ?? 0),
          plannedHours: Number(row.plannedHours ?? 0),
          worklogCount: Number(row.worklogCount ?? 0),
          openItemCount: Number(row.openItemCount ?? 0),
          doneItemCount: Number(row.doneItemCount ?? 0),
        }));
      })()
    : [];

  const byPerson = hasWorklogs
    ? (() => {
        const joinPeople = hasPeople ? 'LEFT JOIN people p ON p.id = w.person_id' : '';
        const nameExpr = hasPeople ? "COALESCE(p.name, w.person_id, '')" : "COALESCE(w.person_id, '')";
        const rows = db.prepare(`
          SELECT
            COALESCE(w.person_id, '') AS personId,
            ${nameExpr} AS personName,
            COALESCE(SUM(CASE WHEN COALESCE(w.entry_type, '') NOT IN ('planned', 'prefill') THEN COALESCE(w.hours, 0) ELSE 0 END), 0) AS actualHours,
            COALESCE(SUM(CASE WHEN w.entry_type IN ('planned', 'prefill') THEN COALESCE(w.hours, 0) ELSE 0 END), 0) AS plannedHours,
            COUNT(*) AS worklogCount
          FROM worklogs w
          ${joinPeople}
          ${wlAliasedFilter.whereSql}
          GROUP BY COALESCE(w.person_id, '')
          ORDER BY actualHours DESC, worklogCount DESC, personId ASC
        `).all(...wlAliasedFilter.params);

        return rows.map((row) => ({
          personId: row.personId,
          personName: row.personName,
          actualHours: Number(row.actualHours ?? 0),
          plannedHours: Number(row.plannedHours ?? 0),
          worklogCount: Number(row.worklogCount ?? 0),
        }));
      })()
    : [];

  const byContractScope = hasWorklogs
    ? (() => {
        const items = hasWorkItems ? readWorkItems(db) : [];
        const contracts = hasContractModules ? readContracts(db) : [];
        const itemById = new Map(items.map((item) => [item.id, item]));
        const logs = queryWorklogs(db, { project: options.projectId, from: options.startDate, to: options.endDate });
        const totals = new Map();
        for (const log of logs) {
          if (options.personId && log.personId !== options.personId) continue;
          const scope = resolveWorklogAttribution(log, itemById, contracts).contractScope;
          const row = totals.get(scope) || { scope, actualHours: 0, worklogCount: 0 };
          if (log.entryType !== 'planned' && log.entryType !== 'prefill') row.actualHours += Number(log.hours || 0);
          row.worklogCount += 1;
          totals.set(scope, row);
        }
        return [...totals.values()].sort((a, b) => b.actualHours - a.actualHours || b.worklogCount - a.worklogCount || a.scope.localeCompare(b.scope));
      })()
    : [];

  const byWorkCategory = hasWorklogs
    ? (() => {
        const categoryExpr = "COALESCE(NULLIF(TRIM(work_category), ''), '未分类')";
        const rows = db.prepare(`
          SELECT
            ${categoryExpr} AS category,
            COALESCE(SUM(${ACTUAL_CASE}), 0) AS actualHours,
            COUNT(*) AS worklogCount
          FROM worklogs
          ${wlFilter.whereSql}
          GROUP BY ${categoryExpr}
          ORDER BY actualHours DESC, worklogCount DESC, category ASC
        `).all(...wlFilter.params);

        return rows.map((row) => ({
          category: row.category,
          actualHours: Number(row.actualHours ?? 0),
          worklogCount: Number(row.worklogCount ?? 0),
        }));
      })()
    : [];

  const itemHealth = hasWorkItems
    ? (() => {
        const wiWhere = options.projectId ? 'WHERE project_id = ?' : '';
        const wiParams = options.projectId ? [options.projectId] : [];
        const row = db.prepare(`
          SELECT
            COUNT(*) AS totalItems,
            COALESCE(SUM(CASE WHEN COALESCE(status, '') NOT IN ('已完成', '已终止') THEN 1 ELSE 0 END), 0) AS activeItems,
            COALESCE(SUM(CASE WHEN status = '已完成' THEN 1 ELSE 0 END), 0) AS doneItems,
            COALESCE(SUM(CASE WHEN status = '已终止' THEN 1 ELSE 0 END), 0) AS terminatedItems,
            COALESCE(SUM(CASE WHEN status = '待反馈' THEN 1 ELSE 0 END), 0) AS waitingFeedbackItems,
            COALESCE(SUM(CASE WHEN COALESCE(status, '') NOT IN ('已完成', '已终止')
              AND due_date IS NOT NULL AND due_date <> '' AND due_date < ? THEN 1 ELSE 0 END), 0) AS overdueCount
          FROM work_items
          ${wiWhere}
        `).get(today, ...wiParams);

        return {
          totalItems: Number(row?.totalItems ?? 0),
          activeItems: Number(row?.activeItems ?? 0),
          doneItems: Number(row?.doneItems ?? 0),
          terminatedItems: Number(row?.terminatedItems ?? 0),
          waitingFeedbackItems: Number(row?.waitingFeedbackItems ?? 0),
          overdueCount: Number(row?.overdueCount ?? 0),
        };
      })()
    : {
        totalItems: 0,
        activeItems: 0,
        doneItems: 0,
        terminatedItems: 0,
        waitingFeedbackItems: 0,
        overdueCount: 0,
      };

  return {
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
