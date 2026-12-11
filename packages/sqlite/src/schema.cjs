'use strict';

const { peopleDDL, tagsDDL, peopleIndexesDDL } = require('./people.cjs');
const { projectsDDL, projectMembersDDL, projectIndexesDDL } = require('./projects.cjs');
const { worklogsCreateDDL } = require('./worklogs.cjs');
const { workItemsCreateDDL } = require('./work-items.cjs');
const { meetingsCreateDDL } = require('./meetings.cjs');
const { contractsDDL, contractRelationsDDL, contractIndexesDDL } = require('./relational-contracts.cjs');
const { filesCreateDDL } = require('./files.cjs');
const { milestonesCreateDDL } = require('./milestones.cjs');
const { ancillaryCreateDDL } = require('./relational-ancillary.cjs');
const { FTS_SCHEMA_SQL } = require('./search-fts.cjs');
const { noteMediaDDL } = require('./note-media.cjs');

const CURRENT_SCHEMA = 'workspace_schema_v2';

function ensureIfNotExists(ddl) {
  return ddl
    .replace(/\bCREATE\s+UNIQUE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/gi, 'CREATE UNIQUE INDEX IF NOT EXISTS ')
    .replace(/\bCREATE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/gi, 'CREATE INDEX IF NOT EXISTS ')
    .replace(/\bCREATE\s+VIRTUAL\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/gi, 'CREATE VIRTUAL TABLE IF NOT EXISTS ')
    .replace(/\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/gi, 'CREATE TABLE IF NOT EXISTS ');
}

const WORKSPACE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT NOT NULL PRIMARY KEY,
    applied_at TEXT NOT NULL
  );

  ${ensureIfNotExists(projectsDDL)};
  ${ensureIfNotExists(projectMembersDDL)};
  ${ensureIfNotExists(projectIndexesDDL)};

  ${ensureIfNotExists(peopleDDL)};
  ${ensureIfNotExists(tagsDDL)};
  ${ensureIfNotExists(peopleIndexesDDL)};

  ${ensureIfNotExists(workItemsCreateDDL)};

  ${ensureIfNotExists(ancillaryCreateDDL.signals)};

  ${ensureIfNotExists(meetingsCreateDDL)};

  ${ensureIfNotExists(filesCreateDDL)};

  ${ensureIfNotExists(contractsDDL)};
  ${ensureIfNotExists(contractRelationsDDL)}
  ${ensureIfNotExists(contractIndexesDDL)}

  ${ensureIfNotExists(worklogsCreateDDL)};

  ${ensureIfNotExists(ancillaryCreateDDL.report_snapshots)};

  ${ensureIfNotExists(ancillaryCreateDDL.notifications)};

  ${ensureIfNotExists(ancillaryCreateDDL.notes)};

  ${ensureIfNotExists(noteMediaDDL)};

  ${ensureIfNotExists(milestonesCreateDDL)};

  ${ensureIfNotExists(ancillaryCreateDDL.risks)};


  ${ensureIfNotExists(FTS_SCHEMA_SQL)}

  INSERT OR IGNORE INTO schema_migrations(name, applied_at)
  VALUES ('${CURRENT_SCHEMA}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
`;

module.exports = { WORKSPACE_SCHEMA, CURRENT_SCHEMA };
