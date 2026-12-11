/** Keep failed or interrupted pastes retryable while the application is open. */
export interface PendingNoteMediaPaste {
  namespace: string;
  ownerId: string;
  kind: 'note' | 'report';
  html: string;
  files: File[];
  saved: Record<string, { src: string; name: string }>;
  stageIds: string[];
  range: Range | null;
  running: boolean;
  generation: number;
  staged: boolean;
  durable: boolean;
}

export const pendingNoteMediaPastes = new Map<string, PendingNoteMediaPaste>();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if ([...pendingNoteMediaPastes.values()].some((job) => !job.durable)) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

export function pendingNoteMediaKey(namespace: string, kind: 'note' | 'report', ownerId: string): string {
  return `${namespace}::${kind}::${ownerId}`;
}
