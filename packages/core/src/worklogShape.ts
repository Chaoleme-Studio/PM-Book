/** Persisted worklog fields shared by IPC, CLI and the SQLite repository. */
export const worklogCoreStrings = ['date', 'personId', 'projectId', 'itemId', 'note'] as const;
export const worklogOptionalStrings = [
  'sampleFixtureKey', 'recorderId', 'itemTitle', 'recurringOccurrenceDate',
  'meetingId', 'meetingOccurrenceDate', 'meetingActualDate', 'meetingTitle',
  'contractId', 'contractModuleId', 'contractScope', 'workCategory', 'entryType',
  'createdBy', 'updatedBy', 'source',
] as const;
const allowedFields = new Set<string>([
  'id', ...worklogCoreStrings, ...worklogOptionalStrings, 'hours', 'attributionMode', 'syncToItemProgress',
]);

export function validateWorklogShape(worklog: unknown, expectedId: unknown): asserts worklog is Record<string, unknown> & { id: string } {
  if (!worklog || typeof worklog !== 'object' || Array.isArray(worklog)) {
    throw new Error('工作记录不是对象，无法安全保存。');
  }
  const record = worklog as Record<string, unknown>;
  if (typeof expectedId !== 'string' || !expectedId || record.id !== expectedId) {
    throw new Error('工作记录 ID 缺失或与数据库主键不一致，无法安全保存。');
  }
  for (const key of Object.keys(record)) {
    if (!allowedFields.has(key) && record[key] !== undefined) {
      throw new Error(`工作记录 ${expectedId} 包含尚未映射的字段 ${key}，已保留原始数据库。`);
    }
  }
  for (const key of [...worklogCoreStrings, ...worklogOptionalStrings]) {
    if (record[key] !== undefined && typeof record[key] !== 'string') {
      throw new Error(`工作记录 ${expectedId} 的 ${key} 不是字符串。`);
    }
  }
  if (record.hours !== undefined && record.hours !== null &&
      (typeof record.hours !== 'number' || !Number.isFinite(record.hours))) {
    throw new Error(`工作记录 ${expectedId} 的工时无效。`);
  }
  if (record.attributionMode !== undefined && !['inherit', 'custom', 'unassigned'].includes(record.attributionMode as string)) {
    throw new Error(`工作记录 ${expectedId} 的归属方式无效。`);
  }
  if (record.attributionMode === undefined && record.contractModuleId) {
    throw new Error(`工作记录 ${expectedId} 的合同模块缺少明确归属方式。`);
  }
  if (record.syncToItemProgress !== undefined && typeof record.syncToItemProgress !== 'boolean') {
    throw new Error(`工作记录 ${expectedId} 的同步选项不是布尔值。`);
  }
}
