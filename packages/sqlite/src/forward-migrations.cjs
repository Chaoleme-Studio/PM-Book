'use strict';

// Add only migrations from the current schema baseline to later versions.
module.exports = Object.freeze({
  workspace_schema_v6(db) {
    const columns = db.prepare("PRAGMA table_info('meetings')").all();
    if (!columns.some((column) => column.name === 'recurrence_holiday_policy')) {
      db.exec('ALTER TABLE meetings ADD COLUMN recurrence_holiday_policy TEXT');
    }
  },
  workspace_schema_v7(db) {
    const columns = db.prepare("PRAGMA table_info('notes')").all();
    if (!columns.some((column) => column.name === 'note_scope')) {
      db.exec('ALTER TABLE notes ADD COLUMN note_scope TEXT');
    }
  },
});
