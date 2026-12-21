import type { FreeNote, ReportSnapshot } from './types/pmbook.ts';

export type ReportKind = NonNullable<ReportSnapshot['reportKind']>;
export type ReportProjectAssignmentKind = 'explicit' | 'source' | 'unspecified';

/** Notes created inside meetings belong to Meetings & Reports rather than Free Notes. */
export function isMeetingScopedNote(note: Pick<FreeNote, 'noteScope' | 'linkedMeetingIds'>): boolean {
  if (note.noteScope === 'free') return false;
  if (note.noteScope === 'meeting') return true;
  return (note.linkedMeetingIds?.length ?? 0) > 0;
}

/** Determine a snapshot's source project when it is first created. */
export function deriveReportSourceProject(report: Pick<ReportSnapshot, 'referenceIds' | 'entries'>): string {
  const candidates = new Set<string>();
  const projectRefs = report.referenceIds?.projectIds;
  if (projectRefs !== undefined) {
    if (!Array.isArray(projectRefs) || projectRefs.some((id) => typeof id !== 'string' || !id.trim())) {
      return '';
    }
    projectRefs.forEach((id) => candidates.add(id.trim()));
  }
  if (report.entries !== undefined) {
    if (!Array.isArray(report.entries) || report.entries.some((entry) => !entry || typeof entry.projectId !== 'string' || !entry.projectId.trim())) {
      return '';
    }
    report.entries.forEach((entry) => candidates.add(entry.projectId.trim()));
  }
  return candidates.size === 1 ? [...candidates][0] : '';
}

/** Use the stored assignment; an explicit empty value means the user cleared it. */
export function resolveReportProjectAssignment(report: ReportSnapshot): {
  projectId: string;
  sourceProjectId: string;
  projectAssignment: ReportProjectAssignmentKind;
} {
  if (Object.prototype.hasOwnProperty.call(report, 'reportProjectId')) {
    return { projectId: report.reportProjectId || '', sourceProjectId: '', projectAssignment: 'explicit' };
  }
  const sourceProjectId = report.reportSourceProjectId || '';
  return { projectId: '', sourceProjectId, projectAssignment: sourceProjectId ? 'source' : 'unspecified' };
}

/** The desktop API keeps its established two-field return shape. */
export function reportProjectAssignment(report: ReportSnapshot): { projectId: string; sourceProjectId: string } {
  const { projectId, sourceProjectId } = resolveReportProjectAssignment(report);
  return { projectId, sourceProjectId };
}

/** Keep Markdown as text: the original is retained on the snapshot, without interpreting HTML. */
export function reportTextToHtml(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return escaped ? `<p>${escaped.replace(/\r\n|\r|\n/g, '<br>')}</p>` : '';
}

export function reportAsNote(report: ReportSnapshot): FreeNote {
  const assignment = reportProjectAssignment(report);
  return {
    id: report.id,
    title: report.reportTitle ?? report.period,
    projectId: assignment.projectId || assignment.sourceProjectId,
    tags: report.reportTags ?? [],
    contentHtml: report.reportContentHtml ?? reportTextToHtml(report.markdown || report.summary || ''),
    pinned: report.reportPinned ?? false,
    createdAt: report.createdAt,
    updatedAt: report.reportUpdatedAt ?? report.createdAt,
  };
}

export function reportKind(report: ReportSnapshot): ReportKind {
  return report.reportKind ?? report.kind ?? 'weekly';
}

export const reportKindLabels: Record<ReportKind, string> = {
  daily: '日报',
  weekly: '周报',
  monthly: '月报',
  other: '其他报告',
};
