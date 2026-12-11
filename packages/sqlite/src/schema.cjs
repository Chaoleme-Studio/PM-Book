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

const BASELINE_SCHEMA = 'workspace_schema_v5';
const { childIdentityDDL } = require('./child-identities.cjs');
const FORWARD_SCHEMA_VERSIONS = Object.freeze(Object.keys(require('./forward-migrations.cjs')));
const baselineVersion = Number(BASELINE_SCHEMA.match(/^workspace_schema_v([1-9]\d*)$/)?.[1]);
for (const [index, version] of FORWARD_SCHEMA_VERSIONS.entries()) {
  if (version !== `workspace_schema_v${baselineVersion + index + 1}`) {
    throw new Error(`数据库向前升级版本顺序无效：${version}`);
  }
}
const CURRENT_SCHEMA = FORWARD_SCHEMA_VERSIONS.at(-1) || BASELINE_SCHEMA;
const schemaMarkers = [BASELINE_SCHEMA, ...FORWARD_SCHEMA_VERSIONS]
  .map((name) => `('${name}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).join(',\n         ');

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

  ${childIdentityDDL}

  ${ensureIfNotExists(worklogsCreateDDL)};

  ${ensureIfNotExists(ancillaryCreateDDL.report_snapshots)};

  ${ensureIfNotExists(ancillaryCreateDDL.notifications)};

  ${ensureIfNotExists(ancillaryCreateDDL.notes)};

  ${ensureIfNotExists(noteMediaDDL)};

  ${ensureIfNotExists(milestonesCreateDDL)};

  ${ensureIfNotExists(ancillaryCreateDDL.risks)};


  ${ensureIfNotExists(FTS_SCHEMA_SQL)}

  INSERT OR IGNORE INTO schema_migrations(name, applied_at)
  VALUES ${schemaMarkers};
`;

module.exports = { WORKSPACE_SCHEMA, BASELINE_SCHEMA, FORWARD_SCHEMA_VERSIONS, CURRENT_SCHEMA };
