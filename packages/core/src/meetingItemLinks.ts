import type { Meeting, MeetingCandidate, WorkItem } from './types/pmbook.ts';
import { isRecurringTaskEnded } from './recurringTasks.ts';

export type MeetingItemLinkKind = 'manual' | 'source' | 'action';

export interface MeetingItemLinkEvidence {
  itemId: string;
  meetingId: string;
  kind: MeetingItemLinkKind;
}

export interface LinkedMeeting {
  /** Stable across rescheduling of a materialised recurring occurrence. */
  key: string;
  meeting: Meeting;
  evidence: MeetingItemLinkEvidence[];
}

/** A cross-project meeting belongs to its primary and explicitly related projects. */
export function meetingBelongsToProject(
  meeting: Pick<Meeting, 'projectId' | 'relatedProjectIds'>,
  projectId: string | null | undefined
): boolean {
  return !projectId || projectId === 'ALL' || projectId === 'all' ||
    meeting.projectId === projectId || (meeting.relatedProjectIds ?? []).includes(projectId);
}

/** Shared definition used by the desktop meeting list and the CLI. */
export function isMeetingCandidateUnresolved(
  candidate: Pick<MeetingCandidate, 'confirmed' | 'targetItemId' | 'deletedTargetItemTitle'>,
  linkedItem: Pick<WorkItem, 'id' | 'status' | 'recurrence'> | undefined,
  asOf: string
): boolean {
  if (!candidate.confirmed && !candidate.targetItemId && candidate.deletedTargetItemTitle) return false;
  if (!candidate.confirmed || !candidate.targetItemId || !linkedItem || linkedItem.id !== candidate.targetItemId) return true;
  if (linkedItem.recurrence) return !isRecurringTaskEnded(linkedItem.recurrence, asOf);
  return linkedItem.status !== '已完成' && linkedItem.status !== '已终止';
}

/** A series record can also contain the first occurrence's own meeting details. */
export function meetingOccurrenceKey(meeting: Meeting): string {
  const seriesId = meeting.seriesId || (meeting.recurrence ? meeting.id : '');
  const original = meeting.occurrenceDate || (meeting.recurrence ? String(meeting.date || '').slice(0, 10) : '');
  return seriesId && original ? JSON.stringify([seriesId, original]) : JSON.stringify([meeting.id]);
}

/** Includes the item itself and, when requested, every descendant without looping on corrupt data. */
export function meetingItemScope(items: readonly WorkItem[], rootId: string, includeChildren: boolean): Set<string> {
  const ids = new Set<string>();
  if (!rootId || !items.some((item) => item.id === rootId)) return ids;
  ids.add(rootId);
  if (!includeChildren) return ids;
  const children = new Map<string, string[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const existing = children.get(item.parentId) ?? [];
    existing.push(item.id);
    children.set(item.parentId, existing);
  }
  const queue = [rootId];
  for (let i = 0; i < queue.length; i += 1) {
    for (const child of children.get(queue[i]) ?? []) {
      if (ids.has(child)) continue;
      ids.add(child);
      queue.push(child);
    }
  }
  return ids;
}

/**
 * Combine explicit meeting links, quoted meeting sources and confirmed actions.
 * Notes linked separately to both objects do not imply an association.
 */
export function linkedMeetingsForItems(
  meetings: readonly Meeting[], items: readonly WorkItem[], selectedItemIds?: ReadonlySet<string>
): LinkedMeeting[] {
  const itemIds = selectedItemIds ?? new Set(items.map((item) => item.id));
  const existingIds = new Set(items.map((item) => item.id));
  const meetingsById = new Map(meetings.map((meeting) => [meeting.id, meeting]));
  const grouped = new Map<string, LinkedMeeting>();
  for (const meeting of meetings) {
    const key = meetingOccurrenceKey(meeting);
    const previous = grouped.get(key);
    // Prefer the concrete occurrence over the template for the first date.
    if (!previous) grouped.set(key, { key, meeting, evidence: [] });
    else if (meeting.seriesId && !previous.meeting.seriesId) previous.meeting = meeting;
  }
  const add = (meeting: Meeting | undefined, itemId: string, kind: MeetingItemLinkKind): void => {
    if (!meeting || !itemIds.has(itemId) || !existingIds.has(itemId)) return;
    const group = grouped.get(meetingOccurrenceKey(meeting));
    if (!group || group.evidence.some((entry) => entry.itemId === itemId && entry.meetingId === meeting.id && entry.kind === kind)) return;
    group.evidence.push({ itemId, meetingId: meeting.id, kind });
  };
  for (const item of items) {
    if (!itemIds.has(item.id)) continue;
    for (const source of item.sources ?? []) {
      if (source.type === '会议关联' || source.type === '会议原文') {
        add(meetingsById.get(source.refId), item.id, source.type === '会议关联' ? 'manual' : 'source');
      }
    }
  }
  for (const meeting of meetings) {
    for (const candidate of meeting.candidates ?? []) {
      if (candidate.confirmed && candidate.targetItemId) add(meeting, candidate.targetItemId, 'action');
    }
  }
  return [...grouped.values()].filter((group) => group.evidence.length > 0)
    .sort((a, b) => String(b.meeting.date || '').localeCompare(String(a.meeting.date || '')) || a.key.localeCompare(b.key));
}
