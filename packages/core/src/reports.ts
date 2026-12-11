import type { FreeNote, ReportSnapshot } from './types/pmbook.ts';

export type ReportKind = NonNullable<ReportSnapshot['reportKind']>;
export type ReportProjectAssignmentKind = 'explicit' | 'source' | 'unspecified';

/** Resolve old source evidence without treating it as a user-selected project. */
export function resolveReportProjectAssignment(report: ReportSnapshot): {
  projectId: string;
  sourceProjectId: string;
  projectAssignment: ReportProjectAssignmentKind;
} {
  // Presence is intentional: an empty value means the user explicitly cleared it.
  if (Object.prototype.hasOwnProperty.call(report, 'reportProjectId')) {
    return {
      projectId: typeof report.reportProjectId === 'string' ? report.reportProjectId : '',
      sourceProjectId: '',
      projectAssignment: 'explicit',
    };
  }
  const candidates = new Set<string>();
  const projectRefs = report.referenceIds?.projectIds;
  if (projectRefs !== undefined) {
    if (!Array.isArray(projectRefs) || projectRefs.some((id) => typeof id !== 'string' || !id.trim())) {
      return { projectId: '', sourceProjectId: '', projectAssignment: 'unspecified' };
    }
    projectRefs.forEach((id) => candidates.add(id.trim()));
  }
  if (report.entries !== undefined) {
    if (!Array.isArray(report.entries) || report.entries.some((entry) => !entry || typeof entry.projectId !== 'string' || !entry.projectId.trim())) {
      return { projectId: '', sourceProjectId: '', projectAssignment: 'unspecified' };
    }
    report.entries.forEach((entry) => candidates.add(entry.projectId.trim()));
  }
  const sourceProjectId = candidates.size === 1 ? [...candidates][0] : '';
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

/** CLI historically accepted non-string input through String conversion. */
export function cliReportTextToHtml(text: unknown): string {
  return reportTextToHtml(String(text ?? ''));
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
