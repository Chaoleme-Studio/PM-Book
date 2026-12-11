/** Local-only storage for the development browser preview; desktop builds require SQLite. */
export const previewWorkspaceStorage = import.meta.env?.PROD ? null : {
  key(sampleMode: boolean): string {
    return sampleMode ? 'pmbook_preview_sample_workspace' : 'pmbook_preview_workspace';
  },
  get(sampleMode: boolean): string | null {
    return localStorage.getItem(this.key(sampleMode));
  },
  set(sampleMode: boolean, value: string): void {
    localStorage.setItem(this.key(sampleMode), value);
  },
  remove(sampleMode: boolean): void {
    localStorage.removeItem(this.key(sampleMode));
  },
};
