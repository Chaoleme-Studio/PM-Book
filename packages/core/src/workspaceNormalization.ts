import type { Contract, WorkItem } from './types/pmbook.ts';

/** Apply defaults used by the current work-item model without changing its input. */
export function normalizeWorkItem(raw: WorkItem): WorkItem {
  if (raw.type !== '需求' && raw.type !== '任务') throw new Error(`不支持的事项类型：${String(raw.type)}`);
  if (raw.attributionMode != null && raw.attributionMode !== 'inherit' && raw.attributionMode !== 'unassigned' && raw.attributionMode !== 'custom') {
    throw new Error('事项归属方式无效。');
  }
  const rawScope: unknown = raw.contractScope;
  if (rawScope != null && rawScope !== '' && rawScope !== 'in' && rawScope !== 'out') {
    throw new Error('事项合同范围无效。');
  }
  if (raw.riskFlag !== undefined && typeof raw.riskFlag !== 'boolean') throw new Error('事项风险标识无效。');
  for (const key of ['relatedProjectIds', 'participantIds', 'assignments', 'linkedItemIds', 'sources', 'actions', 'activities', 'fileIds', 'recurringCompletions'] as const) {
    if (raw[key] != null && !Array.isArray(raw[key])) throw new Error(`事项 ${key} 不是数组。`);
  }
  const attributionMode =
    raw.attributionMode === 'inherit' || raw.attributionMode === 'unassigned' || raw.attributionMode === 'custom'
      ? raw.attributionMode
      : undefined;
  const contractScope = raw.contractScope === 'in' || raw.contractScope === 'out' ? raw.contractScope : undefined;
  const rest = { ...raw };
  delete rest.contractScope;
  delete rest.attributionMode;
  return {
    ...rest,
    parentId: raw.parentId ?? null,
    dueDate: raw.dueDate ?? '',
    ...(attributionMode ? { attributionMode } : {}),
    contractId: raw.contractId ?? '',
    contractModuleId: raw.contractModuleId ?? '',
    ...(contractScope ? { contractScope } : {}),
    riskFlag: raw.riskFlag ?? false,
    contractRef: raw.contractRef ?? null,
    relatedProjectIds: Array.isArray(raw.relatedProjectIds) ? raw.relatedProjectIds : [],
    participantIds: Array.isArray(raw.participantIds) ? raw.participantIds : [],
    assignments: Array.isArray(raw.assignments) ? raw.assignments : [],
    linkedItemIds: Array.isArray(raw.linkedItemIds) ? raw.linkedItemIds : [],
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    actions: Array.isArray(raw.actions) ? raw.actions : [],
    activities: Array.isArray(raw.activities) ? raw.activities : [],
    fileIds: Array.isArray(raw.fileIds) ? raw.fileIds : [],
    recurringCompletions: Array.isArray(raw.recurringCompletions) ? raw.recurringCompletions : [],
  };
}

/** Normalize fields that belong to the current nested contract representation. */
export function normalizeContract(raw: Contract): Contract {
  for (const key of ['modules', 'clauses', 'installments'] as const) {
    if (raw[key] != null && !Array.isArray(raw[key])) throw new Error(`合同 ${key} 不是数组。`);
  }
  return {
    ...raw,
    modules: Array.isArray(raw.modules)
      ? raw.modules.map((m) => {
          if (m.contractId !== raw.id) throw new Error(`合同功能模块 ${m.id} 的合同归属不一致。`);
          if (typeof m.code !== 'string' || typeof m.name !== 'string' || (m.scope !== 'in' && m.scope !== 'out')) {
            throw new Error(`合同功能模块 ${m.id} 的字段无效。`);
          }
          if (m.codeSource !== undefined && m.codeSource !== 'explicit' && m.codeSource !== 'auto') {
            throw new Error(`合同功能模块 ${m.id} 的编码来源无效。`);
          }
          return {
            ...m,
            parentId: m.parentId ?? null,
            code: m.code.trim(),
            name: m.name.trim(),
          };
        })
      : [],
    clauses: Array.isArray(raw.clauses) ? raw.clauses : [],
    installments: Array.isArray(raw.installments) ? raw.installments : [],
  };
}
