import { computed, ref, watch } from 'vue';
import type { SearchableSelectGroup } from '@/components/SearchableSelect';
import type { usePmBookStore } from '@/stores/pmbook';
import { validateCalendarDateInput } from '@/utils/dateInput';
import { getActiveDraftNamespace } from '@/utils/drafts';
import { flattenHierarchyTree } from '@core/hierarchyRollup';
import { isPlannedWorklog } from '@core/itemActivity';
import { MEETING_HOLIDAY_POLICY_LABELS, meetingOccurrences } from '@core/meetingSchedule';
import { formatLocalDate, parseLocalDate } from '@core/week';
import type { Contract, ContractModule, ContractScope, Meeting, Person, Project, Worklog } from '@/types/pmbook';

function shiftCalendarDays(ymd: string, days: number): string {
  const parsed = parseLocalDate(ymd);
  if (!parsed) return ymd;
  return formatLocalDate(new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate() + days));
}

/** Meeting-specific state, worklog entry, and metadata helpers for the shared inspector drawer. */
export function useMeetingInspector(store: ReturnType<typeof usePmBookStore>) {
  const activeMeeting = computed<Meeting | null>(() => {
    if (store.inspector?.type !== 'meeting') return null;
    return store.meetings.find((meeting) => meeting.id === store.inspector?.id) ?? null;
  });

  const meetingProject = computed<Project | null>(() =>
    activeMeeting.value ? store.getProject(activeMeeting.value.projectId) : null
  );

  const meetingRelatedProjects = computed<Project[]>(() => {
    const meeting = activeMeeting.value;
    if (!meeting) return [];
    return (meeting.relatedProjectIds ?? [])
      .map((pid) => store.getProject(pid))
      .filter((proj): proj is Project => proj !== null);
  });

  const meetingAttendeesList = computed<Person[]>(() =>
    (activeMeeting.value?.attendees ?? []).map((id) => store.getPerson(id))
  );

  const meetingParentSeries = computed<Meeting | null>(() => {
    const seriesId = activeMeeting.value?.seriesId;
    return seriesId ? store.meetings.find((meeting) => meeting.id === seriesId) ?? null : null;
  });

  const meetingSeriesStopped = computed<boolean>(() =>
    Boolean(activeMeeting.value?.cancelledSeries || meetingParentSeries.value?.cancelledSeries)
  );

  const meetingCannotLogReason = computed<string>(() => {
    if (activeMeeting.value?.cancelledOccurrence) return '该会议场次已取消，恢复后可继续填报工时。';
    if (meetingSeriesStopped.value) return '该周期会议系列已停止，恢复系列后可继续填报工时。';
    return '';
  });

  const meetingProjectOptions = computed<Project[]>(() => {
    const pid = activeMeeting.value?.projectId ?? '';
    return store.projects.filter((p) => !p.archived || p.id === pid);
  });

  const meetingWorklogs = computed<Worklog[]>(() => {
    const mtg = activeMeeting.value;
    if (!mtg) return [];
    if (mtg.recurrence) {
      const occIds = new Set(
        store.meetings.filter((entry) => entry.seriesId === mtg.id).map((entry) => entry.id)
      );
      return store.worklogs
        .filter((wl) => wl.meetingId === mtg.id || (wl.meetingId ? occIds.has(wl.meetingId) : false))
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date));
    }
    return store.worklogs
      .filter(
        (wl) =>
          wl.meetingId === mtg.id ||
          (Boolean(mtg.seriesId && mtg.occurrenceDate) &&
            wl.meetingId === mtg.seriesId &&
            wl.meetingOccurrenceDate === mtg.occurrenceDate)
      )
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date));
  });

  const meetingTotalHours = computed<number>(() =>
    meetingWorklogs.value.filter((wl) => !isPlannedWorklog(wl)).reduce((sum, wl) => sum + (wl.hours ?? 0), 0)
  );

  const meetingNextOccurrence = computed<{ key: string; date: string } | null>(() => {
    const mtg = activeMeeting.value;
    if (!mtg?.recurrence || mtg.cancelledSeries) return null;
    const first = mtg.date.slice(0, 10);
    const start = first > store.currentDate ? first : store.currentDate;
    return meetingOccurrences(mtg, start, shiftCalendarDays(start, 366), store.workspaceConfig.holidays)[0] ?? null;
  });

  const meetingOccurrenceChoices = computed<Array<{ key: string; label: string }>>(() => {
    const mtg = activeMeeting.value;
    if (!mtg?.recurrence) return [];
    const anchor = store.currentDate || mtg.date.slice(0, 10);
    const map = new Map<string, string>();
    const generated = meetingOccurrences(
      mtg,
      shiftCalendarDays(anchor, -62),
      shiftCalendarDays(anchor, 62),
      store.workspaceConfig.holidays
    );
    for (const occ of generated) {
      if (occ.cancelled) continue;
      map.set(occ.key, occ.date === occ.key ? occ.key : `${occ.date}（原期次 ${occ.key}）`);
    }
    for (const wl of meetingWorklogs.value) {
      if (wl.meetingOccurrenceDate && !map.has(wl.meetingOccurrenceDate)) {
        map.set(wl.meetingOccurrenceDate, wl.meetingOccurrenceDate);
      }
    }
    return [...map.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, label]) => ({ key, label }));
  });

  const meetingFrequencyLabel = computed<string>(() => {
    const mtg = activeMeeting.value;
    if (!mtg?.recurrence) return '单次会议';
    const freqMap: Record<string, string> = { daily: '每天', weekly: '每周', monthly: '每月' };
    const freq = freqMap[mtg.recurrence.frequency] ?? mtg.recurrence.frequency;
    const holidayLabel = MEETING_HOLIDAY_POLICY_LABELS[mtg.recurrence.holidayPolicy ?? 'none'];
    return mtg.recurrence.until ? `${freq}（至 ${mtg.recurrence.until}）· ${holidayLabel}` : `${freq} · ${holidayLabel}`;
  });

  const availableMeetingContracts = computed<Contract[]>(() => {
    const mtg = activeMeeting.value;
    if (!mtg) return [];
    if (mtg.projectId) {
      return store.contracts.filter((ct) => ct.projectId === mtg.projectId);
    }
    return store.contracts.filter((ct) => {
      const proj = store.getProject(ct.projectId);
      return !proj || !proj.archived;
    });
  });

  const meetingContractSearchGroups = computed<SearchableSelectGroup[]>(() =>
    availableMeetingContracts.value.map((ct) => {
      const flat = flattenHierarchyTree<ContractModule>(
        ct.modules ?? [],
        (m) => (m.code ? `${m.code} ${m.name}` : m.name)
      );
      return {
        label: ct.code ? `${ct.code} · ${ct.name}` : ct.name,
        options: [
          { value: `${ct.id}\u0000`, label: '仅关联合同（未指定功能模块）' },
          ...flat.map((n) => ({
            value: `${ct.id}\u0000${n.node.id}`,
            label: `${'\u00A0\u00A0'.repeat(n.depth)}${n.depth > 0 ? '└ ' : ''}${n.node.code ? `${n.node.code} ` : ''}${n.node.name} (${n.node.scope === 'out' ? '合同外' : '合同内'})`,
            keywords: `${n.node.id} ${n.node.code ?? ''} ${n.node.name} ${n.node.description ?? ''}`,
          })),
        ],
      };
    })
  );

  const meetingTitleDraft = ref('');
  const meetingSummaryDraft = ref('');
  const meetingNoteDraft = ref('');
  const meetingHoursInput = ref('');
  const meetingDateInput = ref(store.currentDate);
  const meetingDateError = ref('');
  const meetingPersonId = ref('U-ME');
  const meetingLogOccurrenceDate = ref('');
  const meetingManualOccurrence = ref(false);
  const meetingContractModuleKey = ref('');
  const meetingContractScope = ref<ContractScope>('in');

  function defaultOccurrenceKeyForMeeting(mtg: Meeting): string {
    if (!mtg.recurrence) return '';
    const choices = meetingOccurrenceChoices.value;
    const recentPastOrToday = choices.find((entry) => entry.key <= store.currentDate);
    return recentPastOrToday?.key ?? choices[0]?.key ?? store.currentDate;
  }

  watch(
    () => activeMeeting.value?.id,
    (id) => {
      const mtg = activeMeeting.value;
      meetingTitleDraft.value = mtg?.title ?? '';
      meetingSummaryDraft.value = mtg?.summary ?? '';
      meetingNoteDraft.value = '';
      meetingHoursInput.value = '';
      meetingDateInput.value = mtg && !mtg.recurrence && mtg.date ? mtg.date.slice(0, 10) : store.currentDate;
      meetingDateError.value = '';
      meetingPersonId.value = 'U-ME';
      meetingManualOccurrence.value = false;
      meetingLogOccurrenceDate.value = id && mtg ? defaultOccurrenceKeyForMeeting(mtg) : '';
      meetingContractModuleKey.value = '';
      meetingContractScope.value = 'in';
    },
    { immediate: true, flush: 'sync' }
  );

  watch(
    () => [activeMeeting.value?.title, activeMeeting.value?.summary] as const,
    ([title, summary]) => {
      if (!activeMeeting.value) return;
      if (title !== undefined) meetingTitleDraft.value = title;
      if (summary !== undefined) meetingSummaryDraft.value = summary;
    }
  );

  function handleMeetingContractModuleChange(val: string): void {
    meetingContractModuleKey.value = val;
    if (!val) return;
    const [, moduleId] = val.split('\u0000');
    if (moduleId) {
      for (const ct of availableMeetingContracts.value) {
        const mod = (ct.modules ?? []).find((entry) => entry.id === moduleId);
        if (mod) {
          meetingContractScope.value = mod.scope;
          return;
        }
      }
    }
  }

  function commitMeetingTitle(): void {
    const mtg = activeMeeting.value;
    if (!mtg) return;
    const next = meetingTitleDraft.value.trim();
    if (!next) {
      meetingTitleDraft.value = mtg.title;
      return;
    }
    if (next !== mtg.title) store.updateMeeting(mtg.id, { title: next });
  }

  function commitMeetingSummary(): void {
    const mtg = activeMeeting.value;
    if (!mtg) return;
    const next = meetingSummaryDraft.value.trim();
    if (next !== (mtg.summary ?? '').trim()) store.updateMeeting(mtg.id, { summary: next });
  }

  function handleMeetingProjectChange(event: Event): void {
    const mtg = activeMeeting.value;
    if (!mtg) return;
    const nextProjectId = (event.target as HTMLSelectElement).value;
    if (nextProjectId === mtg.projectId) return;
    store.updateMeeting(mtg.id, { projectId: nextProjectId });
    meetingContractModuleKey.value = '';
  }

  function handleMeetingDateInput(): void {
    if (meetingDateError.value) meetingDateError.value = '';
  }

  function handleMeetingDateBlur(): void {
    const fallback = activeMeeting.value && !activeMeeting.value.recurrence && activeMeeting.value.date
      ? activeMeeting.value.date.slice(0, 10)
      : store.currentDate;
    const res = validateCalendarDateInput(meetingDateInput.value, fallback);
    if (res.ok) {
      meetingDateInput.value = res.date;
      meetingDateError.value = '';
    } else {
      meetingDateError.value = res.error;
    }
  }

  function submitMeetingWorklog(): void {
    const mtg = activeMeeting.value;
    if (!mtg) return;
    if (getActiveDraftNamespace() !== store.activeWorkspaceNamespace) {
      store.pushToast('工作区正在切换，请等待完成后再提交工时。', 'warn');
      return;
    }
    if (meetingCannotLogReason.value) {
      store.pushToast(meetingCannotLogReason.value, 'warn');
      return;
    }
    const cleanNote = meetingNoteDraft.value.trim();
    const rawHrs = String(meetingHoursInput.value ?? '').trim();
    const parsedHours = rawHrs === '' ? null : Number(rawHrs);
    if (parsedHours !== null && (!Number.isFinite(parsedHours) || parsedHours < 0 || parsedHours > 24)) {
      store.pushToast('工时须留空或填写 0 至 24 之间的数值', 'warn');
      return;
    }
    if (!cleanNote && (parsedHours === null || parsedHours <= 0)) return;
    const fallbackDate = !mtg.recurrence && mtg.date ? mtg.date.slice(0, 10) : store.currentDate;
    const dateCheck = validateCalendarDateInput(meetingDateInput.value, fallbackDate);
    if (!dateCheck.ok) {
      meetingDateError.value = dateCheck.error;
      store.pushToast(dateCheck.error, 'warn');
      return;
    }
    meetingDateInput.value = dateCheck.date;
    meetingDateError.value = '';
    if (mtg.recurrence && !meetingLogOccurrenceDate.value) {
      store.pushToast('请选择周期会议的具体场次', 'warn');
      return;
    }
    let contractExtra: { attributionMode: 'custom'; contractId: string; contractModuleId?: string; contractScope: ContractScope } | undefined;
    if (meetingContractModuleKey.value) {
      const [contractId, contractModuleId] = meetingContractModuleKey.value.split('\u0000');
      const targetContract = availableMeetingContracts.value.find((ct) => ct.id === contractId);
      if (contractId && targetContract) {
        contractExtra = {
          attributionMode: 'custom',
          contractId,
          ...(contractModuleId ? { contractModuleId } : {}),
          contractScope: meetingContractScope.value,
        };
      }
    }
    const effectiveNote = cleanNote || `参加会议：${mtg.title}`;
    const added = store.addWorklog(
      mtg.projectId,
      '',
      parsedHours,
      effectiveNote,
      dateCheck.date,
      meetingPersonId.value || 'U-ME',
      false,
      {
        meetingId: mtg.id,
        ...(mtg.recurrence ? { meetingOccurrenceDate: meetingLogOccurrenceDate.value } : {}),
        ...(contractExtra ?? {}),
      }
    );
    if (!added) return;
    meetingNoteDraft.value = '';
    meetingHoursInput.value = '';
    meetingDateError.value = '';
  }

  return {
    activeMeeting,
    meetingProject,
    meetingRelatedProjects,
    meetingAttendeesList,
    meetingSeriesStopped,
    meetingCannotLogReason,
    meetingProjectOptions,
    meetingWorklogs,
    meetingTotalHours,
    meetingNextOccurrence,
    meetingOccurrenceChoices,
    meetingFrequencyLabel,
    meetingContractSearchGroups,
    meetingTitleDraft,
    meetingSummaryDraft,
    meetingNoteDraft,
    meetingHoursInput,
    meetingDateInput,
    meetingDateError,
    meetingPersonId,
    meetingLogOccurrenceDate,
    meetingManualOccurrence,
    meetingContractModuleKey,
    meetingContractScope,
    handleMeetingContractModuleChange,
    commitMeetingTitle,
    commitMeetingSummary,
    handleMeetingProjectChange,
    handleMeetingDateInput,
    handleMeetingDateBlur,
    submitMeetingWorklog,
  };
}
