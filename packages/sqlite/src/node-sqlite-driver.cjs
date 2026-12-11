'use strict';

// Drizzle 0.45.x exposes its SQLite session/dialect API, but its official
// node:sqlite driver is only available in the 1.0 prerelease line. This small
// synchronous session keeps the existing DatabaseSync connection and its
// transaction; it must be re-evaluated when Drizzle's stable driver is released.
const { fillPlaceholders } = require('drizzle-orm');
const { mapResultRow } = require('drizzle-orm/utils');
const { BaseSQLiteDatabase, SQLiteSyncDialect, SQLiteSession, SQLitePreparedQuery, SQLiteTransaction } = require('drizzle-orm/sqlite-core');

class NodeSqlitePreparedQuery extends SQLitePreparedQuery {
  constructor(statement, query, fields, method, arrayMode, mapper, metadata, cacheConfig, assertActive) {
    super('sync', method, query, undefined, metadata, cacheConfig);
    this.statement = statement;
    this.fields = fields;
    this.arrayMode = arrayMode;
    this.mapper = mapper;
    this.assertActive = assertActive;
  }

  parameters(values) { this.assertActive(); return fillPlaceholders(this.query.params, values ?? {}); }

  raw(method, values) {
    this.assertActive();
    this.statement.setReturnArrays(true);
    try { return this.statement[method](...this.parameters(values)); }
    finally { this.statement.setReturnArrays(false); }
  }

  run(values) { return this.statement.run(...this.parameters(values)); }

  all(values) {
    if (!this.fields && !this.mapper) return this.statement.all(...this.parameters(values));
    const rows = this.raw('all', values);
    if (this.mapper) return this.mapper(rows);
    return rows.map((row) => mapResultRow(this.fields, row, this.joinsNotNullableMap));
  }

  get(values) {
    if (!this.fields && !this.mapper) return this.statement.get(...this.parameters(values));
    const row = this.raw('get', values);
    if (!row) return undefined;
    if (this.mapper) return this.mapper([row]);
    return mapResultRow(this.fields, row, this.joinsNotNullableMap);
  }

  values(values) { return this.raw('all', values); }
  isResponseInArrayMode() { return this.arrayMode; }
}

class NodeSqliteTransaction extends SQLiteTransaction {
  transaction(callback, config) { return this.session.transaction(callback, config); }
}

class NodeSqliteSession extends SQLiteSession {
  constructor(connection, dialect, scope) { super(dialect); this.connection = connection; this.scope = scope; this.nextSavepoint = 0; }

  assertActive() {
    for (let scope = this.scope; scope; scope = scope.parent) {
      if (!scope.active) throw new Error('SQLite 事务已经结束，不能继续使用其查询。');
    }
  }

  prepareQuery(query, fields, method, arrayMode, mapper, metadata, cacheConfig) {
    this.assertActive();
    return new NodeSqlitePreparedQuery(this.connection.prepare(query.sql), query, fields, method, arrayMode, mapper, metadata, cacheConfig, () => this.assertActive());
  }

  transaction(callback, config = {}) {
    this.assertActive();
    if (typeof callback !== 'function') throw new Error('SQLite 事务回调无效。');
    if (callback.constructor?.name === 'AsyncFunction') throw new Error('同步 SQLite 事务不能使用异步回调。');
    const behavior = config.behavior ?? 'deferred';
    if (!['deferred', 'immediate', 'exclusive'].includes(behavior)) throw new Error('无效 SQLite 事务模式。');
    if (typeof this.connection.isTransaction !== 'boolean') throw new Error('当前 Node SQLite 运行时缺少事务状态支持。');
    const nested = this.connection.isTransaction;
    if (nested && behavior !== 'deferred') throw new Error('已有事务内不支持改变 SQLite 事务模式。');
    const savepoint = `pmbook_drizzle_${++this.nextSavepoint}`;
    this.connection.exec(nested ? `SAVEPOINT ${savepoint}` : `BEGIN ${behavior.toUpperCase()}`);
    const scope = { active: true, parent: this.scope };
    const transactionSession = new NodeSqliteSession(this.connection, this.dialect, scope);
    try {
      const result = callback(new NodeSqliteTransaction('sync', this.dialect, transactionSession, undefined));
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).catch(() => {});
        throw new Error('同步 SQLite 事务不能使用异步回调。');
      }
      this.connection.exec(nested ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
      return result;
    } catch (error) {
      try {
        if (nested) this.connection.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
        else this.connection.exec('ROLLBACK');
      } catch { /* retain the original failure */ }
      throw error;
    } finally {
      scope.active = false;
    }
  }
}

const databases = new WeakMap();

function drizzleNodeSqlite(connection) {
  if (!connection || typeof connection.prepare !== 'function' || typeof connection.exec !== 'function') {
    throw new Error('必须提供已有的 node:sqlite 数据库连接。');
  }
  const existing = databases.get(connection);
  if (existing) return existing;
  const dialect = new SQLiteSyncDialect();
  const session = new NodeSqliteSession(connection, dialect);
  const database = new BaseSQLiteDatabase('sync', dialect, session, undefined);
  database.$client = connection;
  databases.set(connection, database);
  return database;
}

module.exports = { drizzleNodeSqlite };
