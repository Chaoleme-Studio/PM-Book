import type { Ref } from 'vue';
import type { Contract, ContractScope, HolidayRule, LocalFileRef, Meeting, MentionSourceKind, NotificationLevel, Person,
  WorkItem, Worklog, WorklogAttributionMode, WorklogEntryType } from '@/types/pmbook';
import { isPlannedWorklog } from '@core/itemActivity';
import { createActivityId } from '@core/activityId';
import { findContractAndModule, resolveItemAttribution } from '@core/hierarchyRollup';
import { isValidCalendarDate, meetingOccurrences, meetingWorklogDate } from '@core/meetingSchedule';
import { extractMentionedPersonIds } from '@core/mentions';
import { isValidWorklogHours, planWorklogProgressRemoval, preserveNonWorklogMove, worklogLastMovedAt } from '@core/worklogs';
import { createWorklogAttribution, describeWorklogContractProjectMismatch, describeWorklogContractSelectionError, isValidNewWorklogTarget,
  isValidWorklogTarget, isWorklogProjectCompatible, resolveNewWorklogProject, resolveUpdatedWorklogProject,
  resolveWorklogContractSelection, worklogContractProjectMismatch } from '@core/worklogAttribution';

type Dependencies = {
  workItems: Ref<WorkItem[]>;
  worklogs: Ref<Worklog[]>;
  worklogById: Readonly<Ref<ReadonlyMap<string, Worklog>>>;
  meetings: Ref<Meeting[]>;
  contracts: Ref<Contract[]>;
  files: Ref<LocalFileRef[]>;
  people: Ref<Person[]>;
  ensureWorkspaceWritable: () => boolean;
  todayStr: () => string;
  allocateId: (prefix: string, existingIds: string[], padWidth?: number) => string;
  getPerson: (id: string) => Person;
  isKnownRecurringOccurrence: (item: WorkItem, occurrenceDate: string) => boolean;
  materializeMeetingOccurrence: (seriesId: string, occurrenceDate: string, displayedDate: string) => Meeting | null;
  registerTemporaryMentions: (text: string) => void;
  addMentionParticipants: (item: WorkItem | undefined, ids: string[]) => void;
  syncMentionsForSource: (params: { text: string; projectId: string; sourceKind: MentionSourceKind; sourceRefId: string;
    dueDate?: string; targetItemId?: string; activityId?: string; meetingId?: string }) => string[];
  syncProjectUsedDays: (projectId: string) => void;
  getHolidays?: () => Readonly<Record<string, HolidayRule>>;
  persist: () => void;
  persistWorklog?: (op: 'save' | 'delete', worklog: Worklog, isNew?: boolean, outcome?: { message: string; level: NotificationLevel }) => void;
  pushToast: (message: string, level?: NotificationLevel) => void;
};

/** Desktop actions retain Store persistence and side effects; shared progress rules live in core. */
export function createWorklogActions(deps: Dependencies) {
  const { workItems, worklogs, worklogById, meetings, contracts, files, people, ensureWorkspaceWritable,
    todayStr, allocateId, getPerson, isKnownRecurringOccurrence, materializeMeetingOccurrence,
    registerTemporaryMentions, addMentionParticipants, syncMentionsForSource, syncProjectUsedDays,
    getHolidays, persist, persistWorklog, pushToast } = deps;

  function recomputeWorkItemLastMovedAt(item: WorkItem, removedOrOldDate?: string): void {
    item.lastMovedAt = worklogLastMovedAt(item, todayStr(), worklogById.value, removedOrOldDate);
  }

  function addWorklog(
    projectId: string,
    itemId: string,
    hours: number | null,
    note: string,
    date: string = todayStr(),
    personId = 'U-ME',
    syncToItem = true,
    extra?: {
      workCategory?: string;
      entryType?: WorklogEntryType;
      attributionMode?: WorklogAttributionMode;
      contractId?: string;
      contractModuleId?: string;
      contractScope?: ContractScope;
      attachmentFileIds?: string[];
      meetingId?: string;
      meetingOccurrenceDate?: string;
      recurringOccurrenceDate?: string;
    }
  ): Worklog {
    if (!ensureWorkspaceWritable()) return null as unknown as Worklog;
    if (!isValidCalendarDate(date) || !note.trim() || !isValidWorklogHours(hours)) {
      pushToast('请填写有效日期、工作内容，以及留空或 0 至 24 之间的工时', 'warn');
      return null as unknown as Worklog;
    }
    const cleanDate = date;
    const cleanHours = hours === null ? null : Number(hours);
    const cleanCat = extra?.workCategory?.trim() || undefined;
    const cleanType = extra?.entryType || undefined;
    const cleanNote = note.trim();
    const attachmentFileIds = (extra?.attachmentFileIds ?? []).filter(Boolean);
    const linkedItemForProj = itemId ? workItems.value.find((w) => w.id === itemId) : undefined;
    const linkedMeeting = extra?.meetingId ? meetings.value.find((meeting) => meeting.id === extra.meetingId) : undefined;
    if (!isValidNewWorklogTarget(itemId, extra?.meetingId, linkedItemForProj, linkedMeeting)) {
      pushToast('请选择一条已有需求、任务或会议作为工作记录的关联对象', 'warn');
      return null as unknown as Worklog;
    }
    if (linkedMeeting?.cancelledOccurrence || linkedMeeting?.cancelledSeries) {
      pushToast(linkedMeeting.cancelledSeries ? '该周期会议系列已停止，请先恢复后再新增工时' : '该会议场次已取消，请先恢复后再新增工时', 'warn');
      return null as unknown as Worklog;
    }
    if (linkedItemForProj?.recurrence && !extra?.recurringOccurrenceDate) {
      pushToast('请选择周期任务的具体日期', 'warn');
      return null as unknown as Worklog;
    }
    if (extra?.recurringOccurrenceDate && (!linkedItemForProj || !isKnownRecurringOccurrence(linkedItemForProj, extra.recurringOccurrenceDate))) {
      pushToast('所选周期任务日期无效', 'warn');
      return null as unknown as Worklog;
    }
    if (linkedMeeting?.recurrence && !extra?.meetingOccurrenceDate) {
      pushToast('请选择周期会议的具体场次', 'warn');
      return null as unknown as Worklog;
    }
    const holidays = getHolidays?.();
    const occurrenceDisplayDate = extra?.meetingOccurrenceDate && linkedMeeting?.recurrence
      ? meetingWorklogDate(linkedMeeting, extra.meetingOccurrenceDate, meetings.value, holidays) ?? extra.meetingOccurrenceDate
      : extra?.meetingOccurrenceDate;
    if (extra?.meetingOccurrenceDate && (!linkedMeeting || !isValidCalendarDate(extra.meetingOccurrenceDate) ||
        (linkedMeeting.occurrenceDate !== extra.meetingOccurrenceDate &&
         (!linkedMeeting.recurrence || !occurrenceDisplayDate || !meetingOccurrences(linkedMeeting, occurrenceDisplayDate, occurrenceDisplayDate, holidays).some((occurrence) => occurrence.key === extra.meetingOccurrenceDate))))) {
      pushToast('所选会议场次无效', 'warn');
      return null as unknown as Worklog;
    }
    const effectiveProjectId = resolveNewWorklogProject(projectId, linkedItemForProj || linkedMeeting);
    if (linkedItemForProj && !isWorklogProjectCompatible(effectiveProjectId, linkedItemForProj)) {
      pushToast('所选项目与需求或任务不匹配', 'warn');
      return null as unknown as Worklog;
    }
    if (linkedMeeting && !isWorklogProjectCompatible(effectiveProjectId, linkedMeeting)) {
      pushToast('所选项目与会议不匹配', 'warn');
      return null as unknown as Worklog;
    }
    const itemById = new Map<string, WorkItem>(workItems.value.map((w) => [w.id, w]));
    const inheritedAttr = linkedItemForProj
      ? resolveItemAttribution(linkedItemForProj, itemById, contracts.value)
      : null;

    const resolvedAttributionMode: WorklogAttributionMode =
      extra?.attributionMode === 'unassigned' ||
      (extra?.attributionMode === undefined && extra?.contractModuleId === '')
        ? 'unassigned'
        : extra?.attributionMode === 'custom' || Boolean(extra?.contractModuleId?.trim()) ||
          (extra?.attributionMode === undefined && Boolean(extra?.contractId?.trim()))
          ? 'custom'
          : 'inherit';

    let finalContractId: string;
    let finalModuleId: string;
    const finalScope: ContractScope | undefined = extra?.contractScope;

    if (resolvedAttributionMode === 'unassigned') {
      finalContractId = '';
      finalModuleId = '';
    } else if (resolvedAttributionMode === 'custom') {
      const requestedModId = (extra?.contractModuleId ?? '').trim();
      const contractId = extra?.contractId ?? inheritedAttr?.contractId;
      const modLookup = resolveWorklogContractSelection(
        contracts.value,
        contractId,
        requestedModId,
        extra?.contractId !== undefined
      );
      if (!modLookup.ok) {
        pushToast(describeWorklogContractSelectionError(modLookup.code, contractId, requestedModId), 'warn');
        return null as unknown as Worklog;
      }
      finalContractId =
        extra?.contractId !== undefined
          ? extra.contractId
          : (modLookup.contract?.id ?? inheritedAttr?.contractId ?? '');
      finalModuleId = modLookup.module?.id ?? requestedModId;
    } else {
      // 'inherit': do NOT bake item's contractId/contractModuleId onto wl so item/module changes resolve dynamically!
      if (extra?.contractId) {
        const lookup = resolveWorklogContractSelection(contracts.value, extra.contractId, undefined, true);
        if (!lookup.ok) {
          pushToast(describeWorklogContractSelectionError(lookup.code, extra.contractId, undefined), 'warn');
          return null as unknown as Worklog;
        }
      }
      finalContractId = extra?.contractId ?? '';
      finalModuleId = '';
    }

    const attribution = createWorklogAttribution({ attributionMode: resolvedAttributionMode, contractId: finalContractId,
      contractModuleId: finalModuleId, contractScope: finalScope });
    const preview: Worklog = { id: '', date: cleanDate, personId, projectId: effectiveProjectId, itemId,
      hours: cleanHours, note: cleanNote, ...attribution };
    const mismatch = worklogContractProjectMismatch(preview, workItems.value, contracts.value);
    if (mismatch) {
      pushToast(describeWorklogContractProjectMismatch(mismatch), 'warn');
      return null as unknown as Worklog;
    }

    const wl: Worklog = {
      id: allocateId('WL', worklogs.value.map((w) => w.id)),
      date: cleanDate,
      personId: personId || 'U-ME',
      recorderId: 'U-ME',
      projectId: effectiveProjectId,
      itemId,
      ...(extra?.recurringOccurrenceDate ? { recurringOccurrenceDate: extra.recurringOccurrenceDate } : {}),
      ...(linkedMeeting ? { meetingId: linkedMeeting.id, meetingTitle: linkedMeeting.title } : {}),
      ...(linkedMeeting && (extra?.meetingOccurrenceDate || linkedMeeting.occurrenceDate) ? { meetingOccurrenceDate: extra?.meetingOccurrenceDate || linkedMeeting.occurrenceDate } : {}),
      ...(linkedMeeting && meetingWorklogDate(linkedMeeting, extra?.meetingOccurrenceDate, meetings.value, holidays)
        ? { meetingActualDate: meetingWorklogDate(linkedMeeting, extra?.meetingOccurrenceDate, meetings.value, holidays) } : {}),
      ...attribution,
      hours: cleanHours,
      ...(cleanCat ? { workCategory: cleanCat } : {}),
      ...(cleanType ? { entryType: cleanType } : {}),
      ...(syncToItem ? {} : { syncToItemProgress: false }),
      note: cleanNote,
      createdBy: 'U-ME',
      source: 'manual',
    };
    // Recording a series occurrence is an explicit action, so it becomes a
    // real meeting record regardless of which worklog entry point was used.
    if (linkedMeeting?.recurrence && extra?.meetingOccurrenceDate && occurrenceDisplayDate &&
        !materializeMeetingOccurrence(linkedMeeting.id, extra.meetingOccurrenceDate, occurrenceDisplayDate)) {
      pushToast('未能登记该会议场次，工作记录未保存', 'warn');
      return null as unknown as Worklog;
    }
    worklogs.value.unshift(wl);
    registerTemporaryMentions(cleanNote);
    addMentionParticipants(linkedItemForProj, extractMentionedPersonIds(cleanNote, people.value));
    syncProjectUsedDays(effectiveProjectId);

    if (itemId && syncToItem) {
      const item = workItems.value.find((w) => w.id === itemId);
      if (item) {
        const today = todayStr();
        const isActualEffective = !isPlannedWorklog(wl) && cleanDate <= today;
        if (isActualEffective) {
          preserveNonWorklogMove(item);
          if (!item.lastMovedAt || cleanDate >= item.lastMovedAt) {
            item.lastMovedAt = cleanDate;
          }
        }
        const actId = createActivityId();
        if (attachmentFileIds.length > 0) {
          if (!Array.isArray(item.fileIds)) item.fileIds = [];
          for (const fid of attachmentFileIds) {
            if (!item.fileIds.includes(fid)) item.fileIds.push(fid);
            const f = files.value.find((x) => x.id === fid);
            if (f) {
              if (!Array.isArray(f.linkedItems)) f.linkedItems = [];
              if (!f.linkedItems.includes(item.id)) f.linkedItems.push(item.id);
              f.activityId = actId;
            }
          }
        }
        const mentions = cleanNote
          ? syncMentionsForSource({
              text: cleanNote,
              projectId: item.projectId || effectiveProjectId,
              sourceKind: 'activity',
              sourceRefId: actId,
              dueDate: item.dueDate ?? '',
              targetItemId: item.id,
              activityId: actId,
            })
          : [];
        const hrsTag = cleanHours !== null ? `[工时 ${cleanHours}h] ` : '[工作记录] ';
        item.activities.unshift({
          id: actId,
          date: cleanDate,
          actor: getPerson(wl.personId).name,
          kind: 'progress',
          text: `${hrsTag}${wl.note}`,
          worklogId: wl.id,
          ...(wl.recurringOccurrenceDate ? { recurringOccurrenceDate: wl.recurringOccurrenceDate } : {}),
          ...(attachmentFileIds.length > 0 ? { attachmentFileIds } : {}),
          ...(mentions.length > 0 ? { mentions } : {}),
        });
      }
    }
    const message = cleanHours !== null
      ? `已登记 ${cleanDate} · ${cleanHours}h 工时`
      : `已保存 ${cleanDate} 工作记录（工时可后续补填）`;
    if (persistWorklog) persistWorklog('save', wl, true, { message, level: 'success' });
    else persist();
    return wl;
  }

  function updateWorklog(
    worklogId: string,
    patch: {
      date?: string;
      personId?: string;
      projectId?: string;
      itemId?: string;
      meetingId?: string;
      meetingOccurrenceDate?: string;
      recurringOccurrenceDate?: string;
      attributionMode?: WorklogAttributionMode;
      contractId?: string;
      contractModuleId?: string;
      contractScope?: ContractScope;
      clearContractScope?: boolean;
      hours?: number | null;
      workCategory?: string;
      entryType?: WorklogEntryType | '';
      note?: string;
      attachmentFileIds?: string[];
    }
  ): boolean {
    if (!ensureWorkspaceWritable()) return false;
    const wl = worklogs.value.find((x) => x.id === worklogId);
    if (!wl) return false;
    const nextItemId = patch.itemId !== undefined ? patch.itemId : (patch.meetingId ? '' : wl.itemId);
    const nextMeetingId = patch.meetingId !== undefined ? patch.meetingId : (patch.itemId ? '' : (wl.meetingId ?? ''));
    const targetChanged = nextItemId !== wl.itemId || nextMeetingId !== (wl.meetingId ?? '');
    const nextItem = workItems.value.find((item) => item.id === nextItemId);
    const nextMeeting = meetings.value.find((meeting) => meeting.id === nextMeetingId);
    const nextRecurringOccurrence = patch.recurringOccurrenceDate !== undefined
      ? patch.recurringOccurrenceDate || undefined
      : targetChanged ? undefined : wl.recurringOccurrenceDate;
    if (!isValidWorklogTarget(nextItemId, nextMeetingId, nextItem, nextMeeting, targetChanged, wl.itemId, wl.meetingId)) {
      pushToast('请选择一个有效的需求、任务或会议', 'warn');
      return false;
    }
    if ((nextMeeting?.cancelledOccurrence || nextMeeting?.cancelledSeries) && (targetChanged || patch.meetingOccurrenceDate !== undefined)) {
      pushToast(nextMeeting.cancelledSeries ? '该周期会议系列已停止，请先恢复后再关联工时' : '该会议场次已取消，请先恢复后再关联工时', 'warn');
      return false;
    }
    if (nextItem?.recurrence && (targetChanged || patch.recurringOccurrenceDate !== undefined) && !nextRecurringOccurrence) {
      pushToast('请选择周期任务的具体日期', 'warn');
      return false;
    }
    if ((targetChanged || patch.recurringOccurrenceDate !== undefined) && nextRecurringOccurrence &&
        (!nextItem || !isKnownRecurringOccurrence(nextItem, nextRecurringOccurrence))) {
      pushToast('所选周期任务日期无效', 'warn');
      return false;
    }
    const nextProjectId = resolveUpdatedWorklogProject(patch.projectId, wl.projectId, targetChanged, nextItem || nextMeeting);
    const projectChanged = nextProjectId !== wl.projectId;
    const nextTarget = nextItem || nextMeeting;
    if ((targetChanged || projectChanged) && !isWorklogProjectCompatible(nextProjectId, nextTarget)) {
      pushToast('所选项目与关联对象不匹配', 'warn');
      return false;
    }
    const holidays = getHolidays?.();
    if (patch.meetingOccurrenceDate) {
      const displayed = nextMeeting?.recurrence
        ? meetingWorklogDate(nextMeeting, patch.meetingOccurrenceDate, meetings.value, holidays) ?? patch.meetingOccurrenceDate
        : patch.meetingOccurrenceDate;
      if (!nextMeeting || !isValidCalendarDate(patch.meetingOccurrenceDate) ||
          (nextMeeting.occurrenceDate !== patch.meetingOccurrenceDate &&
           (!nextMeeting.recurrence || !displayed || !meetingOccurrences(nextMeeting, displayed, displayed, holidays).some((occurrence) => occurrence.key === patch.meetingOccurrenceDate)))) {
        pushToast('所选会议场次无效', 'warn');
        return false;
      }
    }
    if (targetChanged && nextMeeting?.recurrence && !patch.meetingOccurrenceDate) {
      pushToast('请选择周期会议的具体场次', 'warn');
      return false;
    }
    const nextDate = patch.date !== undefined ? patch.date : wl.date;
    const nextNote = patch.note !== undefined ? patch.note : wl.note;
    const nextHours = patch.hours !== undefined ? patch.hours : wl.hours;
    if (!isValidCalendarDate(nextDate) || !nextNote.trim() || !isValidWorklogHours(nextHours ?? null)) {
      pushToast('请填写有效日期、工作内容，以及留空或大于 0 且不超过 24 小时的工时', 'warn');
      return false;
    }
    const changingToUnassigned = patch.attributionMode === 'unassigned' ||
      (patch.attributionMode === undefined && patch.contractModuleId === '');
    const changingToCustom = patch.attributionMode === 'custom' ||
      (patch.attributionMode === undefined && Boolean(patch.contractModuleId?.trim()));
    if (!changingToUnassigned && (changingToCustom || patch.contractId !== undefined)) {
      const contractId = patch.contractId ?? wl.contractId;
      const moduleId = changingToCustom
        ? (patch.contractModuleId !== undefined ? patch.contractModuleId.trim() : wl.contractModuleId ?? '')
        : undefined;
      const selection = resolveWorklogContractSelection(contracts.value, contractId, moduleId, patch.contractId !== undefined);
      if (!selection.ok) {
        pushToast(describeWorklogContractSelectionError(selection.code, contractId, moduleId), 'warn');
        return false;
      }
    }
    const previewProjectId = nextProjectId || (nextItemId ? nextItem?.projectId || '' : '') ||
      (nextMeetingId ? nextMeeting?.projectId || '' : '');
    const attributionPreview: Worklog = { ...wl, projectId: previewProjectId, itemId: nextItemId };
    if (
      patch.attributionMode === 'unassigned' ||
      (patch.attributionMode === undefined && patch.contractModuleId === '')
    ) {
      const attribution = createWorklogAttribution({ attributionMode: 'unassigned',
        contractScope: patch.contractScope ?? attributionPreview.contractScope });
      Object.assign(attributionPreview, attribution);
      if (attribution.contractScope === undefined) delete attributionPreview.contractScope;
    } else if (
      patch.attributionMode === 'custom' ||
      (patch.attributionMode === undefined && Boolean(patch.contractModuleId?.trim()))
    ) {
      attributionPreview.attributionMode = 'custom';
      const nextModId =
        patch.contractModuleId !== undefined ? patch.contractModuleId.trim() : (attributionPreview.contractModuleId ?? '');
      attributionPreview.contractModuleId = nextModId || undefined;
      if (nextModId) {
        const lookup = findContractAndModule(contracts.value, patch.contractId ?? attributionPreview.contractId, nextModId);
        if (patch.contractId === undefined && lookup.contract) {
          attributionPreview.contractId = lookup.contract.id;
        }
      }
      if (patch.contractId !== undefined) {
        attributionPreview.contractId = patch.contractId || undefined;
      }
      if (patch.contractScope !== undefined) {
        attributionPreview.contractScope = patch.contractScope;
      }
    } else if (patch.attributionMode === 'inherit') {
      attributionPreview.attributionMode = 'inherit';
      delete attributionPreview.contractModuleId;
      if (patch.contractId !== undefined) {
        if (patch.contractId) attributionPreview.contractId = patch.contractId;
        else delete attributionPreview.contractId;
      } else {
        delete attributionPreview.contractId;
      }
      if (patch.contractScope !== undefined) {
        attributionPreview.contractScope = patch.contractScope;
      }
    } else {
      if (patch.contractId !== undefined) {
        attributionPreview.contractId = patch.contractId || undefined;
        if (patch.contractId) {
          const currentModule = attributionPreview.contractModuleId;
          const selected = resolveWorklogContractSelection(contracts.value, patch.contractId, currentModule, true);
          if (!currentModule || !selected.ok) {
            attributionPreview.attributionMode = 'custom';
            delete attributionPreview.contractModuleId;
          }
        }
      }
      if (
        patch.itemId !== undefined &&
        patch.itemId !== wl.itemId &&
        patch.contractId === undefined &&
        attributionPreview.attributionMode !== 'unassigned'
      ) {
        attributionPreview.attributionMode = 'inherit';
        delete attributionPreview.contractId;
        delete attributionPreview.contractModuleId;
      }
      if (patch.contractScope !== undefined) attributionPreview.contractScope = patch.contractScope;
    }
    if (patch.clearContractScope) delete attributionPreview.contractScope;
    if (targetChanged || projectChanged || patch.attributionMode !== undefined ||
        patch.contractId !== undefined || patch.contractModuleId !== undefined) {
      const mismatch = worklogContractProjectMismatch(attributionPreview, workItems.value, contracts.value);
      if (mismatch) {
        pushToast(describeWorklogContractProjectMismatch(mismatch), 'warn');
        return false;
      }
    }
    if (nextMeeting?.recurrence && patch.meetingOccurrenceDate) {
      const displayDate = meetingWorklogDate(nextMeeting, patch.meetingOccurrenceDate, meetings.value, holidays) ?? patch.meetingOccurrenceDate;
      if (!displayDate || !materializeMeetingOccurrence(nextMeeting.id, patch.meetingOccurrenceDate, displayDate)) {
        pushToast('未能登记该会议场次，工作记录未修改', 'warn');
        return false;
      }
    }
    const oldProjId = wl.projectId;
    const oldItemId = wl.itemId;
    const oldDate = wl.date;
    const oldEntryType = wl.entryType;
    if (patch.date && /^\d{4}-\d{2}-\d{2}$/.test(patch.date)) wl.date = patch.date;
    if (patch.personId !== undefined) wl.personId = patch.personId || 'U-ME';
    if (projectChanged || patch.projectId !== undefined) wl.projectId = nextProjectId;
    if (targetChanged) {
      wl.itemId = nextItemId;
      delete wl.itemTitle;
      wl.recurringOccurrenceDate = nextRecurringOccurrence;
      wl.meetingId = nextMeetingId || undefined;
      wl.meetingTitle = nextMeeting?.title;
      wl.meetingOccurrenceDate = nextMeeting?.occurrenceDate;
      wl.meetingActualDate = nextMeeting ? meetingWorklogDate(nextMeeting, patch.meetingOccurrenceDate, meetings.value, holidays) : undefined;
    }
    if (patch.recurringOccurrenceDate !== undefined) wl.recurringOccurrenceDate = nextRecurringOccurrence;
    if (patch.meetingOccurrenceDate !== undefined) wl.meetingOccurrenceDate = patch.meetingOccurrenceDate || undefined;
    if (patch.meetingOccurrenceDate !== undefined && nextMeeting) wl.meetingActualDate = meetingWorklogDate(nextMeeting, patch.meetingOccurrenceDate, meetings.value, holidays);
    if ((targetChanged || patch.projectId !== undefined) && !wl.projectId && wl.itemId) {
      wl.projectId = workItems.value.find((w) => w.id === wl.itemId)?.projectId || '';
    }
    if ((targetChanged || patch.projectId !== undefined) && !wl.projectId && wl.meetingId) {
      wl.projectId = meetings.value.find((meeting) => meeting.id === wl.meetingId)?.projectId || '';
    }

    for (const key of ['attributionMode', 'contractId', 'contractModuleId', 'contractScope'] as const) {
      if (Object.prototype.hasOwnProperty.call(attributionPreview, key)) Object.assign(wl, { [key]: attributionPreview[key] });
      else delete wl[key];
    }

    if (patch.hours !== undefined) {
      wl.hours = patch.hours === null || !Number.isFinite(patch.hours) || patch.hours <= 0 ? null : Number(patch.hours);
    }
    if (patch.workCategory !== undefined) {
      wl.workCategory = patch.workCategory.trim() || undefined;
    }
    if (patch.entryType !== undefined) {
      wl.entryType = patch.entryType || undefined;
    }
    if (patch.note !== undefined && patch.note.trim()) wl.note = patch.note.trim();
    registerTemporaryMentions(wl.note);
    addMentionParticipants(workItems.value.find((item) => item.id === wl.itemId), extractMentionedPersonIds(wl.note, people.value));

    // Synchronize linked WorkItem ActivityEntry if present
    const hrsTag = wl.hours !== null ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
    const syncedText = `${hrsTag}${wl.note}`;
    const syncedActor = getPerson(wl.personId).name;
    let hadLinkedActivityOnOld = false;
    let movedAttachmentIds: string[] = [];
    if (oldItemId && oldItemId !== wl.itemId) {
      const oldItem = workItems.value.find((w) => w.id === oldItemId);
      if (oldItem) {
        const oldLinkedAct = oldItem.activities.find((a) => a.worklogId === worklogId);
        hadLinkedActivityOnOld = Boolean(oldLinkedAct);
        if (oldLinkedAct) {
          movedAttachmentIds = [...(oldLinkedAct.attachmentFileIds ?? [])];
          if (oldLinkedAct.id) {
            syncMentionsForSource({
              text: '',
              projectId: oldItem.projectId,
              sourceKind: 'activity',
              sourceRefId: oldLinkedAct.id,
              targetItemId: oldItem.id,
              activityId: oldLinkedAct.id,
            });
          }
          oldItem.activities = oldItem.activities.filter((a) => a.worklogId !== worklogId);
          recomputeWorkItemLastMovedAt(oldItem, oldDate);
        } else {
          // Preserve the unsynced setting when unlinking and relinking a worklog.
          wl.syncToItemProgress = false;
        }
      }
    }

    const today = todayStr();
    const wasActualEffective = !isPlannedWorklog({ entryType: oldEntryType }) && oldDate <= today;
    const isActualEffective = !isPlannedWorklog(wl) && wl.date <= today;
    if (wl.itemId) {
      const item = workItems.value.find((w) => w.id === wl.itemId);
      if (item) {
        const linkedAct = item.activities.find((a) => a.worklogId === worklogId);
        if (linkedAct) {
          if (isActualEffective && (!wasActualEffective || wl.date > oldDate)) {
            preserveNonWorklogMove(item);
          }
          linkedAct.date = wl.date;
          linkedAct.actor = syncedActor;
          linkedAct.text = syncedText;
          if (wl.recurringOccurrenceDate) linkedAct.recurringOccurrenceDate = wl.recurringOccurrenceDate;
          else delete linkedAct.recurringOccurrenceDate;
          const extraFileIds = (patch.attachmentFileIds ?? []).filter(Boolean);
          if (extraFileIds.length > 0) {
            const mergedIds = Array.from(new Set([...(linkedAct.attachmentFileIds ?? []), ...extraFileIds]));
            linkedAct.attachmentFileIds = mergedIds;
            if (!Array.isArray(item.fileIds)) item.fileIds = [];
            for (const fid of extraFileIds) {
              if (!item.fileIds.includes(fid)) item.fileIds.push(fid);
              const f = files.value.find((x) => x.id === fid);
              if (f) {
                if (!Array.isArray(f.linkedItems)) f.linkedItems = [];
                if (!f.linkedItems.includes(item.id)) f.linkedItems.push(item.id);
                f.activityId = linkedAct.id;
              }
            }
          }
          const mentions = syncMentionsForSource({
            text: wl.note,
            projectId: item.projectId || wl.projectId,
            sourceKind: 'activity',
            sourceRefId: linkedAct.id,
            dueDate: item.dueDate ?? '',
            targetItemId: item.id,
            activityId: linkedAct.id,
          });
          if (mentions.length > 0) linkedAct.mentions = mentions;
          else delete linkedAct.mentions;

          if (!isActualEffective || wl.date < oldDate) {
            recomputeWorkItemLastMovedAt(item, oldDate);
          } else if (!item.lastMovedAt || wl.date >= item.lastMovedAt) {
            item.lastMovedAt = wl.date;
          }
        } else if (oldItemId !== wl.itemId && wl.syncToItemProgress !== false && (hadLinkedActivityOnOld || !oldItemId)) {
          if (isActualEffective) {
            preserveNonWorklogMove(item);
          }
          const actId = createActivityId();
          const combinedAttIds = Array.from(
            new Set([...movedAttachmentIds, ...(patch.attachmentFileIds ?? []).filter(Boolean)])
          );
          if (combinedAttIds.length > 0) {
            if (!Array.isArray(item.fileIds)) item.fileIds = [];
            for (const fid of combinedAttIds) {
              if (!item.fileIds.includes(fid)) item.fileIds.push(fid);
              const f = files.value.find((x) => x.id === fid);
              if (f) {
                if (!Array.isArray(f.linkedItems)) f.linkedItems = [];
                if (!f.linkedItems.includes(item.id)) f.linkedItems.push(item.id);
                f.activityId = actId;
              }
            }
          }
          const mentions = wl.note
            ? syncMentionsForSource({
                text: wl.note,
                projectId: item.projectId || wl.projectId,
                sourceKind: 'activity',
                sourceRefId: actId,
                dueDate: item.dueDate ?? '',
                targetItemId: item.id,
                activityId: actId,
              })
            : [];
          item.activities.unshift({
            id: actId,
            date: wl.date,
            actor: syncedActor,
            kind: 'progress',
            text: syncedText,
            worklogId: wl.id,
            ...(wl.recurringOccurrenceDate ? { recurringOccurrenceDate: wl.recurringOccurrenceDate } : {}),
            ...(combinedAttIds.length > 0 ? { attachmentFileIds: combinedAttIds } : {}),
            ...(mentions.length > 0 ? { mentions } : {}),
          });
          if (isActualEffective && (!item.lastMovedAt || wl.date >= item.lastMovedAt)) {
            item.lastMovedAt = wl.date;
          }
        }
      }
    }

    syncProjectUsedDays(oldProjId);
    if (wl.projectId !== oldProjId) syncProjectUsedDays(wl.projectId);
    if (persistWorklog) persistWorklog('save', wl, false, { message: '已更新工作记录并同步关联事项推进', level: 'success' });
    else persist();
    return true;
  }

  function deleteWorklog(worklogId: string): void {
    if (!ensureWorkspaceWritable()) return;
    const wl = worklogs.value.find((x) => x.id === worklogId);
    if (!wl) return;
    const oldDate = wl.date;
    worklogs.value = worklogs.value.filter((x) => x.id !== worklogId);
    // Remove auto-synced activity entry from any WorkItem referencing this worklog & safely recompute lastMovedAt
    for (const item of workItems.value) {
      const removal = planWorklogProgressRemoval(item, worklogId, oldDate, todayStr(), worklogById.value);
      if (removal) {
        item.activities = removal.activities;
        item.lastMovedAt = removal.lastMovedAt;
      }
    }
    syncProjectUsedDays(wl.projectId);
    if (persistWorklog) persistWorklog('delete', wl, false, { message: '已删除该条工作记录并同步清理关联推进记录', level: 'info' });
    else persist();
  }

  return { addWorklog, updateWorklog, deleteWorklog };
}
