'use strict';

// Each mutable child is identified inside its owning collection, not by its
// display text or array position. Recurring completions use occurrence date.
const childIdentities = [
  { table: 'work_item_sources', owner: ['item_id'], id: 'source_id' },
  { table: 'work_item_actions', owner: ['item_id'], id: 'action_id' },
  { table: 'work_item_assignments', owner: ['item_id'], id: 'assignment_id' },
  { table: 'work_item_recurring_completions', owner: ['item_id'], id: 'completion_id' },
  { table: 'contract_clauses', owner: ['contract_id'], id: 'clause_id' },
  { table: 'contract_teams', owner: ['contract_id'], id: 'team_id' },
  { table: 'contract_installments', owner: ['contract_id'], id: 'installment_id' },
  { table: 'contract_attachments', owner: ['contract_id'], id: 'attachment_id' },
  { table: 'installment_conditions', owner: ['contract_id', 'installment_position'], id: 'condition_id' },
  { table: 'installment_materials', owner: ['contract_id', 'installment_position', 'kind'], id: 'material_id' },
  { table: 'installment_payments', owner: ['contract_id', 'installment_position'], id: 'payment_id' },
  { table: 'installment_attachments', owner: ['contract_id', 'installment_position'], id: 'attachment_id' },
  { table: 'meeting_candidates', owner: ['meeting_id'], id: 'candidate_id' },
  { table: 'meeting_media', owner: ['meeting_id'], id: 'media_id' },
  { table: 'meeting_chapters', owner: ['meeting_id'], id: 'chapter_id' },
];

const naturalIdentities = [
  { table: 'project_members', owner: ['project_id'], id: 'person_id' },
  { table: 'work_item_recurring_completions', owner: ['item_id'], id: 'occurrence_date' },
];

const allIdentities = [...childIdentities, ...naturalIdentities];
const childIdentityDDL = allIdentities.map(({ table, owner, id }) => {
  const suffix = `${table}_${id}`;
  return `CREATE UNIQUE INDEX IF NOT EXISTS uidx_${suffix} ON ${table}(${[...owner, id].join(',')});
CREATE TRIGGER IF NOT EXISTS ${suffix}_insert_guard BEFORE INSERT ON ${table}
WHEN NEW.${id} IS NULL OR length(trim(NEW.${id}))=0
BEGIN SELECT RAISE(ABORT, '子记录缺少稳定身份'); END;
CREATE TRIGGER IF NOT EXISTS ${suffix}_update_guard BEFORE UPDATE OF ${id} ON ${table}
WHEN NEW.${id} IS NULL OR length(trim(NEW.${id}))=0
BEGIN SELECT RAISE(ABORT, '子记录缺少稳定身份'); END;`;
}).join('\n');

module.exports = { childIdentities, allIdentities, childIdentityDDL };
