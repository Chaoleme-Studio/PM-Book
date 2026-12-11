'use strict';

const { orderedReferenceRepository } = require('./ordered-reference-repository.cjs');

const repository = orderedReferenceRepository({
  tableName: 'milestones',
  label: '里程碑',
  textFields: [
    'sampleFixtureKey', 'projectId', 'contractId', 'contractModuleId', 'phase', 'title', 'targetDate',
    'completedDate', 'status', 'ownerId', 'deliverables', 'note', 'createdBy', 'updatedBy', 'source',
  ],
  relation: { property: 'fileIds', table: 'milestone_files', ownerColumn: 'milestone_id', targetColumn: 'file_id' },
  indexes: `
CREATE INDEX idx_milestones_project_date ON milestones(project_id,target_date);
CREATE INDEX idx_milestones_contract_module_date ON milestones(contract_id,contract_module_id,target_date);
CREATE INDEX idx_milestones_owner ON milestones(owner_id,target_date);
CREATE INDEX idx_milestone_files_file ON milestone_files(file_id,milestone_id);`,
});

module.exports = {
  milestonesTable: repository.table,
  milestonesCreateDDL: repository.createDDL,
  milestonesTableState: repository.tableState,
  readMilestones: repository.read,
  upsertMilestone: repository.upsert,
  deleteMilestone: repository.remove,
  canonicalizeMilestone: repository.canonicalize,
};
