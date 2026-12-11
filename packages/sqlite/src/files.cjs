'use strict';

const { orderedReferenceRepository } = require('./ordered-reference-repository.cjs');

const repository = orderedReferenceRepository({
  tableName: 'files',
  label: '本地文件索引',
  textFields: [
    'projectId', 'folder', 'relativePath', 'name', 'size', 'sha256Prefix', 'updatedAt', 'ext', 'status',
    'acceptanceCode', 'activityId', 'workItemDir', 'absolutePath', 'expectedPath', 'detectedCandidate', 'preview',
  ],
  numberFields: ['sizeBytes', 'mtimeMs'],
  boolFields: ['isImage'],
  relation: { property: 'linkedItems', table: 'file_linked_items', ownerColumn: 'file_id', targetColumn: 'item_id' },
  indexes: `
CREATE INDEX idx_files_project_folder ON files(project_id,folder,sort_order);
CREATE INDEX idx_files_project_status ON files(project_id,status);
CREATE INDEX idx_files_absolute_path ON files(absolute_path);
CREATE INDEX idx_files_relative_path ON files(project_id,relative_path);
CREATE INDEX idx_file_linked_item ON file_linked_items(item_id,file_id);`,
});

module.exports = {
  filesTable: repository.table,
  filesCreateDDL: repository.createDDL,
  filesTableState: repository.tableState,
  readFiles: repository.read,
  upsertFile: repository.upsert,
  deleteFileReference: repository.remove,
  canonicalizeFile: repository.canonicalize,
};
