'use strict';

const { validateWorklogChange } = require('../../core/src/worklogValidation.ts');
const { validateWorklogShape } = require('../../core/src/worklogShape.ts');

/** Build only the records needed by the shared validator, under the caller's write lock. */
function assertWorklogChangeInTransaction(db, next, options = {}) {
  if (!db.isTransaction) throw new Error('工作记录校验必须在写入事务中执行');
  validateWorklogShape(next, next?.id);
  const previous = db.prepare(`SELECT id, date, person_id AS personId, project_id AS projectId,
    item_id AS itemId, meeting_id AS meetingId, recurring_occurrence_date AS recurringOccurrenceDate,
    meeting_occurrence_date AS meetingOccurrenceDate, contract_id AS contractId,
    contract_module_id AS contractModuleId, attribution_mode AS attributionMode,
    hours, note, entry_type AS entryType FROM worklogs WHERE id = ?`).get(next.id) || undefined;

  const person = db.prepare('SELECT id, archived FROM people WHERE id = ?').get(next.personId || '');
  const project = next.projectId ? db.prepare('SELECT id FROM projects WHERE id = ?').get(next.projectId) : null;
  const items = next.itemId ? db.prepare(`WITH RECURSIVE ancestors AS (
    SELECT id, project_id, parent_id, contract_id, contract_module_id, contract_scope,
      attribution_mode, attribution_boundary, recurrence_frequency, recurrence_start_date, recurrence_until
    FROM work_items WHERE id = ?
    UNION
    SELECT w.id, w.project_id, w.parent_id, w.contract_id, w.contract_module_id, w.contract_scope,
      w.attribution_mode, w.attribution_boundary, w.recurrence_frequency, w.recurrence_start_date, w.recurrence_until
    FROM work_items w JOIN ancestors a ON w.id = a.parent_id
  ) SELECT * FROM ancestors`).all(next.itemId).map((row) => ({
    id: row.id, projectId: row.project_id || '', parentId: row.parent_id || undefined,
    contractId: row.contract_id || undefined,
    contractModuleId: row.contract_module_id || undefined, contractScope: row.contract_scope || undefined,
    attributionMode: row.attribution_mode || undefined, attributionBoundary: Boolean(row.attribution_boundary),
    ...(row.recurrence_frequency ? { recurrence: { frequency: row.recurrence_frequency,
      startDate: row.recurrence_start_date, ...(row.recurrence_until ? { until: row.recurrence_until } : {}) } } : {}),
    relatedProjectIds: [], recurringCompletions: [],
  })) : [];
  const item = items.find((entry) => entry.id === next.itemId);
  if (item) {
    item.relatedProjectIds = db.prepare('SELECT project_id FROM work_item_related_projects WHERE item_id = ?')
      .all(item.id).map((row) => row.project_id);
    if (next.recurringOccurrenceDate) {
      item.recurringCompletions = db.prepare('SELECT occurrence_date AS occurrenceDate FROM work_item_recurring_completions WHERE item_id = ? AND occurrence_date = ?')
        .all(item.id, next.recurringOccurrenceDate);
    }
  }

  const meetingRow = next.meetingId ? db.prepare(`SELECT id, project_id, date, series_id, occurrence_date,
    cancelled_occurrence, cancelled_series, recurrence_frequency, recurrence_until, recurrence_holiday_policy FROM meetings WHERE id = ?`).get(next.meetingId) : null;
  const meetings = [];
  if (meetingRow) {
    const meeting = { id: meetingRow.id, projectId: meetingRow.project_id || '', date: meetingRow.date || '',
      seriesId: meetingRow.series_id || undefined, occurrenceDate: meetingRow.occurrence_date || undefined,
      cancelledOccurrence: Boolean(meetingRow.cancelled_occurrence), cancelledSeries: Boolean(meetingRow.cancelled_series),
      relatedProjectIds: db.prepare('SELECT project_id FROM meeting_related_projects WHERE meeting_id = ?')
        .all(meetingRow.id).map((row) => row.project_id) };
    if (meetingRow.recurrence_frequency) {
      const exceptions = Object.fromEntries(db.prepare('SELECT original_date, displayed_date FROM meeting_recurrence_exceptions WHERE meeting_id = ?')
        .all(meetingRow.id).map((row) => [row.original_date, row.displayed_date]));
      meeting.recurrence = { frequency: meetingRow.recurrence_frequency, exceptions,
        ...(meetingRow.recurrence_holiday_policy ? { holidayPolicy: meetingRow.recurrence_holiday_policy } : {}),
        ...(meetingRow.recurrence_until ? { until: meetingRow.recurrence_until } : {}) };
      if (next.meetingOccurrenceDate) {
        const instance = db.prepare(`SELECT id, series_id, occurrence_date, cancelled_occurrence
          FROM meetings WHERE series_id = ? AND occurrence_date = ? AND cancelled_occurrence = 1 LIMIT 1`)
          .get(meeting.id, next.meetingOccurrenceDate);
        if (instance) meetings.push({ id: instance.id, seriesId: instance.series_id,
          occurrenceDate: instance.occurrence_date, cancelledOccurrence: true });
      }
    }
    meetings.push(meeting);
  }

  // The domain resolver needs only the first contract and module inherited from
  // the ancestor chain, plus an explicit worklog selection.
  const itemMap = new Map(items.map((entry) => [entry.id, entry]));
  const visited = new Set();
  let cursor = item;
  let inheritedContract = '';
  let inheritedModule = '';
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.attributionMode === 'unassigned') break;
    inheritedContract ||= cursor.contractId || '';
    inheritedModule ||= cursor.contractModuleId || '';
    if (cursor.attributionBoundary) break;
    cursor = itemMap.get(cursor.parentId);
  }
  const contractIds = [...new Set([next.contractId, inheritedContract].filter(Boolean))];
  const moduleIds = [...new Set([next.contractModuleId, inheritedModule].filter(Boolean))];
  const modules = moduleIds.length ? db.prepare(`SELECT contract_id, module_id, scope FROM contract_modules
    WHERE module_id IN (${moduleIds.map(() => '?').join(',')})`).all(...moduleIds) : [];
  for (const module of modules) if (!contractIds.includes(module.contract_id)) contractIds.push(module.contract_id);
  const contracts = contractIds.length ? db.prepare(`SELECT id, project_id FROM contracts WHERE id IN (${contractIds.map(() => '?').join(',')})`)
    .all(...contractIds).map((row) => ({ id: row.id, projectId: row.project_id || '',
      modules: modules.filter((module) => module.contract_id === row.id).map((module) => ({ id: module.module_id, scope: module.scope })) })) : [];
  const knownWorklogs = next.itemId && next.recurringOccurrenceDate
    ? db.prepare('SELECT item_id AS itemId, recurring_occurrence_date AS recurringOccurrenceDate FROM worklogs WHERE item_id = ? AND recurring_occurrence_date = ? LIMIT 1')
      .all(next.itemId, next.recurringOccurrenceDate) : [];
  let holidays;
  if (meetingRow?.recurrence_frequency) {
    const rawCfg = db.prepare("SELECT value FROM meta WHERE key = 'workspace_config'").get()?.value;
    if (typeof rawCfg === 'string' && rawCfg.trim()) {
      try { holidays = JSON.parse(rawCfg)?.holidays; } catch { /* ignore malformed meta */ }
    }
  }
  const error = validateWorklogChange(next, previous, {
    people: person ? [{ id: person.id, archived: Boolean(person.archived) }] : [],
    projects: project ? [project] : [], workItems: items, meetings, contracts, worklogs: knownWorklogs, holidays,
    deletedItemIds: options.deletedItemIds || [],
  });
  if (error) throw new Error(error);
}

module.exports = { assertWorklogChangeInTransaction };
