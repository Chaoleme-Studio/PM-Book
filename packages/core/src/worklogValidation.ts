import type { Contract, HolidayRule, Meeting, Person, Project, WorkItem, Worklog } from './types/pmbook.ts';
import { isValidCalendarDate, meetingOccurrences } from './meetingSchedule.ts';
import { getRecurringTaskOccurrences } from './recurringTasks.ts';
import { isValidWorklogHours } from './worklogs.ts';
import { isValidNewWorklogTarget, isValidWorklogTarget, isWorklogProjectCompatible,
  resolveWorklogContractSelection, describeWorklogContractSelectionError,
  worklogContractProjectMismatch, describeWorklogContractProjectMismatch } from './worklogAttribution.ts';

export interface WorklogValidationContext {
  people: readonly Person[];
  /** Optional only for immediate UI feedback; transaction callers must provide it. */
  projects?: readonly Project[];
  workItems: readonly WorkItem[];
  meetings: readonly Meeting[];
  contracts: readonly Contract[];
  worklogs: readonly Worklog[];
  /** Optional holiday rules used to validate holiday-adjusted recurring meetings. */
  holidays?: Readonly<Record<string, HolidayRule>>;
  /** IDs actually removed by the same work-item deletion transaction. */
  deletedItemIds?: readonly string[];
}

const value = (entry: Worklog | undefined, key: keyof Worklog): unknown => entry?.[key] ?? '';
const changed = (next: Worklog, previous: Worklog | undefined, key: keyof Worklog): boolean =>
  !previous || value(next, key) !== value(previous, key);

/**
 * A new reference must resolve; an unchanged historical reference remains valid
 * after its person, project, item or meeting is removed. Call inside the same
 * transaction that saves the worklog to make the decision against current data.
 */
export function validateWorklogChange(
  next: Worklog, previous: Worklog | undefined, context: WorklogValidationContext
): string | undefined {
  if (!isValidCalendarDate(next.date)) return '请填写有效日期';
  if (!String(next.note || '').trim()) return '请填写工作内容';
  if (!isValidWorklogHours(next.hours ?? null)) return '工时须留空或大于 0 且不超过 24 小时';
  if (next.entryType && !['actual', 'planned', 'prefill'].includes(next.entryType)) {
    return '工作记录类型无效';
  }
  if (next.attributionMode && !['inherit', 'custom', 'unassigned'].includes(next.attributionMode)) return '工作记录归属方式无效';
  if (next.contractScope && !['in', 'out'].includes(next.contractScope)) return '合同范围无效';
  const personChanged = changed(next, previous, 'personId');
  if (personChanged) {
    const person = context.people.find((entry) => entry.id === next.personId);
    if (!person || person.archived) return '请选择有效的在职人员';
  }
  const projectChanged = changed(next, previous, 'projectId');
  if (projectChanged && next.projectId && context.projects && !context.projects.some((entry) => entry.id === next.projectId)) {
    return '所选项目不存在';
  }
  const nextItem = context.workItems.find((entry) => entry.id === next.itemId);
  const nextMeeting = context.meetings.find((entry) => entry.id === next.meetingId);
  const targetChanged = changed(next, previous, 'itemId') || changed(next, previous, 'meetingId');
  const preservedDeletedItem = Boolean(previous?.itemId && context.deletedItemIds?.includes(previous.itemId) &&
    !next.itemId && !next.meetingId && next.itemTitle && next.syncToItemProgress === false);
  if (!preservedDeletedItem && (!previous ? !isValidNewWorklogTarget(next.itemId, next.meetingId, nextItem, nextMeeting) :
      !isValidWorklogTarget(next.itemId, next.meetingId, nextItem, nextMeeting, targetChanged,
        previous.itemId, previous.meetingId))) return '请选择一个已有需求、任务或会议';
  const target = nextItem || nextMeeting;
  if ((targetChanged || projectChanged) && !isWorklogProjectCompatible(next.projectId, target)) {
    return '所选项目与关联对象不匹配';
  }
  const taskOccurrenceChanged = changed(next, previous, 'recurringOccurrenceDate');
  if (!preservedDeletedItem && (targetChanged || taskOccurrenceChanged)) {
    if (nextItem?.recurrence && !next.recurringOccurrenceDate) return '请选择周期任务的具体日期';
    if (next.recurringOccurrenceDate) {
      const date = next.recurringOccurrenceDate;
      if (!nextItem?.recurrence || !isValidCalendarDate(date) || !(
        getRecurringTaskOccurrences(nextItem.recurrence, date, date).includes(date) ||
        (nextItem.recurringCompletions ?? []).some((entry) => entry.occurrenceDate === date) ||
        context.worklogs.some((entry) => entry.itemId === nextItem.id && entry.recurringOccurrenceDate === date)
      )) return '所选周期任务日期无效';
    }
  }
  const meetingOccurrenceChanged = changed(next, previous, 'meetingOccurrenceDate');
  if (targetChanged || meetingOccurrenceChanged) {
    if (nextMeeting?.cancelledOccurrence || nextMeeting?.cancelledSeries) return '该会议已取消，不能新建关联工时';
    if (nextMeeting?.recurrence && !next.meetingOccurrenceDate) return '请选择周期会议的具体场次';
    if (next.meetingOccurrenceDate) {
      const date = next.meetingOccurrenceDate;
      const explicitDisplay = nextMeeting?.recurrence?.exceptions?.[date];
      if (!nextMeeting || !isValidCalendarDate(date) ||
          (nextMeeting.occurrenceDate !== date && (!nextMeeting.recurrence ||
            explicitDisplay === null ||
            (explicitDisplay
              ? !meetingOccurrences(nextMeeting, explicitDisplay, explicitDisplay, context.holidays).some((entry) => entry.key === date)
              : !(() => {
                  const ms = Date.parse(`${date}T00:00:00Z`);
                  if (!Number.isFinite(ms)) return false;
                  const from = new Date(ms - 45 * 86_400_000).toISOString().slice(0, 10);
                  const to = new Date(ms + 45 * 86_400_000).toISOString().slice(0, 10);
                  return meetingOccurrences(nextMeeting, from, to, context.holidays).some((entry) => entry.key === date);
                })())))) {
        return '所选会议场次无效';
      }
      if (context.meetings.some((entry) => entry.seriesId === nextMeeting.id &&
          entry.occurrenceDate === date && entry.cancelledOccurrence)) return '该会议场次已取消';
    }
  }
  const attributionChanged = targetChanged || projectChanged || changed(next, previous, 'attributionMode') ||
    changed(next, previous, 'contractId') || changed(next, previous, 'contractModuleId');
  if (attributionChanged && !preservedDeletedItem) {
    const selected = resolveWorklogContractSelection(context.contracts, next.contractId, next.contractModuleId, Boolean(next.contractId));
    if (!selected.ok) return describeWorklogContractSelectionError(selected.code, next.contractId, next.contractModuleId);
    const mismatch = worklogContractProjectMismatch(next, context.workItems, context.contracts);
    if (mismatch) return describeWorklogContractProjectMismatch(mismatch);
  }
  return undefined;
}
