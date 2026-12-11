'use strict';

const FTS_SCHEMA_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS workspace_fts USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61'
);`;

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('table', 'view') AND name = ?").get(name));
}

function stripHtml(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ').trim();
}

function joinParts(parts) {
  return parts.map((part) => (part == null ? '' : String(part).trim())).filter(Boolean).join(' ');
}

function withTransaction(db, callback) {
  if (db.isTransaction) return callback();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try { db.exec('ROLLBACK'); } catch { /* preserve original */ }
    }
    throw error;
  }
}

// Both a full rebuild and a single-record refresh use the same document
// definition, so additions to searchable fields cannot drift between paths.
function documentDefinitions(db) {
  const child = (table, owner, columns) => tableExists(db, table)
    ? `(SELECT GROUP_CONCAT(${columns.map((col) => `COALESCE(${col}, '')`).join(" || ' ' || ")}, ' ') FROM ${table} WHERE ${owner} = t.id)`
    : "''";
  return {
    work_items: {
      type: 'work_item',
      select: `SELECT t.id, t.project_id, t.title, t.summary, t.next_action, t.waiting_on,
        t.risk_note, t.termination_reason, t.type, t.status, t.recurrence_frequency,
        ${child('work_item_activities', 'item_id', ['actor', 'text'])} AS activities,
        ${child('work_item_sources', 'item_id', ['label', 'quote', 'ref_id'])} AS sources FROM work_items t`,
      body: (r) => [r.id, r.summary, r.next_action, r.waiting_on, r.risk_note, r.termination_reason,
        r.type, r.recurrence_frequency ? '周期任务' : r.status, r.activities, r.sources],
    },
    meetings: {
      type: 'meeting',
      select: `SELECT t.id, t.project_id, t.title, t.summary, t.transcript_snippet, t.location,
        ${child('meeting_chapters', 'meeting_id', ['title', 'summary'])} AS chapters,
        ${child('meeting_notes', 'meeting_id', ['content_html'])} AS notes,
        ${child('meeting_candidates', 'meeting_id', ['text', 'deleted_target_item_title'])} AS candidates FROM meetings t`,
      body: (r) => [r.id, r.summary, r.transcript_snippet, r.location, r.chapters, stripHtml(r.notes), r.candidates],
    },
    notes: {
      type: 'note',
      select: `SELECT t.id, t.project_id, t.title, t.content_html,
        ${child('note_tags', 'note_id', ['tag'])} AS tags FROM notes t`,
      body: (r) => [r.id, stripHtml(r.content_html), r.tags],
    },
    signals: {
      type: 'signal',
      select: 'SELECT t.id, t.project_id, t.raw, t.source_hint, t.ai_suggestion FROM signals t',
      title: (r) => String(r.source_hint || r.raw || r.id).trim().slice(0, 120),
      body: (r) => [r.id, r.raw, r.source_hint, r.ai_suggestion],
    },
    contracts: {
      type: 'contract',
      select: `SELECT t.id, t.project_id, t.name, t.code, t.vendor, t.version, t.direction,
        ${child('contract_modules', 'contract_id', ['module_id', 'code', 'name', 'description'])} AS modules,
        ${child('contract_clauses', 'contract_id', ['clause_no', 'title'])} AS clauses,
        ${child('contract_installments', 'contract_id', ['name', 'team_name'])} AS installments FROM contracts t`,
      title: (r) => r.name || r.code || r.id,
      body: (r) => [r.id, r.code, r.vendor, r.version, r.direction, r.modules, r.clauses, r.installments],
    },
    files: {
      type: 'file',
      select: 'SELECT t.id, t.project_id, t.name, t.folder, t.relative_path, t.preview, t.acceptance_code FROM files t',
      title: (r) => r.name || r.relative_path || r.id,
      body: (r) => [r.id, r.folder, r.relative_path, r.preview, r.acceptance_code],
    },
    milestones: {
      type: 'milestone',
      select: 'SELECT t.id, t.project_id, t.title, t.phase, t.deliverables, t.note, t.target_date FROM milestones t',
      body: (r) => [r.id, r.phase, r.deliverables, r.note, r.target_date],
    },
    risks: {
      type: 'risk',
      select: 'SELECT t.id, t.project_id, t.title, t.kind, t.mitigation, t.level, t.status FROM risks t',
      body: (r) => [r.id, r.kind, r.mitigation, r.level, r.status],
    },
  };
}

function documentValues(definition, row) {
  return [definition.type, row.id, row.project_id ?? '',
    definition.title ? definition.title(row) : row.title ?? '', joinParts(definition.body(row))];
}

function insertDocument(insert, definition, row) {
  insert.run(...documentValues(definition, row));
}

function rebuildWorkspaceFts(db) {
  return withTransaction(db, () => {
    db.exec(FTS_SCHEMA_SQL);
    db.exec('DELETE FROM workspace_fts');
    const insert = db.prepare('INSERT INTO workspace_fts(entity_type, entity_id, project_id, title, body) VALUES (?, ?, ?, ?, ?)');
    let indexedCount = 0;
    for (const [table, definition] of Object.entries(documentDefinitions(db))) {
      if (!tableExists(db, table)) continue;
      for (const row of db.prepare(definition.select).all()) {
        insertDocument(insert, definition, row);
        indexedCount++;
      }
    }
    return { indexedCount };
  });
}

// Must share the caller's write transaction: any indexing error rolls the
// business update and index changes back together.
function syncWorkspaceFts(db, changes) {
  if (!db.isTransaction) throw new Error('全文索引更新必须在业务写入事务内执行。');
  if (!tableExists(db, 'workspace_fts')) throw new Error('全文索引未初始化。');
  const definitions = documentDefinitions(db);
  const lookup = db.prepare('SELECT project_id, title, body FROM workspace_fts WHERE entity_type = ? AND entity_id = ?');
  const remove = db.prepare('DELETE FROM workspace_fts WHERE entity_type = ? AND entity_id = ?');
  const insert = db.prepare('INSERT INTO workspace_fts(entity_type, entity_id, project_id, title, body) VALUES (?, ?, ?, ?, ?)');
  let indexedCount = 0;
  for (const [table, ids] of Object.entries(changes || {})) {
    const definition = definitions[table];
    if (!definition || !Array.isArray(ids) || !ids.length) continue;
    const get = tableExists(db, table) ? db.prepare(`${definition.select} WHERE t.id = ?`) : null;
    for (const id of new Set(ids)) {
      if (typeof id !== 'string' || !id) continue;
      const row = get?.get(id);
      const existing = lookup.all(definition.type, id);
      const next = row ? documentValues(definition, row) : null;
      if (!row && !existing.length) continue;
      if (next && existing.length === 1 && existing[0].project_id === next[2] &&
          existing[0].title === next[3] && existing[0].body === next[4]) continue;
      remove.run(definition.type, id);
      if (row) {
        insert.run(...next);
        indexedCount++;
      }
    }
  }
  return { indexedCount };
}

function escapeLike(term) {
  return term.replace(/[\\%_]/g, '\\$&');
}

function buildExcerpt(text, term) {
  const source = String(text || '').trim();
  if (!source) return '';
  const matchIndex = source.toLowerCase().indexOf(term.toLowerCase());
  if (matchIndex === -1) return source.length > 140 ? `${source.slice(0, 140)}...` : source;
  const start = Math.max(0, matchIndex - 36);
  const end = Math.min(source.length, matchIndex + 104);
  return `${start > 0 ? '...' : ''}${source.slice(start, end)}${end < source.length ? '...' : ''}`;
}

function searchWorkspaceFts(db, rawQuery, options = {}) {
  if (typeof rawQuery !== 'string') return [];
  const trimmed = rawQuery.trim();
  if (!trimmed || !tableExists(db, 'workspace_fts')) return [];
  if (trimmed.length > 512) throw new Error('搜索内容不能超过 512 个字符。');
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.min(Math.floor(Number(options.limit)), 500) : 50;
  const filters = [];
  const filterParams = [];
  if (options.projectId) {
    const related = [];
    if (tableExists(db, 'work_item_related_projects')) related.push("(entity_type = 'work_item' AND EXISTS (SELECT 1 FROM work_item_related_projects rp WHERE rp.item_id = workspace_fts.entity_id AND rp.project_id = ?))");
    if (tableExists(db, 'meeting_related_projects')) related.push("(entity_type = 'meeting' AND EXISTS (SELECT 1 FROM meeting_related_projects rp WHERE rp.meeting_id = workspace_fts.entity_id AND rp.project_id = ?))");
    filters.push(`(project_id = ?${related.map((s) => ` OR ${s}`).join('')})`);
    filterParams.push(options.projectId, ...related.map(() => options.projectId));
  }
  if (Array.isArray(options.entityTypes)) {
    const allowed = new Set(['work_item', 'meeting', 'note', 'signal', 'contract', 'file', 'milestone', 'risk']);
    const types = [...new Set(options.entityTypes.filter((value) => allowed.has(value)))];
    if (!types.length) return [];
    filters.push(`entity_type IN (${types.map(() => '?').join(', ')})`);
    filterParams.push(...types);
  }
  const filterClause = filters.length ? ` AND ${filters.join(' AND ')}` : '';
  const pattern = `%${escapeLike(trimmed)}%`;
  const exactClause = "(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')";
  const results = [];
  const seen = new Set();
  const add = (row) => {
    const key = `${row.entity_type}\0${row.entity_id}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ entityType: row.entity_type, entityId: row.entity_id,
      projectId: row.project_id ?? '', title: row.title ?? '',
      snippet: row.snippet ?? buildExcerpt(row.body || row.title, trimmed) });
  };
  const tokens = trimmed.match(/[\p{L}\p{N}]+/gu) || [];
  if (tokens.length && tokens.length <= 32) {
    const matchExpr = tokens.map((token) => `"${token}"*`).join(' ');
    const rows = db.prepare(`SELECT entity_type, entity_id, project_id, title,
      snippet(workspace_fts, -1, '', '', '...', 24) AS snippet
      FROM workspace_fts WHERE workspace_fts MATCH ? AND ${exactClause}${filterClause}
      ORDER BY bm25(workspace_fts, 0.0, 0.0, 0.0, 2.0, 1.0) LIMIT ?`)
      .all(matchExpr, pattern, pattern, ...filterParams, limit);
    for (const row of rows) add(row);
  }
  // FTS prefix tokens do not find English infixes or Chinese substrings.
  // Use escaped literal substring matching for the bounded remainder.
  if (results.length < limit) {
    const rows = db.prepare(`SELECT entity_type, entity_id, project_id, title, body
      FROM workspace_fts WHERE ${exactClause}${filterClause}
      ORDER BY CASE WHEN title LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, rowid ASC LIMIT ?`)
      .all(pattern, pattern, ...filterParams, pattern, limit + seen.size);
    for (const row of rows) {
      if (results.length >= limit) break;
      add(row);
    }
  }
  return results;
}

module.exports = { FTS_SCHEMA_SQL, rebuildWorkspaceFts, syncWorkspaceFts, searchWorkspaceFts };
