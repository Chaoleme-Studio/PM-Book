#!/usr/bin/env node
/**
 * PM Book Unified Same-Core Local CLI
 * Directly reads & writes the SQLite workspace (`pmbook.db`) via built-in `node:sqlite`,
 * sharing identical schema, monotonic non-reusable IDs, and business rules with the Electron app.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import deletionHelpers from './work-item-deletion.cjs';
import peopleRepository from '../packages/sqlite/src/people.cjs';
import projectsRepository from '../packages/sqlite/src/projects.cjs';
import workItemsRepository from '../packages/sqlite/src/work-items.cjs';
import meetingsRepository from '../packages/sqlite/src/meetings.cjs';
import filesRepository from '../packages/sqlite/src/files.cjs';
import milestonesRepository from '../packages/sqlite/src/milestones.cjs';
import contractsRepository from '../packages/sqlite/src/relational-contracts.cjs';
import ancillaryRepository from '../packages/sqlite/src/relational-ancillary.cjs';
import worklogsRepository from '../packages/sqlite/src/worklogs.cjs';
import worklogValidation from '../packages/sqlite/src/worklog-validation.cjs';
import schemaOpen from '../packages/sqlite/src/schema-open.cjs';
import schemaMigration from '../packages/sqlite/src/migrations.cjs';
import homeLocation from '../packages/sqlite/src/home-location.cjs';
import searchFtsModule from '../packages/sqlite/src/search-fts.cjs';
import searchReadModule from '../packages/sqlite/src/search-read.cjs';
import analyticsQueriesModule from '../packages/sqlite/src/analytics-queries.cjs';
import analyticsAttributionModule from '../packages/sqlite/src/analytics-attribution.cjs';
import {
  validateWorkItemParent,
  flattenHierarchyTree,
  findContractAndModule,
  resolveItemAttribution,
  computeHierarchyRollup,
  computeExpectedWorkItemRelativeDir,
} from '../packages/core/src/hierarchyRollup.ts';
import { meetingOccurrences, meetingWorklogDate } from '../packages/core/src/meetingSchedule.ts';
import { isMeetingCandidateUnresolved, meetingBelongsToProject } from '../packages/core/src/meetingItemLinks.ts';
import { getRecurringTaskOccurrences } from '../packages/core/src/recurringTasks.ts';
import { todayLocalStr, getWeekRange, isDateInWeek } from '../packages/core/src/week.ts';
import { getEffectiveStaleDays, isPlannedWorklog as isPlannedEntry } from '../packages/core/src/itemActivity.ts';
import { sumActualProjectHours, hoursToPersonDays } from '../packages/core/src/worklogTotals.ts';
import { isValidWorklogHours, planWorklogProgressRemoval, preserveNonWorklogMove, worklogLastMovedAt } from '../packages/core/src/worklogs.ts';
import { createWorklogAttribution, describeWorklogContractProjectMismatch, describeWorklogContractSelectionError, isValidNewWorklogTarget,
  isValidWorklogTarget, isWorklogProjectCompatible, resolveNewWorklogProject, resolveUpdatedWorklogProject,
  resolveWorklogContractSelection, worklogContractProjectMismatch } from '../packages/core/src/worklogAttribution.ts';
import { applyWorkItemStatusTransition } from '../packages/core/src/workItemStatus.ts';
import { createActivityId, createChildId } from '../packages/core/src/activityId.ts';
import { findProjectDirectoryConflict, projectDirectoryKey } from '../packages/core/src/projectDirectories.ts';
import { applyWorkItemPriority, isPriorityLevel } from '../packages/core/src/workItemPriority.ts';
import { selectPeople } from '../packages/core/src/people.ts';
import { resolveReportProjectAssignment as reportProjectAssignment, reportTextToHtml } from '../packages/core/src/reports.ts';
import { normalizeWorkItem, normalizeContract } from '../packages/core/src/workspaceNormalization.ts';
import { extractMentionedPersonIds } from '../packages/core/src/mentions.ts';

const { workItemDeletionPreview, deleteWorkItemFromWorkspace } = deletionHelpers;
const { readPeople, upsertPerson, deletePerson } = peopleRepository;
const { readWorklogs, queryWorklogs, queryAnalyticsWorklogs, upsertWorklog, deleteWorklog } = worklogsRepository;
const { assertWorklogChangeInTransaction } = worklogValidation;
const { beginWorkspaceWrite } = schemaOpen;
const { assertWorkspaceSchema } = schemaMigration;
const { readProjects, upsertProject, deleteProject } = projectsRepository;
const { readWorkItems, queryWorkItems, upsertWorkItem, deleteWorkItem } = workItemsRepository;
const { readMeetings, upsertMeeting, deleteMeeting } = meetingsRepository;
const { readFiles, upsertFile, deleteFileReference } = filesRepository;
const { readMilestones, upsertMilestone, deleteMilestone } = milestonesRepository;
const { readContracts, upsertContract, deleteContract } = contractsRepository;
const { ancillaryCreateDDL, readAncillary, upsertAncillary, deleteAncillary } = ancillaryRepository;
const { syncWorkspaceFts, searchWorkspaceFts } = searchFtsModule;
const { readSearchMatches } = searchReadModule;
const { queryWorkspaceAnalytics } = analyticsQueriesModule;
const { loadAttributionContext, loadAnalyticsNames } = analyticsAttributionModule;

const DB_FILENAME = 'pmbook.db';
const SAMPLE_DB_FILENAME = 'pmbook-sample.db';
const DIR_MIGRATION_JOURNAL_FILENAME = 'dir-migration-journal.json';

const PM_LIFECYCLE_FOLDERS = [
  '00 需求对接',
  '01 采购流程及文件',
  '02 合同材料',
  '03 人员管理',
  '04 工作记录',
  '05 会议纪要',
];
const VALID_CANONICAL_WORK_ITEM_TYPES = ['需求', '任务'];
const VALID_CONTRACT_SCOPES = ['in', 'out'];
const VALID_LEVELS = ['高', '中', '低'];
const VALID_WORK_ITEM_STATUSES = ['待梳理', '待确认', '未开始', '进行中', '待反馈', '已阻塞', '已搁置', '已完成', '已终止'];
const VALID_MILESTONE_STATUSES = ['未开始', '进行中', '已完成', '已延期'];
const VALID_RISK_KINDS = ['风险', '问题', '决策'];
const VALID_RISK_STATUSES = ['开放', '应对中', '已缓解', '已关闭'];
const VALID_SOURCES = ['cli', 'ai', 'import', 'manual'];

function isStrictYmd(dateStr) {
  const clean = String(dateStr ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function assertStrictYmd(dateStr, label = '日期') {
  const clean = String(dateStr ?? '').trim();
  if (!isStrictYmd(clean)) {
    throw new Error(`无效${label}格式: ${dateStr}（应为 YYYY-MM-DD）`);
  }
  return clean;
}

function assertMeetingTime(value) {
  const time = String(value ?? '').trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('会议时间无效（应为 00:00 至 23:59 的 HH:mm）');
  return time;
}

function meetingWorklogActualDate(data, meeting, occurrenceDate) {
  return meetingWorklogDate(meeting, occurrenceDate, data.meetings, data.workspaceConfig?.holidays);
}

function assertMeetingOccurrence(data, meeting, rawDate) {
  const date = assertStrictYmd(rawDate, '会议场次日期');
  if (meeting.occurrenceDate === date) return date;
  const rule = meeting.recurrence;
  const holidays = data.workspaceConfig?.holidays;
  const displayed = meetingWorklogDate(meeting, date, data.meetings, holidays) || date;
  if (!rule || !meetingOccurrences(meeting, displayed, displayed, holidays).some((entry) => entry.key === date)) {
    throw new Error('所选会议场次无效');
  }
  return date;
}

function materializeMeetingForWorklog(data, series, occurrenceDate, today) {
  if (!series?.recurrence || !occurrenceDate) return null;
  const existing = data.meetings.find((meeting) => meeting.seriesId === series.id && meeting.occurrenceDate === occurrenceDate);
  if (existing) {
    if (existing.cancelledOccurrence) throw new Error('该次会议已取消，不能新建关联工时');
    return null;
  }
  const displayed = meetingWorklogDate(series, occurrenceDate, data.meetings, data.workspaceConfig?.holidays) || occurrenceDate;
  const meeting = {
    id: `${series.id}@${occurrenceDate}`, projectId: series.projectId,
    relatedProjectIds: [...(series.relatedProjectIds || [])], title: series.title,
    ...(series.summary ? { summary: series.summary } : {}),
    date: `${displayed}${series.date.slice(10)}`, createdAt: today, location: series.location,
    attendees: [...(series.attendees || [])], mediaFiles: [], transcriptSnippet: '', notesHtml: [],
    candidates: [], seriesId: series.id, occurrenceDate,
  };
  data.meetings.unshift(meeting);
  return meeting;
}

// Occurrences keep their original date identity across later schedule changes.
function assertRecurringTaskOccurrence(data, item, rawDate) {
  const date = assertStrictYmd(rawDate, '周期任务期次');
  const rule = item?.recurrence;
  if (!rule) throw new Error('--occurrence 需要周期任务或周期会议');
  if ((item.recurringCompletions || []).some((entry) => entry.occurrenceDate === date) ||
      (data.worklogs || []).some((entry) => entry.itemId === item.id && entry.recurringOccurrenceDate === date)) return date;
  if (!getRecurringTaskOccurrences(rule, date, date).includes(date)) {
    throw new Error('所选周期任务期次无效');
  }
  return date;
}

function assertCompletionTime(raw) {
  const value = String(raw || '').trim() || new Date().toISOString();
  const timePart = /^(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;
  if (!isStrictYmd(value.slice(0, 10)) || !timePart.test(value.slice(10)) || !Number.isFinite(Date.parse(value))) {
    throw new Error('完成时间无效，请使用 YYYY-MM-DD 或 ISO 日期时间');
  }
  return value;
}

function resolveFileOrDirDbPath(rawPath) {
  const resolved = path.resolve(rawPath);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    return path.join(resolved, DB_FILENAME);
  }
  return resolved;
}

function getFileMtimeWithWal(filePath) {
  let mtimeMs = fs.statSync(filePath).mtimeMs;
  const walPath = `${filePath}-wal`;
  if (fs.existsSync(walPath)) {
    try {
      mtimeMs = Math.max(mtimeMs, fs.statSync(walPath).mtimeMs);
    } catch {
      // Ignore transient WAL file removal during mtime check
    }
  }
  return mtimeMs;
}

function getPmbookHome() {
  return homeLocation.resolvedHome();
}

function ensurePmbookHomeDirs(pmbookHome) {
  for (const sub of ['', 'backups', 'drafts', 'cache', 'logs']) {
    fs.mkdirSync(sub ? path.join(pmbookHome, sub) : pmbookHome, { recursive: true });
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('attrib', ['+h', pmbookHome], { stdio: 'ignore' });
    } catch {
      // Best-effort hidden attribute on Windows
    }
  }
}

function normalizeComparePath(p) {
  const resolved = path.resolve(p);
  let cursor = resolved;
  const trailing = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  let baseReal = cursor;
  try {
    if (fs.existsSync(cursor)) baseReal = fs.realpathSync(cursor);
  } catch {
    // Fall back to lexical resolved path when realpath cannot be read
  }
  const combined = trailing.length > 0 ? path.join(baseReal, ...trailing) : baseReal;
  return process.platform === 'darwin' || process.platform === 'win32' ? combined.toLowerCase() : combined;
}

const heldCliMigrationLocks = new Set();

function withCliMigrationLock(homeDir, fn) {
  const resolvedHome = path.resolve(homeDir);
  const lockPath = path.join(resolvedHome, `${DB_FILENAME}.migrate.lock.sqlite`);
  const lockKey = normalizeComparePath(lockPath);
  if (heldCliMigrationLocks.has(lockKey)) {
    return fn();
  }
  fs.mkdirSync(resolvedHome, { recursive: true });
  const db = new DatabaseSync(lockPath);
  let acquired = false;
  try {
    try {
      db.exec('PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS mutex (id INTEGER); BEGIN IMMEDIATE');
    } catch (err) {
      if (/locked|busy/i.test(String(err))) throw new Error('另一进程正在执行数据库迁移或导入，请稍后重试。', { cause: err });
      throw err;
    }
    acquired = true;
    heldCliMigrationLocks.add(lockKey);
    const result = fn();
    db.exec('COMMIT');
    acquired = false;
    return result;
  } finally {
    if (acquired) { try { db.exec('ROLLBACK'); } catch { /* close releases the lock */ } }
    heldCliMigrationLocks.delete(lockKey);
    db.close();
  }
}

function readCliHomeSettingsObject(resolvedHome) {
  const defaults = {
    showDock: true,
    showTray: true,
    showTaskbar: true,
    closeToTray: true,
    dbDir: '',
  };
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(resolvedHome, 'config.json'), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        ...defaults,
        ...parsed,
        dbDir: typeof parsed.dbDir === 'string' ? parsed.dbDir.trim() : '',
      };
    }
  } catch {
    // The default configuration applies when config.json is unavailable.
  }
  return defaults;
}

function writeCliHomeConfigAtomic(resolvedHome, nextObj) {
  fs.mkdirSync(resolvedHome, { recursive: true });
  const configPath = path.join(resolvedHome, 'config.json');
  const tmpPath = `${configPath}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(nextObj, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Best-effort permission lock
    }
    fs.renameSync(tmpPath, configPath);
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup error
    }
  }
}

function findCliPendingJournalPath(resolvedHome) {
  const primary = path.join(resolvedHome, DIR_MIGRATION_JOURNAL_FILENAME);
  if (fs.existsSync(primary)) return primary;
  const cfg = readCliHomeSettingsObject(resolvedHome);
  if (cfg.dbDir && normalizeComparePath(cfg.dbDir) !== normalizeComparePath(resolvedHome)) {
    const secondary = path.join(path.resolve(cfg.dbDir), DIR_MIGRATION_JOURNAL_FILENAME);
    if (fs.existsSync(secondary)) return secondary;
  }
  return null;
}

function readCliDbCommittedMigratedTo(dbPath) {
  if (!fs.existsSync(dbPath)) return '';
  let db = null;
  try {
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      db = new DatabaseSync(dbPath, { readOnly: true });
    }
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get();
    return typeof row?.value === 'string' ? row.value.trim() : '';
  } catch (err) {
    throw new Error(`无法确认数据库迁移标记：${dbPath}`, { cause: err });
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

function clearExpectedCliMigrationTombstone(dbPath, migratedToPath) {
  const db = new DatabaseSync(dbPath);
  let inTx = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('BEGIN IMMEDIATE');
    inTx = true;
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get();
    if (row?.value && normalizeComparePath(row.value) !== normalizeComparePath(migratedToPath)) {
      throw new Error('示例数据库已指向另一迁移目标，不能自动撤销退役标记');
    }
    if (row?.value) db.prepare("DELETE FROM meta WHERE key = 'migrated_to_db_path' AND value = ?").run(row.value);
    db.exec('COMMIT');
    inTx = false;
  } finally {
    if (inTx) {
      try { db.exec('ROLLBACK'); } catch { /* retain recovery journal */ }
    }
    db.close();
  }
}

function activateCliMigrationTarget(dbPath, journalPath) {
  const db = new DatabaseSync(dbPath);
  let inTx = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    inTx = true;
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migration_pending'").get();
    const pending = typeof row?.value === 'string' ? row.value : '';
    if (pending && normalizeComparePath(pending) !== normalizeComparePath(journalPath)) {
      throw new Error('目标数据库属于另一项未完成的迁移，已阻止切换。');
    }
    if (pending) db.prepare("DELETE FROM meta WHERE key = 'migration_pending' AND value = ?").run(pending);
    db.exec('COMMIT');
    inTx = false;
  } finally {
    if (inTx) { try { db.exec('ROLLBACK'); } catch { /* retain journal */ } }
    db.close();
  }
}

function isCliReadableSqliteDb(dbPath) {
  let db = null;
  try {
    if (!fs.existsSync(dbPath)) return false;
    const st = fs.statSync(dbPath);
    if (!st.isFile() || st.size <= 0) return false;
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      db = new DatabaseSync(dbPath, { readOnly: true });
    }
    const row = db.prepare('PRAGMA quick_check').get();
    return row?.quick_check === 'ok';
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

function readCliRecoveryWorkspaceUid(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get();
    return typeof row?.value === 'string' ? row.value.trim() : '';
  } finally {
    db.close();
  }
}

function assertCliRecoveryTargetOwned(dbPath, journalPath) {
  if (!fs.existsSync(dbPath)) return;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migration_pending'").get();
    if (typeof row?.value !== 'string' || normalizeComparePath(row.value) !== normalizeComparePath(journalPath)) {
      throw new Error('未完成迁移的目标文件缺少匹配标记，已保留该文件并阻止自动清理。');
    }
  } finally { db.close(); }
}

function cleanupCliUncommittedDbFiles(dbFilePath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const candidate = `${dbFilePath}${suffix}`;
    try {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    } catch {
      // Ignore cleanup error
    }
  }
}

function reconcilePendingDirMigrationCli(homeDir) {
  const resolvedHome = path.resolve(homeDir);
  if (!findCliPendingJournalPath(resolvedHome)) return false;

  return withCliMigrationLock(resolvedHome, () => {
    const journalPath = findCliPendingJournalPath(resolvedHome);
    if (!journalPath) return false;

    let journal;
    try {
      journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    } catch (err) {
      throw new Error(`数据库迁移恢复日志无法读取，已阻止继续访问：${journalPath}`, { cause: err });
    }

    if (
      !journal ||
      typeof journal !== 'object' ||
      typeof journal.newDir !== 'string' ||
      !journal.newDir.trim() ||
      typeof journal.oldDir !== 'string' ||
      !journal.oldDir.trim() ||
      typeof journal.oldProdDbPath !== 'string' ||
      !journal.oldProdDbPath.trim() ||
      typeof journal.newProdDbPath !== 'string' ||
      !journal.newProdDbPath.trim()
    ) {
      throw new Error(`数据库迁移恢复日志不完整，已阻止继续访问：${journalPath}`);
    }

    const resolvedNewDir = path.resolve(journal.newDir.trim());
    const resolvedOldDir = path.resolve(journal.oldDir.trim());
    const oldProdDbPath = path.resolve(journal.oldProdDbPath.trim());
    const newProdDbPath = path.resolve(journal.newProdDbPath.trim());
    const oldSampleDbPath =
      typeof journal.oldSampleDbPath === 'string' && journal.oldSampleDbPath.trim()
        ? path.resolve(journal.oldSampleDbPath.trim())
        : '';
    const newSampleDbPath =
      typeof journal.newSampleDbPath === 'string' && journal.newSampleDbPath.trim()
        ? path.resolve(journal.newSampleDbPath.trim())
        : '';
    const hasSample = Boolean(journal.hasSample);
    if (normalizeComparePath(oldProdDbPath) !== normalizeComparePath(path.join(resolvedOldDir, DB_FILENAME)) ||
        normalizeComparePath(newProdDbPath) !== normalizeComparePath(path.join(resolvedNewDir, DB_FILENAME)) ||
        (hasSample && (!oldSampleDbPath || !newSampleDbPath ||
          normalizeComparePath(oldSampleDbPath) !== normalizeComparePath(path.join(resolvedOldDir, SAMPLE_DB_FILENAME)) ||
          normalizeComparePath(newSampleDbPath) !== normalizeComparePath(path.join(resolvedNewDir, SAMPLE_DB_FILENAME))))) {
      throw new Error('数据库迁移日志中的路径不一致，已保留文件并阻止继续访问。');
    }

    const cfgObj = readCliHomeSettingsObject(resolvedHome);
    const currentEffectiveDir = cfgObj.dbDir ? path.resolve(cfgObj.dbDir) : resolvedHome;
    const settingsPointsToNewDir = normalizeComparePath(currentEffectiveDir) === normalizeComparePath(resolvedNewDir);
    if (!settingsPointsToNewDir && normalizeComparePath(currentEffectiveDir) !== normalizeComparePath(resolvedOldDir)) {
      throw new Error('当前数据库目录与迁移日志不一致，已保留文件并阻止继续访问。');
    }

    const oldProdMigratedTo = readCliDbCommittedMigratedTo(oldProdDbPath);
    const oldProdCommitted =
      Boolean(oldProdMigratedTo) && normalizeComparePath(oldProdMigratedTo) === normalizeComparePath(newProdDbPath);

    if (settingsPointsToNewDir && !oldProdCommitted) {
      throw new Error('迁移配置已切换但旧数据库没有退役标记，无法安全判断后续写入，请保留两份数据库并检查迁移日志。');
    }
    if (oldProdCommitted) {
      if (!isCliReadableSqliteDb(newProdDbPath)) {
        throw new Error('迁移目标数据库缺失或损坏，已保留迁移日志及旧数据库并阻止继续访问。');
      }
      const oldUid = readCliRecoveryWorkspaceUid(oldProdDbPath);
      if (!oldUid || oldUid !== readCliRecoveryWorkspaceUid(newProdDbPath)) {
        throw new Error('迁移目标数据库与原工作区身份不一致，已保留两份数据库并阻止继续访问。');
      }
      if (hasSample) {
        const sampleTarget = oldSampleDbPath ? readCliDbCommittedMigratedTo(oldSampleDbPath) : '';
        if (!newSampleDbPath || !isCliReadableSqliteDb(newSampleDbPath) || !sampleTarget ||
            normalizeComparePath(sampleTarget) !== normalizeComparePath(newSampleDbPath)) {
          throw new Error('示例数据库迁移状态不完整，已保留两份数据库并阻止继续访问。');
        }
        const oldSampleUid = readCliRecoveryWorkspaceUid(oldSampleDbPath);
        if (!oldSampleUid || oldSampleUid !== readCliRecoveryWorkspaceUid(newSampleDbPath)) {
          throw new Error('示例数据库迁移目标身份不一致，已保留两份数据库并阻止继续访问。');
        }
      }
      if (!settingsPointsToNewDir || cfgObj.dbDir !== resolvedNewDir) {
        writeCliHomeConfigAtomic(resolvedHome, { ...cfgObj, dbDir: resolvedNewDir });
      }
      activateCliMigrationTarget(newProdDbPath, journalPath);
      if (hasSample && newSampleDbPath) activateCliMigrationTarget(newSampleDbPath, journalPath);
      try {
        if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
      } catch {
        // Ignore journal cleanup error
      }
      return true;
    }

    if (!oldProdCommitted && !settingsPointsToNewDir) {
      if (!isCliReadableSqliteDb(oldProdDbPath) || oldProdMigratedTo) {
        throw new Error('原数据库无法安全读取或已指向其他迁移目标，已保留迁移日志。');
      }
      assertCliRecoveryTargetOwned(newProdDbPath, journalPath);
      if (hasSample) assertCliRecoveryTargetOwned(newSampleDbPath, journalPath);
      if (hasSample) {
        if (!oldSampleDbPath || !newSampleDbPath || !isCliReadableSqliteDb(oldSampleDbPath)) {
          throw new Error('原示例数据库无法安全读取，已保留迁移日志。');
        }
        clearExpectedCliMigrationTombstone(oldSampleDbPath, newSampleDbPath);
      }
      cleanupCliUncommittedDbFiles(newProdDbPath);
      if (hasSample && newSampleDbPath) cleanupCliUncommittedDbFiles(newSampleDbPath);
      try {
        if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
      } catch {
        // Ignore journal cleanup error
      }
      return false;
    }

    throw new Error('数据库迁移状态不完整，已保留迁移日志并阻止继续访问。');
  });
}

function inspectConfiguredDbDir(configFilePath, labelName) {
  if (!fs.existsSync(configFilePath)) return null;
  try {
    const stat = fs.statSync(configFilePath);
    const parsed = JSON.parse(fs.readFileSync(configFilePath, 'utf8'));
    const rawDbDir = typeof parsed?.dbDir === 'string' ? parsed.dbDir.trim() : '';
    if (!rawDbDir) return null;
    const configuredDir = path.resolve(rawDbDir);
    const candidateDbPath = path.join(configuredDir, DB_FILENAME);
    let dbExists = false;
    let parentDirExists = false;
    let dbMtimeMs = stat.mtimeMs;
    try {
      parentDirExists = fs.existsSync(configuredDir) && fs.statSync(configuredDir).isDirectory();
      dbExists = parentDirExists && fs.existsSync(candidateDbPath) && fs.statSync(candidateDbPath).isFile();
      if (dbExists) {
        dbMtimeMs = getFileMtimeWithWal(candidateDbPath);
      }
    } catch {
      // Unreachable directory stays marked dirExists = false, dbExists = false
    }
    const cfgName = path.basename(configFilePath);
    return {
      appName: labelName,
      settingsMtimeMs: stat.mtimeMs,
      mtimeMs: dbMtimeMs,
      dbPath: candidateDbPath,
      configuredDir,
      exists: dbExists,
      dirExists: parentDirExists,
      unavailable: !dbExists,
      source: `${cfgName}.dbDir (${labelName})`,
    };
  } catch {
    return null;
  }
}

function formatUnavailableWarning(candidate) {
  return candidate.dirExists
    ? `[pmbook] 错误：${candidate.appName} 在 config.json 中配置了自定义目录 ${candidate.configuredDir}，但其中未找到 ${DB_FILENAME}（已阻止自动新建空库；请确认挂载盘或显式传 --data）`
    : `[pmbook] 错误：${candidate.appName} 在 config.json 中配置了自定义目录 ${candidate.configuredDir}，但该目录当前不存在或不可访问（已阻止静默回退到默认库）`;
}

function resolveTargetStore(explicitArg, { readOnly = false } = {}) {
  // 0. Explicit --data argument
  if (explicitArg && String(explicitArg).trim()) {
    const dbPath = resolveFileOrDirDbPath(String(explicitArg).trim());
    return {
      dbPath,
      source: '--data',
      exists: fs.existsSync(dbPath),
      warning: null,
    };
  }

  // 1. Environment variable override (PMBOOK_DATA / PMBOOK_DB)
  const envData = String(process.env.PMBOOK_DATA || '').trim();
  const envDb = String(process.env.PMBOOK_DB || '').trim();
  const envRaw = envData || envDb;
  if (envRaw) {
    const dbPath = resolveFileOrDirDbPath(envRaw);
    return {
      dbPath,
      source: envData ? 'env:PMBOOK_DATA' : 'env:PMBOOK_DB',
      exists: fs.existsSync(dbPath),
      warning: null,
    };
  }

  // 2. Unified ~/.pmbook (or PMBOOK_HOME)
  const pmbookHome = getPmbookHome();
  if (readOnly) {
    // Recovery changes files and configuration. Do not let a read-only list
    // command perform it implicitly, or read an incompletely moved workspace.
    if (findCliPendingJournalPath(path.resolve(pmbookHome))) {
      throw new Error('数据库目录迁移尚未完成，无法安全只读查询；请先启动 PM Book 恢复迁移。');
    }
  } else {
    reconcilePendingDirMigrationCli(pmbookHome);
  }

  // 3. Read ~/.pmbook/config.json.
  const homeConfigPath = path.join(pmbookHome, 'config.json');
  const homeConfigured = inspectConfiguredDbDir(homeConfigPath, 'PM Book (~/.pmbook)');
  if (homeConfigured) {
    return {
      dbPath: homeConfigured.dbPath,
      pmbookHome,
      source: homeConfigured.source,
      exists: homeConfigured.exists,
      dirExists: Boolean(homeConfigured.dirExists),
      unavailable: Boolean(homeConfigured.unavailable),
      configuredDir: homeConfigured.configuredDir,
      ambiguous: false,
      candidates: [
        {
          appName: homeConfigured.appName,
          dbPath: homeConfigured.dbPath,
          source: homeConfigured.source,
          exists: homeConfigured.exists,
          unavailable: Boolean(homeConfigured.unavailable),
        },
      ],
      warning: homeConfigured.unavailable ? formatUnavailableWarning(homeConfigured) : null,
    };
  }

  // 4. Existing ~/.pmbook/pmbook.db
  const homeDbPath = path.join(pmbookHome, DB_FILENAME);
  if (fs.existsSync(homeDbPath)) {
    return {
      dbPath: homeDbPath,
      pmbookHome,
      source: 'pmbook-home',
      exists: true,
      ambiguous: false,
      candidates: [],
      warning: null,
    };
  }

  return {
    dbPath: homeDbPath,
    pmbookHome,
    source: 'pmbook-home-default',
    exists: false,
    ambiguous: false,
    candidates: [],
    warning: null,
  };
}

function normalizeWorkItemTypeInput(rawType) {
  return assertOneOf(rawType, VALID_CANONICAL_WORK_ITEM_TYPES, '--type');
}

function canSetWorkItemParent(allItems, itemId, candidateParentId) {
  const check = validateWorkItemParent(allItems, itemId, candidateParentId);
  if (check.ok) return check;
  if (check.code === 'missing') return { ok: false, reason: `未找到上级事项: ${candidateParentId}` };
  return { ok: false, reason: '不能将自身或下级节点设为父事项（已拦截循环嵌套）' };
}

function displayExplicitMentions(text, people) {
  return String(text).replace(/@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]+)\(([^()\s]+)\)/g, (whole, name, id) => {
    const person = (people || []).find((entry) => entry.id === id);
    if (person) return `@${String(person.name || '').trim()}`;
    return /^U-[\w.-]+$/i.test(id) ? `@${name}` : whole;
  });
}

// Resolve only complete mention tokens, never a prefix of an email or a longer
// word. New identities remain in memory until the business mutation commits.
function prepareCliMentionText(ctx, input) {
  const people = ctx.data.people;
  if (!ctx.pendingTemporaryPeople) ctx.pendingTemporaryPeople = [];
  if (!ctx.pendingTemporaryNames) ctx.pendingTemporaryNames = new Map();
  return String(input || '').replace(/(^|[^a-zA-Z0-9._%+-])@([^\s@，。；、,.;:：!！?？()（）[\]【】"'<>]{1,80})(?:\(([^()\s]+)\))?(?=$|[\s@，。；、,.;:：!！?？()（）[\]【】"'<>])/g, (whole, prefix, name, rawSuffix, offset, source) => {
    if (/^@[^\s@]+\.[A-Za-z]{2,}(?:\b|$)/.test(source.slice(offset + prefix.length))) return whole;
    const explicitId = rawSuffix && /^U-[\w.-]+$/.test(rawSuffix) ? rawSuffix : '';
    const suffix = rawSuffix && !explicitId ? `(${rawSuffix})` : '';
    if (explicitId) {
      const existing = people.find((person) => person.id === explicitId);
      if (existing) return whole;
      if (!/^U-TMP-[a-f0-9]{32}$/i.test(explicitId)) throw new Error(`提及的人员 ID 不存在: ${explicitId}`);
      const person = { id: explicitId, name, short: name.slice(0, 1), title: '', dept: '', capacityHours: 0, external: true, temporary: true, tags: [] };
      people.push(person);
      ctx.pendingTemporaryPeople.push(person);
      ctx.pendingTemporaryNames.set(name.toLocaleLowerCase(), person);
      return whole;
    }
    const key = name.toLocaleLowerCase();
    const pending = ctx.pendingTemporaryNames.get(key);
    if (pending) return `${prefix}@${name}(${pending.id})${suffix}`;
    let matches = people.filter((person) => {
      if (person.temporary) return false;
      const full = String(person.name || '').trim();
      const short = full.split(/\s+/)[0]?.replace(/[（(].*$/, '').trim() || '';
      return [full, short, String(person.short || '').length >= 2 ? person.short : '']
        .some((token) => String(token || '').toLocaleLowerCase() === key);
    });
    if (matches.length > 1 && rawSuffix) {
      const description = rawSuffix.trim().toLocaleLowerCase();
      matches = matches.filter((person) => [person.dept, person.title]
        .some((value) => String(value || '').trim().toLocaleLowerCase() === description));
      if (matches.length === 1) return `${prefix}@${name}(${matches[0].id})`;
      throw new Error(`“@${name}”的部门或岗位无法唯一确定人员`);
    }
    if (matches.length > 1) throw new Error(`“@${name}”匹配多位人员，请使用 @姓名(部门或岗位) 区分`);
    if (matches.length === 1) return `${prefix}@${name}(${matches[0].id})${suffix}`;
    // Do not turn a known person's name with an unseparated suffix into a new person.
    const resemblesPrefix = people.some((person) => {
      if (person.temporary) return false;
      const full = String(person.name || '').trim().toLocaleLowerCase();
      const short = full.split(/\s+/)[0]?.replace(/[（(].*$/, '').trim() || '';
      return Boolean((full && key.startsWith(full)) || (short && key.startsWith(short)));
    });
    if (resemblesPrefix) return whole;
    const person = { id: `U-TMP-${crypto.randomBytes(16).toString('hex')}`, name, short: name.slice(0, 1), title: '', dept: '', capacityHours: 0, external: true, temporary: true, tags: [] };
    people.push(person);
    ctx.pendingTemporaryPeople.push(person);
    ctx.pendingTemporaryNames.set(key, person);
    return `${prefix}@${name}(${person.id})${suffix}`;
  });
}

function addMentionParticipants(item, ids) {
  if (!item || !ids.length) return;
  item.participantIds = [...new Set([...(item.participantIds || []), ...ids.filter(Boolean)])];
}

function syncCliMentionSource(data, { text, targetItemId }) {
  const item = (data.workItems || []).find((entry) => entry.id === targetItemId);
  addMentionParticipants(item, extractMentionedPersonIds(text, data.people || []));
  return { item };
}

function createEmptyData() {
  return {
    workspaceUid: '',
    projects: [],
    people: [{ id: 'U-ME', name: '我自己', short: '我', title: '项目经理', dept: '项目管理', capacityHours: 40, tags: ['负责人'] }],
    workItems: [],
    signals: [],
    meetings: [],
    files: [],
    contracts: [],
    worklogs: [],
    reportSnapshots: [],
    notifications: [],
    notes: [],
    milestones: [],
    risks: [],
    workspaceConfig: {
      folderTemplates: [...PM_LIFECYCLE_FOLDERS],
      rolePresets: ['项目经理', '项目负责人', '主管', '项目参与者', '技术顾问', '架构师', '产品经理', '交付经理', '测试负责人', '运维负责人', '业务对接人'],
      workCategories: ['需求沟通', '方案设计', '开发实现', '测试验收', '会议协调', '项目管理', '运维支持'],
      savedItemViews: [],
      weeklyTargetHours: 40,
      defaultAutoInitFolders: true,
      holidays: {},
    },
    hoursPerDay: 8,
    idSequences: {},
    theme: 'light',
    tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
    activeTabId: 'T-1',
  };
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function plainTextToHtml(text) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  return clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`
    )
    .join('');
}

function addMentionSpans(html, people) {
  return String(html).replace(/@([^\s<@]+)\((U-[\w.-]+)\)/g, (whole, _name, id) => {
    const person = people.find((entry) => entry.id === id);
    if (!person) return whole;
    const display = String(person.name || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    return `<span class="pm-mention" data-person-id="${id}" contenteditable="false">@${display}</span>`;
  });
}

function reportVersion(data, report) {
  return crypto.createHash('sha256').update(`${data.workspaceUid || ''}\0${JSON.stringify(report)}`).digest('hex');
}

function reportView(data, report) {
  return {
    id: report.id,
    kind: report.reportKind || report.kind || 'weekly',
    title: report.reportTitle ?? report.period,
    ...reportProjectAssignment(report),
    tags: report.reportTags ?? [],
    contentHtml: report.reportContentHtml ?? reportTextToHtml(report.markdown || report.summary || ''),
    pinned: report.reportPinned ?? false,
    createdAt: report.createdAt,
    updatedAt: report.reportUpdatedAt ?? report.createdAt,
    version: reportVersion(data, report),
    originalSnapshot: report.isFreeReport && !report.markdown && !report.entries && !report.referenceIds ? null : {
      period: report.period, markdown: report.markdown, summary: report.summary,
      totalHours: report.totalHours, totalDays: report.totalDays, hoursPerDay: report.hoursPerDay,
      entries: report.entries, referenceIds: report.referenceIds,
      referenceRemapWarning: report.referenceRemapWarning,
    },
  };
}

function openSqliteDb(storePath, { write, readOnly = false }) {
  if (!write && !fs.existsSync(storePath)) {
    throw new Error(`未找到 SQLite 数据库: ${storePath}（请先启动 PM Book 或执行写入命令初始化）`);
  }
  if (write) {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
  }
  const isNewDb = !fs.existsSync(storePath) || fs.statSync(storePath).size === 0;
  const db = new DatabaseSync(storePath, { readOnly: !write && readOnly });
  db.exec('PRAGMA busy_timeout = 5000;');
  const modeRow = db.prepare('PRAGMA journal_mode').get();
  // Do not change journal mode of an existing database before checking its
  // retirement marker; old workspaces must remain untouched.
  if (write && isNewDb && String(modeRow?.journal_mode || '').toLowerCase() !== 'wal') {
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        db.exec('PRAGMA journal_mode = WAL;');
        break;
      } catch (err) {
        if (Date.now() >= deadline || !/busy|locked/i.test(String(err?.message || ''))) {
          throw err;
        }
      }
    }
  }
  return db;
}

function assertSqliteTarget(storePath) {
  if (path.extname(storePath).toLowerCase() === '.json') {
    throw new Error(`不支持将 JSON 文件作为工作区数据库：${storePath}；请使用 SQLite 数据库路径。`);
  }
  if (!fs.existsSync(storePath)) return;
  const stat = fs.statSync(storePath);
  if (!stat.isFile()) throw new Error(`数据库路径不是普通文件：${storePath}`);
  if (stat.size === 0) return;
  // Validate before opening SQLite or creating WAL files; an arbitrary existing
  // file (including JSON with another extension) must never be modified.
  const fd = fs.openSync(storePath, 'r');
  try {
    const header = Buffer.alloc(16);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length ||
        !header.equals(Buffer.from('SQLite format 3\0', 'utf8'))) {
      throw new Error(`数据库文件不是 SQLite 格式：${storePath}；原文件未更改。`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readSqliteContext(db, storePath) {
  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
  );
  if (!existingTables.has('meta')) {
    return { kind: 'sqlite', storePath, data: createEmptyData(), db, initialized: false, inTransaction: false, needsInitSeed: false };
  }

  const initRow = db.prepare("SELECT value FROM meta WHERE key = 'initialized'").get();
  if (initRow?.value !== '1') {
    return { kind: 'sqlite', storePath, data: createEmptyData(), db, initialized: false, inTransaction: false, needsInitSeed: false };
  }

  const readRows = (t) =>
    existingTables.has(t) ? readAncillary(db, t) : [];
  let ui = {};
  try {
    const uiRow = db.prepare("SELECT value FROM meta WHERE key = 'ui_state'").get();
    if (uiRow?.value) ui = JSON.parse(uiRow.value);
  } catch {
    // Fall back to default UI state when stored metadata JSON is malformed
  }
  let workspaceConfig = null;
  try {
    const cfgRow = db.prepare("SELECT value FROM meta WHERE key = 'workspace_config'").get();
    if (cfgRow?.value) workspaceConfig = JSON.parse(cfgRow.value);
  } catch {
    // Fall back to null workspaceConfig when stored metadata JSON is malformed
  }
  const idSequences = {};
  for (const row of db.prepare("SELECT key, value FROM meta WHERE key LIKE 'seq:%'").all()) {
    idSequences[row.key.slice(4)] = Number(row.value) || 0;
  }
  const contractsList = (existingTables.has('contracts') ? readContracts(db) : []).map(normalizeContract);
  let maxMod = Number(idSequences.MOD || 0);
  for (const c of contractsList) {
    for (const m of c.modules || []) {
      const mm = /^MOD-(\d+)$/.exec(String(m?.id || ''));
      if (mm) maxMod = Math.max(maxMod, Number(mm[1]));
    }
  }
  if (maxMod > 0) idSequences.MOD = maxMod;
  const revRow = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get();
  const revision = Number(revRow?.value || '0') || 0;
  const wsUidRow = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get();
  const workspaceUid = typeof wsUidRow?.value === 'string' ? wsUidRow.value.trim() : '';

  return {
    kind: 'sqlite',
    storePath,
    db,
    initialized: true,
    inTransaction: false,
    needsInitSeed: false,
    data: {
      workspaceUid,
      projects: existingTables.has('projects') ? readProjects(db) : [],
      people: existingTables.has('people') ? readPeople(db) : [],
      workItems: (existingTables.has('work_items') ? readWorkItems(db) : []).map(normalizeWorkItem),
      signals: readRows('signals'),
      meetings: existingTables.has('meetings') ? readMeetings(db) : [],
      files: existingTables.has('files') ? readFiles(db) : [],
      contracts: contractsList,
      worklogs: existingTables.has('worklogs') ? readWorklogs(db) : [],
      reportSnapshots: readRows('report_snapshots'),
      notifications: readRows('notifications'),
      notes: readRows('notes'),
      milestones: existingTables.has('milestones') ? readMilestones(db) : [],
      risks: readRows('risks'),
      workspaceConfig,
      theme: ui.theme === 'dark' ? 'dark' : 'light',
      tabs: Array.isArray(ui.tabs) && ui.tabs.length ? ui.tabs : createEmptyData().tabs,
      activeTabId: ui.activeTabId || 'T-1',
      hoursPerDay: typeof ui.hoursPerDay === 'number' && ui.hoursPerDay > 0 ? ui.hoursPerDay : 8,
      idSequences,
      revision,
    },
  };
}

function analyticsDateBounds(range, today) {
  if (range === 'all') return {};
  const nextDay = (value) => {
    const date = new Date(`${value}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  };
  if (range === 'day') return { startDate: today, endDate: today, before: nextDay(today) };
  if (range === 'week') {
    const week = getWeekRange(today);
    return { startDate: week.start, endDate: week.end, before: nextDay(week.end) };
  }
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (range === 'month') {
    const before = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    const endDate = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    return { startDate: `${today.slice(0, 7)}-01`, endDate, before };
  }
  if (range === 'year') return { startDate: `${year}-01-01`, endDate: `${year}-12-31`, before: `${year + 1}-01-01` };
  return {};
}

function readSqliteListContext(db, storePath, query) {
  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
  );
  const empty = { kind: 'sqlite', storePath, data: createEmptyData(), db,
    initialized: false, inTransaction: false, needsInitSeed: false };
  if (!existingTables.has('meta')) return empty;
  const initRow = db.prepare("SELECT value FROM meta WHERE key = 'initialized'").get();
  if (initRow?.value !== '1') return empty;

  const isItems = query.kind === 'items';
  let queryData;
  let searchHits;
  if (query.kind === 'analytics') {
    const flags = query.filters;
    const bounds = analyticsDateBounds(flags.range || 'week', todayLocalStr());
    const logs = queryAnalyticsWorklogs(db, {
      project: flags.project && flags.project !== 'all' ? flags.project : undefined,
      person: query.personProvided && flags.person && flags.person !== 'all' ? flags.person : undefined,
      from: bounds.startDate, before: bounds.before,
    });
    queryData = { worklogs: logs, ...loadAttributionContext(db, logs, { completeModules: true }),
      ...loadAnalyticsNames(db, logs) };
  } else if (query.kind === 'search') {
    const projectId = query.filters.project || undefined;
    searchHits = query.keyword ? searchWorkspaceFts(db, query.keyword, { projectId, limit: 200 }) : [];
    queryData = query.keyword ? readSearchMatches(db, query.keyword, projectId, searchHits) : {};
  } else {
    queryData = isItems
      ? { workItems: queryWorkItems(db, query.filters).map(normalizeWorkItem) }
      : { worklogs: queryWorklogs(db, { project: query.filters.project, from: query.filters.from, to: query.filters.to }) };
  }

  let ui = {};
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'ui_state'").get();
    if (row?.value) ui = JSON.parse(row.value);
  } catch { /* match the existing metadata fallback */ }
  // Access theme first as the full reader does, including for malformed null UI.
  const theme = ui.theme === 'dark' ? 'dark' : 'light';
  const uidRow = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get();
  const revRow = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get();
  return {
    ...empty,
    initialized: true,
    ...(searchHits ? { searchHits } : {}),
    data: {
      ...empty.data,
      workspaceUid: typeof uidRow?.value === 'string' ? uidRow.value.trim() : '',
      revision: Number(revRow?.value || '0') || 0,
      theme,
      hoursPerDay: typeof ui.hoursPerDay === 'number' && ui.hoursPerDay > 0 ? ui.hoursPerDay : 8,
      ...queryData,
    },
  };
}

function assertWritableWorkspace(db, storePath) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get()) return;
  const pending = db.prepare("SELECT value FROM meta WHERE key = 'migration_pending'").get();
  if (pending?.value) throw new Error('数据库目录迁移尚未完成，已阻止对目标库写入，请先恢复迁移。');
  const retired = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get();
  if (retired?.value && String(retired.value).trim() &&
      normalizeComparePath(String(retired.value).trim()) !== normalizeComparePath(storePath)) {
    throw new Error(`目标数据库已迁移至新位置（${String(retired.value).trim()}），已阻止向旧目录副本写入，请重试命令以读取最新配置。`);
  }
}

function loadStoreForCommand(storePath, isWriteCmd, readOnlyList = null, keepReadTransaction = false) {
  const db = openSqliteDb(storePath, { write: isWriteCmd, readOnly: Boolean(readOnlyList) });
  if (!isWriteCmd) {
    try {
      db.exec('BEGIN');
      try {
        assertWorkspaceSchema(db);
        const ctx = (readOnlyList && readSqliteListContext(db, storePath, readOnlyList)) ||
          readSqliteContext(db, storePath);
        if (keepReadTransaction) {
          ctx.inTransaction = true;
          ctx.readTransaction = true;
        } else {
          db.exec('COMMIT');
        }
        return ctx;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
        throw err;
      }
    } catch (err) {
      db.close();
      throw err;
    }
  }

  try {
    beginWorkspaceWrite(db, storePath, assertWritableWorkspace);
    const ctx = readSqliteContext(db, storePath);
    ctx.inTransaction = true;
    ctx.needsInitSeed = !ctx.initialized;
    return ctx;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
    db.close();
    throw err;
  }
}

const SQLITE_TABLE_WRITERS = {
  projects: { defaultPosition: 'prepend' },
  people: { defaultPosition: 'append' },
  work_items: { defaultPosition: 'prepend' },
  worklogs: { defaultPosition: 'prepend' },
  files: { defaultPosition: 'prepend' },
  milestones: { defaultPosition: 'append' },
  risks: { defaultPosition: 'prepend' },
  notes: { defaultPosition: 'prepend' },
  report_snapshots: { defaultPosition: 'prepend' },
  meetings: { defaultPosition: 'prepend' },
  contracts: { defaultPosition: 'prepend' },
};

const FTS_INDEXED_TABLES = new Set([
  'work_items',
  'meetings',
  'notes',
  'signals',
  'contracts',
  'files',
  'milestones',
  'risks',
]);

function commitSqliteMutation(ctx, tableWrites = {}, resultBeforeCommit) {
  const { db, data, storePath } = ctx;
  if (ctx.pendingTemporaryPeople?.length) {
    const { people: explicitPeople, ...otherWrites } = tableWrites;
    tableWrites = { people: [...(explicitPeople || []), ...ctx.pendingTemporaryPeople], ...otherWrites };
  }
  const setMeta = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const startedHere = !ctx.inTransaction;
  if (startedHere) db.exec('BEGIN IMMEDIATE');
  try {
    const pending = db.prepare("SELECT value FROM meta WHERE key = 'migration_pending'").get();
    if (pending?.value) throw new Error('数据库目录迁移尚未完成，已阻止对目标库写入，请先恢复迁移。');
    const migRow = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get();
    if (
      migRow?.value &&
      String(migRow.value).trim() &&
      (!storePath || normalizeComparePath(String(migRow.value).trim()) !== normalizeComparePath(storePath))
    ) {
      throw new Error(
        `目标数据库已迁移至新位置（${String(migRow.value).trim()}），已阻止向旧目录副本写入，请重试命令以读取最新配置。`
      );
    }
    if (startedHere && ctx.initialized && typeof data.workspaceUid === 'string' && data.workspaceUid.trim()) {
      const curUidRow = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get();
      const curUid = typeof curUidRow?.value === 'string' ? curUidRow.value.trim() : '';
      if (curUid && curUid !== data.workspaceUid.trim()) {
        throw new Error(
          `工作区实例身份已变更（当前数据库 ${curUid} 与待写入快照 ${data.workspaceUid.trim()} 不属于同一工作区，可能刚完成导入替换或清空重置），已拒绝跨工作区写入。`
        );
      }
    }
    if (ctx.needsInitSeed) {
      const defaults = createEmptyData();
      defaults.people.forEach((p, idx) => {
        upsertPerson(db, p, idx);
      });
      if (data.workspaceConfig && typeof data.workspaceConfig === 'object') {
        setMeta.run('workspace_config', JSON.stringify(data.workspaceConfig));
      }
      setMeta.run(
        'ui_state',
        JSON.stringify({ theme: data.theme, tabs: data.tabs, activeTabId: data.activeTabId, hoursPerDay: data.hoursPerDay || 8 })
      );
      setMeta.run('initialized', '1');
    }

    for (const [table, rows] of Object.entries(tableWrites)) {
      if (table === 'sequences' || table === 'deletes') continue;
      if (!Array.isArray(rows) || rows.length === 0) continue;
      const writer = SQLITE_TABLE_WRITERS[table];
      if (!writer) throw new Error(`不支持的局部表写入: ${table}`);

      const bounds = db.prepare(`SELECT MIN(sort_order) AS minOrder, MAX(sort_order) AS maxOrder FROM ${table}`).get();
      let nextMin = typeof bounds?.minOrder === 'number' ? bounds.minOrder - 1 : 0;
      let nextMax = typeof bounds?.maxOrder === 'number' ? bounds.maxOrder + 1 : 0;
      for (const row of rows) {
        const sortOrder = writer.defaultPosition === 'append' ? nextMax++ : nextMin--;
        if (table === 'people') upsertPerson(db, row, sortOrder);
        else if (table === 'projects') upsertProject(db, row, sortOrder);
        else if (table === 'work_items') upsertWorkItem(db, row, sortOrder);
        else if (table === 'worklogs') {
          assertWorklogChangeInTransaction(db, row, { deletedItemIds: tableWrites.deletes?.work_items || [] });
          upsertWorklog(db, row, sortOrder);
        }
        else if (table === 'meetings') upsertMeeting(db, row, sortOrder);
        else if (table === 'files') upsertFile(db, row, sortOrder);
        else if (table === 'milestones') upsertMilestone(db, row, sortOrder);
        else if (table === 'contracts') upsertContract(db, row, sortOrder);
        else if (Object.hasOwn(ancillaryCreateDDL, table)) upsertAncillary(db, table, row, sortOrder);
        else throw new Error(`不支持的局部表写入: ${table}`);
      }
    }

    if (tableWrites.deletes && typeof tableWrites.deletes === 'object') {
      for (const [table, ids] of Object.entries(tableWrites.deletes)) {
        if (!SQLITE_TABLE_WRITERS[table] || !Array.isArray(ids) || ids.length === 0) continue;
        const delStmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
        for (const id of ids) {
          if (typeof id === 'string' && id) {
            if (table === 'projects') deleteProject(db, id);
            else if (table === 'people') deletePerson(db, id);
            else if (table === 'worklogs') deleteWorklog(db, id);
            else if (table === 'work_items') deleteWorkItem(db, id);
            else if (table === 'meetings') deleteMeeting(db, id);
            else if (table === 'files') deleteFileReference(db, id);
            else if (table === 'milestones') deleteMilestone(db, id);
            else if (Object.hasOwn(ancillaryCreateDDL, table)) deleteAncillary(db, table, id);
            else if (table === 'contracts') deleteContract(db, id);
            else delStmt.run(id);
          }
        }
      }
    }

    const seqSet = new Set(Array.isArray(tableWrites.sequences) ? tableWrites.sequences : []);
    if (Array.isArray(tableWrites.contracts) && tableWrites.contracts.length > 0) {
      let maxMod = Number(data.idSequences?.MOD || 0);
      for (const c of data.contracts || []) {
        for (const m of c.modules || []) {
          const mm = /^MOD-(\d+)$/.exec(String(m?.id || ''));
          if (mm) maxMod = Math.max(maxMod, Number(mm[1]));
        }
      }
      if (!data.idSequences) data.idSequences = {};
      if (maxMod > 0) data.idSequences.MOD = maxMod;
      seqSet.add('MOD');
    }
    if (seqSet.size > 0) {
      const getMetaStmt = db.prepare('SELECT value FROM meta WHERE key = ?');
      for (const prefix of seqSet) {
        const key = `seq:${prefix}`;
        const localVal = Number(data.idSequences?.[prefix] || 0);
        const currRow = getMetaStmt.get(key);
        const finalVal = Math.max(Number(currRow?.value || 0), localVal);
        setMeta.run(key, String(finalVal));
      }
    }

    const wsUidRow = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get();
    if (!wsUidRow?.value || !String(wsUidRow.value).trim()) {
      const generatedUid = `ws_${crypto.randomUUID()}`;
      setMeta.run('workspace_uid', generatedUid);
      data.workspaceUid = generatedUid;
    } else {
      data.workspaceUid = String(wsUidRow.value).trim();
    }
    const ftsChanges = {};
    for (const table of FTS_INDEXED_TABLES) {
      const changed = Array.isArray(tableWrites[table]) ? tableWrites[table].map((row) => row.id) : [];
      const deleted = Array.isArray(tableWrites.deletes?.[table]) ? tableWrites.deletes[table] : [];
      if (changed.length || deleted.length) ftsChanges[table] = [...changed, ...deleted];
    }
    if (Object.keys(ftsChanges).length) syncWorkspaceFts(db, ftsChanges);
    setMeta.run('updated_at', new Date().toISOString());
    const revRow = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get();
    const nextRevision = (Number(revRow?.value || '0') || 0) + 1;
    setMeta.run('revision', String(nextRevision));
    // Read any versioned return value while the same write transaction still
    // owns its SQLite snapshot. After COMMIT another client may write again.
    const result = resultBeforeCommit?.(db, data);
    db.exec('COMMIT');
    ctx.inTransaction = false;
    ctx.initialized = true;
    ctx.needsInitSeed = false;
    ctx.pendingTemporaryPeople = [];
    data.revision = nextRevision;
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
    ctx.inTransaction = false;
    throw err;
  }
}

function allocateId(data, prefix, list, pad = 3) {
  if (!data.idSequences) data.idSequences = {};
  let maxNum = Number(data.idSequences[prefix] || 0);
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  for (const item of list) {
    const m = re.exec(String(item?.id || ''));
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const next = maxNum + 1;
  data.idSequences[prefix] = next;
  return `${prefix}-${String(next).padStart(pad, '0')}`;
}

function parseArgs(argv) {
  const positional = [];
  const provided = new Set();
  const flags = {
    json: false,
    all: false,
    help: false,
    days: 14,
    data: null,
    project: null,
    id: null,
    title: null,
    name: null,
    client: null,
    root: null,
    type: '任务',
    priority: null,
    summary: null,
    status: null,
    owner: 'U-ME',
    person: 'U-ME',
    date: todayLocalStr(),
    time: null,
    hours: null,
    note: null,
    text: null,
    from: null,
    to: null,
    item: '',
    meeting: '',
    meetings: null,
    items: null,
    occurrence: '',
    frequency: '',
    until: '',
    calendar: null,
    pinned: null,
    'completed-at': null,
    reason: '',
    dept: '项目组',
    role: '项目经理',
    phase: null,
    deliverables: null,
    kind: null,
    level: null,
    probability: null,
    mitigation: null,
    due: null,
    start: null,
    end: null,
    content: null,
    'content-file': null,
    'if-version': null,
    'if-revision': null,
    'workspace-uid': null,
    children: null,
    worklogs: null,
    confirm: null,
    tags: null,
    range: 'week',
    budget: null,
    category: null,
    'entry-type': null,
    parent: null,
    contract: null,
    module: null,
    scope: null,
    risk: null,
    code: null,
    version: null,
    vendor: null,
    direction: 'receivable',
    total: null,
    paid: null,
    'sign-date': null,
    file: null,
    replace: null,
    'installments-file': null,
    actor: 'CLI',
    source: 'cli',
  };

  const valueFlags = new Set([
    '--days',
    '--data',
    '--project',
    '--id',
    '--title',
    '--name',
    '--client',
    '--root',
    '--type',
    '--priority',
    '--summary',
    '--status',
    '--owner',
    '--person',
    '--date',
    '--time',
    '--hours',
    '--note',
    '--text',
    '--from',
    '--to',
    '--item',
    '--meeting',
    '--meetings',
    '--items',
    '--occurrence',
    '--frequency',
    '--until',
    '--holiday-policy',
    '--calendar',
    '--pinned',
    '--completed-at',
    '--reason',
    '--dept',
    '--role',
    '--phase',
    '--deliverables',
    '--kind',
    '--level',
    '--probability',
    '--mitigation',
    '--due',
    '--start',
    '--end',
    '--content',
    '--content-file',
    '--if-version',
    '--if-revision',
    '--workspace-uid',
    '--children',
    '--worklogs',
    '--confirm',
    '--tags',
    '--range',
    '--budget',
    '--category',
    '--entry-type',
    '--parent',
    '--contract',
    '--module',
    '--scope',
    '--code',
    '--version',
    '--vendor',
    '--direction',
    '--total',
    '--paid',
    '--sign-date',
    '--file',
    '--replace',
    '--installments-file',
    '--actor',
    '--source',
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--json') flags.json = true;
    else if (arg === '--all') flags.all = true;
    else if (arg === '--restore-series') {
      provided.add('restore-series');
      flags['restore-series'] = true;
    }
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg === '--risk' || arg.startsWith('--risk=')) {
      provided.add('risk');
      if (arg.startsWith('--risk=')) {
        flags.risk = arg.slice('--risk='.length);
      } else {
        const nextArg = argv[i + 1];
        if (nextArg !== undefined && /^(true|false|1|0)$/i.test(String(nextArg).trim())) {
          flags.risk = nextArg;
          i += 1;
        } else {
          flags.risk = 'true';
        }
      }
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq >= 0 ? arg.slice(0, eq) : arg;
      if (!valueFlags.has(key)) throw new Error(`未知参数: ${key}`);
      const val = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (val === undefined) throw new Error(`参数 ${key} 缺少值`);
      const prop = key.slice(2);
      provided.add(prop);
      if (prop === 'days') flags.days = Number(val);
      else if (prop === 'hours') {
        const trimmed = String(val).trim();
        flags.hours = trimmed === '' || trimmed === 'null' ? null : Number(trimmed);
      } else flags[prop] = val;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags, provided };
}

function parseNoteLinkIds(value, records, flagName) {
  const text = String(value ?? '').trim();
  if (!text || text === 'none') return [];
  const ids = [...new Set(text.split(/[,，\s]+/).filter(Boolean))];
  const known = new Set((records || []).map((record) => record.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length) throw new Error(`${flagName} 关联对象不存在: ${missing.join(', ')}`);
  return ids;
}

function assertOneOf(val, allowed, flagName) {
  if (!allowed.includes(val)) {
    throw new Error(`无效参数 ${flagName}: ${val}（须为 ${allowed.join('|')}）`);
  }
  return val;
}

function parseBooleanFlag(val, flagName) {
  if (typeof val === 'boolean') return val;
  const clean = String(val ?? '').trim().toLowerCase();
  if (clean === 'true' || clean === '1') return true;
  if (clean === 'false' || clean === '0') return false;
  throw new Error(`无效参数 ${flagName}: ${val}（须为 true|false）`);
}

function resolveContractModulePatch(data, flags, provided, existing = {}) {
  const contracts = data.contracts || [];
  let contractId = existing.contractId || '';
  let contractModuleId = existing.contractModuleId || '';
  let contractScope = existing.contractScope;
  let matchedContract = null;
  let matchedModule = null;

  if (provided.has('contract')) {
    const rawC = String(flags.contract ?? '').trim();
    if (!rawC || rawC === 'none') {
      contractId = '';
      contractModuleId = '';
    } else {
      matchedContract = contracts.find((c) => c.id === rawC) ?? null;
      if (!matchedContract) throw new Error(`合同不存在: ${rawC}`);
      contractId = matchedContract.id;
      if (contractModuleId && !(matchedContract.modules || []).some((m) => m.id === contractModuleId)) {
        contractModuleId = '';
      }
    }
  }

  if (provided.has('module')) {
    const rawM = String(flags.module ?? '').trim();
    if (!rawM || rawM === 'none') {
      contractModuleId = '';
    } else {
      const hit = resolveWorklogContractSelection(contracts, contractId, rawM, provided.has('contract'));
      if (!hit.ok) throw new Error(describeWorklogContractSelectionError(hit.code, contractId, rawM));
      matchedContract = hit.contract;
      matchedModule = hit.module;
      contractId = hit.contract.id;
      contractModuleId = hit.module.id;
    }
  } else if (contractModuleId) {
    const hit = findContractAndModule(contracts, contractId, contractModuleId);
    matchedContract = hit.contract;
    matchedModule = hit.module;
  }

  if (provided.has('scope')) {
    contractScope = assertOneOf(String(flags.scope ?? '').trim(), VALID_CONTRACT_SCOPES, '--scope');
  } else if (provided.has('module') && matchedModule) {
    contractScope = matchedModule.scope === 'out' ? 'out' : 'in';
  } else if (provided.has('contract')) {
    contractScope = contractId ? 'in' : 'out';
  }

  return { contractId, contractModuleId, contractScope, matchedContract, matchedModule };
}

function assertWorkItemDateSpan(startDate, endDate) {
  if (startDate && endDate && startDate > endDate) {
    throw new Error(`开始日期 (${startDate}) 不能晚于结束日期 (${endDate})`);
  }
}

function normalizeHoursInput(hoursVal) {
  if (!isValidWorklogHours(hoursVal)) {
    throw new Error('--hours 须大于 0 且不超过 24，或填写 null');
  }
  return hoursVal;
}

function recalcProjectUsedDays(data, projectId, hpd) {
  if (!projectId) return null;
  const proj = data.projects.find((p) => p.id === projectId);
  if (!proj) return null;
  proj.usedDays = hoursToPersonDays(sumActualProjectHours(data.worklogs, projectId), hpd);
  return proj;
}

function validateWriteContext(data, flags, provided, cmd) {
  if (provided.has('actor') && !String(flags.actor || '').trim()) {
    throw new Error('--actor 不能为空');
  }
  const actor = String(flags.actor || 'CLI').trim();
  const source = assertOneOf(flags.source, VALID_SOURCES, '--source');

  const clearsReportProject = cmd === 'reports update' && flags.project === 'none';
  if (provided.has('project') && flags.project !== '' && !clearsReportProject) {
    if (!data.projects.some((p) => p.id === flags.project)) {
      throw new Error(`项目不存在: ${flags.project}`);
    }
  }
  if (provided.has('owner') && flags.owner !== '') {
    if (!data.people.some((p) => p.id === flags.owner)) {
      throw new Error(`人员不存在: ${flags.owner}`);
    }
  }
  if (provided.has('person') && flags.person !== '') {
    if (!data.people.some((p) => p.id === flags.person)) {
      throw new Error(`人员不存在: ${flags.person}`);
    }
  }
  if (provided.has('item') && flags.item !== '') {
    if (!data.workItems.some((w) => w.id === flags.item)) {
      throw new Error(`事项不存在: ${flags.item}`);
    }
  }

  return { actor, source };
}

function printHelp() {
  console.log(`PM Book Local Core CLI (SQLite 同源业务核心)

用法:
  pmbook <domain> <action> [options]

查询与分析命令:
  db path [--json]                             查看当前解析到的目标数据库路径、来源与存在状态
  config project-base [--root <现有目录>] [--json]  查看或设置本机项目文件夹上级目录
  config move-home --root <空目录> [--json]       退出应用后迁移完整数据目录
  config use-home --root <已有数据目录> [--json]  退出应用后切换已有完整数据目录
  projects list [--all] [--json]               列出活跃(或含已归档)项目
  people list [--all] [--json]                 列出共享人员池（默认活跃项目成员）
  people load [--all] [--json]                 汇总本周(或全部)已登记工时负荷
  items list [--project P-001] [--json]        查询事项台账
  items delete-preview --id WI-001 [--json]     查看删除影响及需确认的工作区版本
  items stale [--days 14] [--json]             查询长期未推进活跃事项
  contracts list [--project P-001] [--json]    查询合同台账
  contracts modules --contract <CT-001> [--json]
                                               查看合同多级功能模块树
  milestones list [--project P-001] [--json]   查询里程碑与阶段节点
  risks list [--project P-001] [--json]        查询风险、问题与决策台账 (RAID)
  notes list [--project P-001] [--meeting MTG-001] [--item WI-001] [--json]  查询自由笔记
  reports list [--project P-001] [--kind daily|weekly|monthly|other] [--json]  查询报告和版本
  reports get --id <报告ID> [--json]            读取正文、版本及原始来源
  meetings list [--project P-001] [--json]     查询会议及未关闭遗留数
  worklogs list [--from DATE] [--to DATE] [--json] 查询工作记录
  resources inventory [--project P-001] [--json]   盘点本地资料与失联引用
  reports preview [--json]                     生成本周带来源引用的周报草稿
  search <keyword> [--project P-001] [--json]  跨业务域全局全文检索 (FTS5)
  analytics summary [--project P-001] [--range day|week|month|year|all] [--person U-ME] [--json]
                                               汇总工时、人天、加班(>8h)、合同内外、工时类别及功能模块归集

写入与改写命令 (桌面端关闭或打开时均可直接写入同一 SQLite 数据库，行级事务 + revision 递增):
  db upgrade [--json]                          将当前关系型数据库向前升级至本版结构
  projects create --name <名称> [--client <甲方>] [--root <本地目录>] [--json]
  people create --name <姓名> [--dept <部门>] [--json]
  items create --title <标题> [--project P-001] [--type 需求|任务] [--parent WI-001] [--due YYYY-MM-DD] [--contract CT-001] [--module MOD-001] [--scope in|out] [--risk] [--priority 高|中|低] [--owner U-ME] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--json]
  items create --title <标题> --frequency weekly|monthly --start YYYY-MM-DD [--until YYYY-MM-DD] [--calendar true|false] [--parent WI-001] [--project P-001] [--json]  新建周期任务
                                               标题/描述中的 @人员 会加入任务参与人
  items update --id <WI-001> [--title <新标题>] [--summary <新需求描述>] [--type <类型>] [--parent WI-001|none] [--due YYYY-MM-DD|none] [--contract CT-001|none] [--module MOD-001|none] [--scope in|out] [--risk true|false] [--priority 高|中|低] [--status <状态>] [--reason <终止原因>] [--owner U-XX] [--project P-XXX] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--json]
  items update --id <WI-001> [--pinned true|false] [--frequency weekly|monthly] [--start YYYY-MM-DD] [--until YYYY-MM-DD|none] [--calendar true|false]  修改置顶或周期规则
  items complete --id <WI-001> --occurrence YYYY-MM-DD [--completed-at <完成时间>] [--note <说明>] [--json]  记录周期任务某一期完成事实
  items convert --id <WI-001> --to <需求|任务> [--json]
  items delete --id WI-001 --workspace-uid UID --if-revision N --children keep|delete --worklogs keep|delete --confirm true [--json]
                                               原子删除事项；保留本地原文件
  items progress --id <WI-001> --text <进展说明> [--json]
                                               进展中的 @人员 会加入任务参与人
  items status --id <WI-001> --status <状态> [--reason <终止原因>] [--json]
  contracts create --project <P-001> --name <名称> [--code <编号>] [--vendor <对方>] [--direction receivable|payable] [--total <总额>] [--paid <已付>] [--sign-date YYYY-MM-DD] [--version V1.0] [--json]
  contracts update --id <CT-001> [--project P-001] [--name <名称>] [--code <编号>] [--vendor <对方>] [--direction receivable|payable] [--total <总额>] [--paid <已付>] [--sign-date YYYY-MM-DD] [--version V1.0] [--installments-file <路径>] [--json]
  contracts modules-import --contract <CT-001> --file <modules.json> [--replace true|false] [--json]
  milestones create --project <P-001> --title <标题> [--contract CT-001] [--module MOD-001] [--phase <阶段>] [--date YYYY-MM-DD] [--owner U-ME] [--deliverables <交付物>] [--note <备注>] [--json]
  milestones update --id <MS-001> [--contract CT-001|none] [--module MOD-001|none] [--title ...] [--status 未开始|进行中|已完成|已延期] [--date YYYY-MM-DD] [--phase ...] [--deliverables ...] [--note ...] [--json]
  risks create --project <P-001> --title <标题> [--kind 风险|问题|决策] [--level 高|中|低] [--probability 高|中|低] [--mitigation <应对措施>] [--owner U-ME] [--item WI-001] [--due YYYY-MM-DD] [--json]
  risks update --id <RSK-001> [--title ...] [--status 开放|应对中|已缓解|已关闭] [--level 高|中|低] [--probability 高|中|低] [--mitigation ...] [--json]
  notes create --title <标题> [--project P-001] [--content <文本>] [--tags <标签1,标签2>] [--meetings <ID,ID>] [--items <ID,ID>] [--json]
  notes update --id <笔记ID> [--meetings <ID,ID|none>] [--items <ID,ID|none>] [--json]  修改关联
  reports create --title <标题> [--kind daily|weekly|monthly|other] [--project P-001] [--content <文本>|--content-file <路径>] [--json]
  reports update --id <报告ID> --if-version <版本> [--title <标题>] [--kind daily|weekly|monthly|other] [--project P-001|none] [--content <文本>|--content-file <路径>] [--tags <标签1,标签2>] [--json]
  worklogs add --note <内容> (--item WI-001 | --meeting MTG-001) [--occurrence YYYY-MM-DD] [--project P-001] [--contract CT-001] [--module MOD-001] [--scope in|out|auto] [--date YYYY-MM-DD] [--hours 2] [--person U-ME] [--json]
  worklogs update --id <WL-001> [--hours 3] [--date YYYY-MM-DD] [--note <内容>] [--project P-001] [--person U-ME] [--item WI-001 | --meeting MTG-001] [--occurrence YYYY-MM-DD] [--contract CT-001|none] [--module MOD-001|none] [--scope in|out|auto] [--json]
  worklogs delete --id <WL-001> [--json]
  meetings create --title <标题> [--date YYYY-MM-DD] [--time HH:mm] [--frequency daily|weekly|monthly] [--until YYYY-MM-DD] [--holiday-policy none|next_workday|prev_workday|skip] [--project P-001] [--summary <会议摘要>] [--note <纪要>] [--json]
  meetings update --id <MTG-001> [--project P-001|none] [--occurrence YYYY-MM-DD] [--title <标题>] [--date YYYY-MM-DD] [--time HH:mm|none] [--frequency daily|weekly|monthly|none] [--until YYYY-MM-DD|none] [--holiday-policy none|next_workday|prev_workday|skip] [--restore-series] [--summary <会议摘要>] [--note <纪要>] [--json]

提及人员: 在支持的正文中使用 @姓名；未知姓名随业务记录保存为临时人员，同名歧义请使用 @姓名(部门或岗位)。

写入审计选项:
  --actor <操作者>                             记录 createdBy / 推进操作者（默认 CLI）
  --source <cli|ai|import|manual>              记录写入来源（默认 cli）

全局选项:
  --data <path>                                指定 SQLite 数据库路径（优先级最高）
  --json                                       以结构化 JSON 输出

环境变量与默认库解析顺序:
  PMBOOK_DATA / PMBOOK_DB                      未传 --data 时优先读取环境变量指定的数据库路径；
  PMBOOK_HOME / 已选数据目录 / ~/.pmbook          优先读取数据目录中 config.json 里的 dbDir；
                                               未配置时使用该数据目录下的 pmbook.db`);
}

function output(payload, flags, textPrinter) {
  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (textPrinter) {
    textPrinter(payload);
  } else {
    console.log(JSON.stringify(payload, null, 2));
  }
}

function main() {
  const { positional, flags, provided } = parseArgs(process.argv.slice(2));
  const rawCmd = positional.join(' ').trim();
  const cmd = positional[0] === 'search' ? 'search' : positional.slice(0, 2).join(' ').trim();
  if (flags.help || !rawCmd || cmd === 'help') {
    printHelp();
    return;
  }

  if (cmd === 'config move-home') {
    if (!provided.has('root') || !String(flags.root || '').trim()) throw new Error('请提供 --root <现有空目录>');
    const result = homeLocation.moveHome(flags.root.trim());
    output(result, flags, (value) => {
      console.log(`完整数据目录已切换至 ${value.homeDir}；原目录保留以便核对。`);
    });
    return;
  }

  if (cmd === 'config use-home') {
    if (!provided.has('root') || !String(flags.root || '').trim()) throw new Error('请提供 --root <已有数据目录>');
    const result = homeLocation.useHome(flags.root.trim());
    output(result, flags, (value) => console.log(`已切换到已有数据目录 ${value.homeDir}，未合并两个工作区。`));
    return;
  }

  if (cmd === 'config project-base') {
    const home = getPmbookHome();
    const projectBaseDir = withCliMigrationLock(home, () => {
      const configPath = path.join(home, 'config.json');
      let config = {};
      if (fs.existsSync(configPath)) {
        config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('本机配置文件无效，未修改。');
      }
      if (provided.has('root')) {
        if (!String(flags.root || '').trim()) throw new Error('请提供 --root <现有目录>');
        const root = fs.realpathSync(path.resolve(flags.root.trim()));
        if (!fs.statSync(root).isDirectory()) throw new Error('项目文件夹上级目录必须是现有文件夹。');
        config.projectBaseDir = root;
        delete config.migratedAt;
        delete config.migratedFrom;
        writeCliHomeConfigAtomic(home, config);
      }
      return typeof config.projectBaseDir === 'string' ? config.projectBaseDir : '';
    });
    output({ projectBaseDir }, flags, (result) => console.log(`本机项目文件夹上级目录: ${result.projectBaseDir || '未设置'}`));
    return;
  }

  const writeCommands = new Set([
    'db upgrade',
    'projects create',
    'people create',
    'items create',
    'items update',
    'items convert',
    'items delete',
    'items progress',
    'items status',
    'items complete',
    'contracts create',
    'contracts update',
    'contracts modules-import',
    'milestones create',
    'milestones update',
    'risks create',
    'risks update',
    'notes create',
    'notes update',
    'reports create',
    'reports update',
    'worklogs add',
    'worklogs update',
    'worklogs delete',
    'meetings create',
    'meetings update',
  ]);
  const readOnlyList = cmd === 'worklogs list' ? { kind: 'worklogs', filters: flags }
    : cmd === 'items list' ? { kind: 'items', filters: flags }
      : cmd === 'analytics summary' ? { kind: 'analytics', filters: flags, personProvided: provided.has('person') }
        : cmd === 'search' ? { kind: 'search', filters: flags, keyword: (positional.slice(1).join(' ').trim() || flags.text || '').trim() }
          : null;
  const target = resolveTargetStore(flags.data, { readOnly: Boolean(readOnlyList) });
  assertSqliteTarget(target.dbPath);
  if (target.warning) {
    console.error(target.warning);
  }

  if (cmd === 'db upgrade' && !target.exists) throw new Error('数据库不存在，已停止升级。');

  if (cmd === 'db path') {
    const payload = {
      dbPath: target.dbPath,
      source: target.source,
      exists: target.exists,
      unavailable: Boolean(target.unavailable),
      ambiguous: Boolean(target.ambiguous),
      candidates: target.candidates || [],
    };
    output(payload, flags, (info) => {
      console.log(`当前目标数据库: ${info.dbPath}`);
      console.log(`- 解析来源: ${info.source}`);
      console.log(`- 文件存在: ${info.exists ? '是' : '否'}`);
      if (info.unavailable) {
        console.log(`- 状态异常: 自定义目录当前不可访问（已阻止静默回退到旧默认库）`);
      }
    });
    return;
  }

  const isWriteCmd = writeCommands.has(cmd);
  if (target.unavailable) {
    const reason = target.dirExists
      ? `配置目录 ${target.configuredDir || path.dirname(target.dbPath)} 存在，但其中缺少 ${DB_FILENAME} 文件`
      : `配置的自定义数据库目录当前不可访问：${target.configuredDir || path.dirname(target.dbPath)}`;
    throw new Error(
      `检测到 ${target.source} ${reason}。为防止误新建空库或回退旧默认库已中止，请检查外部磁盘挂载状态、恢复数据库文件，或通过 --data 明确指定数据库路径。`
    );
  }
  if (isWriteCmd && target.pmbookHome && target.source === 'pmbook-home-default') {
    ensurePmbookHomeDirs(target.pmbookHome);
  }
  const dataPath = target.dbPath;
  if (cmd === 'db upgrade') {
    if (fs.statSync(dataPath).size === 0) throw new Error('数据库尚未初始化，已停止升级。');
    const check = openSqliteDb(dataPath, { write: false, readOnly: true });
    try {
      const hasMeta = check.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'").get();
      const initialized = hasMeta && check.prepare("SELECT value FROM meta WHERE key='initialized'").get();
      if (initialized?.value !== '1') throw new Error('数据库尚未初始化，已停止升级。');
    } finally { check.close(); }
  }
  const ctx = loadStoreForCommand(dataPath, isWriteCmd, readOnlyList, cmd === 'analytics summary' || cmd === 'search');
  const { data } = ctx;
  const today = todayLocalStr();
  const week = getWeekRange(today);
  const hpd = Number(data.hoursPerDay) > 0 ? Number(data.hoursPerDay) : 8;

  try {
    const audit = isWriteCmd ? validateWriteContext(data, flags, provided, cmd) : { actor: 'CLI', source: 'cli' };
    const { actor, source } = audit;
    const mentionFields = {
      'items create': ['title', 'summary'], 'items update': ['title', 'summary'], 'items progress': ['text'],
      'worklogs add': ['note'], 'worklogs update': ['note'],
      'meetings create': ['note', 'summary'], 'meetings update': ['note', 'summary'],
      'risks create': ['mitigation'], 'risks update': ['mitigation'],
      'notes create': ['content'], 'reports create': ['content'], 'reports update': ['content'],
    }[cmd] || [];
    for (const field of mentionFields) {
      if (provided.has(field) && typeof flags[field] === 'string') flags[field] = prepareCliMentionText(ctx, flags[field]);
    }

    if (cmd === 'db upgrade') {
      commitSqliteMutation(ctx);
      output({ ok: true, dbPath: dataPath, workspaceUid: data.workspaceUid, revision: data.revision }, flags,
        (result) => console.log(`数据库已校验并升级：${result.dbPath}`));
    } else if (cmd === 'projects list') {
      const list = flags.all ? data.projects : data.projects.filter((p) => !p.archived);
      output(list, flags, (rows) => {
        console.log(`项目列表（共 ${rows.length} 个）`);
        rows.forEach((p) => console.log(`- ${p.id} [${p.archived ? '已归档' : p.health}] ${p.name} (${p.myRole}) ${p.rootPath || ''}`));
      });
    } else if (cmd === 'projects create') {
      if (!String(flags.name || '').trim()) throw new Error('请提供 --name <项目名称>');
      const projectRoot = String(flags.root || '').trim();
      if (projectRoot) {
        const ignoreCase = process.platform === 'win32' || process.platform === 'darwin';
        const rootKey = normalizeComparePath(projectRoot);
        const configuredBase = readCliHomeSettingsObject(getPmbookHome()).projectBaseDir;
        const base = typeof configuredBase === 'string' ? configuredBase.trim() : '';
        if (base && projectDirectoryKey(rootKey, ignoreCase) === projectDirectoryKey(normalizeComparePath(base), ignoreCase)) {
          throw new Error('请选择上级目录中的独立项目文件夹，不能直接使用项目上级目录');
        }
        const existing = data.projects.map((project) => ({ ...project, rootPath: project.rootPath ? normalizeComparePath(project.rootPath) : '' }));
        const conflict = findProjectDirectoryConflict(rootKey, existing, '', ignoreCase);
        if (conflict) throw new Error(`目录与项目「${conflict.name}」的目录重叠，请选择独立文件夹`);
      }
      const id = allocateId(data, 'P', data.projects);
      let budgetDays = null;
      if (provided.has('budget') && String(flags.budget ?? '').trim() !== '') {
        const bNum = Number(flags.budget);
        if (!Number.isFinite(bNum) || bNum <= 0) throw new Error('--budget 须为大于 0 的数字');
        budgetDays = bNum;
      }
      const proj = {
        id,
        code: `PRJ-${id.slice(2)}`,
        name: flags.name.trim(),
        client: flags.client || '内部项目',
        myRole: flags.role || '项目经理',
        phase: '启动筹备',
        progress: 0,
        health: '正常',
        pinned: false,
        color: '#3B5BDB',
        rootPath: flags.root || '',
        budgetDays,
        usedDays: 0,
        nextMilestone: '待设定阶段里程碑',
        members: [{ personId: 'U-ME', role: flags.role || '项目经理', since: today }],
        archived: false,
        createdBy: actor,
        source,
      };
      data.projects.unshift(proj);
      commitSqliteMutation(ctx, { projects: [proj], sequences: ['P'] });
      output({ ok: true, project: proj }, flags, () => console.log(`已创建项目 ${proj.id} · ${proj.name}`));
    } else if (cmd === 'people list') {
      const sharedPeople = selectPeople(data.people, flags.all ? { status: 'all', includeExternal: true } : undefined);
      output(sharedPeople, flags, (rows) => {
        console.log(`共享人员池（共 ${rows.length} 人）`);
        rows.forEach((p) => console.log(`- ${p.id} ${p.name} (${p.dept || '未分组'} · ${p.title || ''})`));
      });
    } else if (cmd === 'people create') {
      if (!String(flags.name || '').trim()) throw new Error('请提供 --name <成员姓名>');
      const id = allocateId(data, 'U', data.people, 2);
      const cleanName = flags.name.trim();
      const person = {
        id,
        name: cleanName,
        short: cleanName.slice(0, 1),
        title: '项目成员',
        dept: flags.dept || '项目组',
        capacityHours: 40,
        tags: ['协作成员'],
        createdBy: actor,
        source,
      };
      data.people.push(person);
      commitSqliteMutation(ctx, { people: [person], sequences: ['U'] });
      output({ ok: true, person }, flags, () => console.log(`已添加成员 ${person.id} · ${person.name}`));
    } else if (cmd === 'people load') {
      const targetLogs = flags.all ? data.worklogs : data.worklogs.filter((l) => isDateInWeek(l.date, today));
      const map = new Map();
      for (const p of data.people) {
        map.set(p.id, { id: p.id, name: p.name, dept: p.dept || '', external: Boolean(p.external), capacityHours: Number(p.capacityHours || 0), loggedHours: 0, loggedDays: 0 });
      }
      for (const l of targetLogs) {
        if (l.entryType === 'planned' || l.entryType === 'prefill') continue;
        if (typeof l.hours !== 'number' || !Number.isFinite(l.hours)) continue;
        if (!map.has(l.personId)) map.set(l.personId, { id: l.personId, name: l.personId, dept: '', external: false, capacityHours: 40, loggedHours: 0, loggedDays: 0 });
        map.get(l.personId).loggedHours += l.hours;
      }
      const rows = [...map.values()]
        .filter((r) => !r.external || r.loggedHours > 0)
        .map((r) => ({ ...r, loggedHours: Number(r.loggedHours.toFixed(1)), loggedDays: Number((r.loggedHours / hpd).toFixed(2)) }))
        .sort((a, b) => b.loggedHours - a.loggedHours || a.id.localeCompare(b.id));
      output(rows, flags, (list) => {
        console.log(`人员已登记工时负荷 [${flags.all ? '全部历史' : `本周 ${week.label}`}]（共 ${list.length} 人）`);
        list.forEach((r) => console.log(`- ${r.name}: ${r.loggedHours.toFixed(1)}h (${r.loggedDays.toFixed(2)} 人天)`));
      });
    } else if (cmd === 'items delete-preview') {
      if (!flags.id) throw new Error('请提供 --id <事项编号>');
      const preview = workItemDeletionPreview(data, flags.id);
      output({ ...preview, workspaceUid: data.workspaceUid, revision: data.revision }, flags);
    } else if (cmd === 'items delete') {
      if (!flags.id || !provided.has('workspace-uid') || !provided.has('if-revision') ||
          !provided.has('children') || !provided.has('worklogs') || !provided.has('confirm')) {
        throw new Error('请先运行 items delete-preview，并明确提供 --workspace-uid、--if-revision、--children、--worklogs 和 --confirm true');
      }
      const revisionText = String(flags['if-revision'] ?? '');
      if (!/^\d+$/.test(revisionText) || !Number.isSafeInteger(Number(revisionText)) ||
          !data.workspaceUid || flags['workspace-uid'] !== data.workspaceUid || Number(revisionText) !== data.revision) {
        throw new Error('工作区在确认后已发生变化，未执行删除；请重新查看删除影响');
      }
      const children = assertOneOf(flags.children, ['keep', 'delete'], '--children');
      const worklogs = assertOneOf(flags.worklogs, ['keep', 'delete'], '--worklogs');
      if (!parseBooleanFlag(flags.confirm, '--confirm')) throw new Error('未确认删除');
      const oldNoteLinks = new Map((data.notes || []).map((entry) => [entry.id, JSON.stringify(entry.linkedItemIds || [])]));
      const result = deleteWorkItemFromWorkspace(data, flags.id, {
        deleteChildren: children === 'delete', deleteWorklogs: worklogs === 'delete',
      });
      Object.assign(data, result.data);
      commitSqliteMutation(ctx, {
        projects: data.projects, work_items: data.workItems, worklogs: data.worklogs, files: data.files,
        contracts: data.contracts, meetings: data.meetings, notes: (data.notes || []).filter((entry) => oldNoteLinks.get(entry.id) !== JSON.stringify(entry.linkedItemIds || [])), risks: data.risks,
        deletes: { work_items: result.deletedItemIds, worklogs: result.deletedWorklogIds },
        sequences: [],
      });
      output({ ok: true, deletedItemIds: result.deletedItemIds, deletedWorklogIds: result.deletedWorklogIds,
        revision: data.revision }, flags);
    } else if (cmd === 'items list') {
      const scopedRows = flags.project
        ? data.workItems.filter((w) => w.projectId === flags.project || (w.relatedProjectIds || []).includes(flags.project))
        : data.workItems;
      const rows = [...scopedRows].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      output(rows, flags, (list) => {
        console.log(`事项台账（共 ${list.length} 项）`);
        list.forEach((w) => console.log(`- ${w.id} [${w.recurrence ? '周期任务' : w.status}]${w.pinned ? ' [置顶]' : ''} ${w.title} (主责: ${w.ownerId})`));
      });
    } else if (cmd === 'items stale') {
      const wlById = new Map((data.worklogs || []).map((wl) => [wl.id, wl]));
      const list = data.workItems
        .filter((w) => !w.recurrence && w.status !== '已完成' && w.status !== '已终止')
        .map((w) => ({
          id: w.id,
          projectId: w.projectId,
          status: w.status,
          ownerId: w.ownerId,
          staleDays: getEffectiveStaleDays(w, today, wlById),
          title: w.title,
        }))
        .filter((w) => w.staleDays !== null && w.staleDays >= flags.days)
        .sort((a, b) => b.staleDays - a.staleDays);
      output(list, flags, (rows) => {
        console.log(`停滞超过 ${flags.days} 天的活跃事项（共 ${rows.length} 项）`);
        rows.forEach((w) => console.log(`- ${w.id} [${w.status}] ${w.staleDays}天未动 · ${w.title}`));
      });
    } else if (cmd === 'items create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <事项标题>');
      const rawTitle = flags.title.trim();
      const cleanTitle = displayExplicitMentions(rawTitle, data.people);
      const typeInfo = normalizeWorkItemTypeInput(provided.has('type') ? flags.type : '任务');
      const isRecurring = provided.has('frequency');
      if (isRecurring) {
        assertOneOf(flags.frequency, ['weekly', 'monthly'], '--frequency');
        if (typeInfo !== '任务') throw new Error('周期任务的类型须为任务');
        if (provided.has('status') || provided.has('due') || provided.has('end')) throw new Error('周期任务使用周期规则，不设置普通状态、截止或排期结束日期');
        if (!provided.has('start')) throw new Error('周期任务须提供 --start 首次日期');
      } else if (provided.has('until') || provided.has('calendar')) {
        throw new Error('--until / --calendar 需要周期任务的 --frequency');
      }
      const priority = assertOneOf(provided.has('priority') ? flags.priority : '中', VALID_LEVELS, '--priority');
      const status = assertOneOf(provided.has('status') ? flags.status : '未开始', VALID_WORK_ITEM_STATUSES, '--status');
      if (status === '已终止' && !String(flags.reason || '').trim()) {
        throw new Error('终止事项必须提供 --reason <终止原因>');
      }
      const startDate = provided.has('start') && flags.start !== '' ? assertStrictYmd(flags.start, '开始日期') : '';
      if (isRecurring && !startDate) throw new Error('周期任务须提供有效的 --start 首次日期');
      const endDate = provided.has('end') && flags.end !== '' ? assertStrictYmd(flags.end, '结束日期') : '';
      assertWorkItemDateSpan(startDate, endDate);
      const recurrenceUntil = provided.has('until') && flags.until ? assertStrictYmd(flags.until, '周期结束日期') : '';
      if (isRecurring && recurrenceUntil && recurrenceUntil < startDate) throw new Error('周期结束日期不能早于首次日期');
      const pinned = provided.has('pinned') ? parseBooleanFlag(flags.pinned, '--pinned') : false;
      const calendar = provided.has('calendar') ? parseBooleanFlag(flags.calendar, '--calendar') : false;

      const dueDate =
        provided.has('due') && flags.due !== '' && flags.due !== 'none'
          ? assertStrictYmd(flags.due, '截止日期')
          : '';

      let parentId = null;
      if (provided.has('parent') && flags.parent !== '' && flags.parent !== 'none') {
        const parentCheck = canSetWorkItemParent(data.workItems, '__NEW__', flags.parent);
        if (!parentCheck.ok) throw new Error(parentCheck.reason);
        parentId = flags.parent;
      }

      const cmPatch = resolveContractModulePatch(data, flags, provided);
      const itemById = new Map(data.workItems.map((w) => [w.id, w]));
      const parentAttr = parentId ? resolveItemAttribution(itemById.get(parentId), itemById, data.contracts || []) : null;
      const rawModuleFlag = provided.has('module') ? String(flags.module ?? '').trim() : '';
      const rawContractFlag = provided.has('contract') ? String(flags.contract ?? '').trim() : '';
      const isExplicitUnassigned =
        (provided.has('module') && (!rawModuleFlag || rawModuleFlag === 'none')) ||
        (!provided.has('module') && provided.has('contract') && (!rawContractFlag || rawContractFlag === 'none'));
      const hasExplicitContractOrModule = Boolean(cmPatch.contractId || cmPatch.contractModuleId);
      const resolvedAttributionMode = isExplicitUnassigned
        ? 'unassigned'
        : hasExplicitContractOrModule
          ? 'custom'
          : parentId
            ? 'inherit'
            : undefined;
      const resolvedContractId = isExplicitUnassigned
        ? ''
        : hasExplicitContractOrModule
          ? cmPatch.contractId
          : '';
      const resolvedModuleId = isExplicitUnassigned
        ? ''
        : hasExplicitContractOrModule
          ? cmPatch.contractModuleId
          : '';
      const effectiveContractScope = provided.has('scope')
        ? cmPatch.contractScope
        : undefined;
      const riskFlag = provided.has('risk') ? parseBooleanFlag(flags.risk, '--risk') : false;

      const linkedContractProjId = cmPatch.contractId
        ? ((data.contracts || []).find((c) => c.id === cmPatch.contractId)?.projectId || '')
        : '';
      const resolvedProjectId = provided.has('project')
        ? flags.project
        : (parentAttr?.projectId || linkedContractProjId || '');

      const id = allocateId(data, 'WI', data.workItems);
      const summary = provided.has('summary') ? String(flags.summary ?? '') : '通过本地 CLI 创建。';
      const item = {
        id,
        projectId: resolvedProjectId,
        relatedProjectIds: [],
        type: typeInfo,
        ...(pinned ? { pinned: true } : {}),
        ...(isRecurring ? { recurrence: { frequency: flags.frequency, startDate, ...(recurrenceUntil ? { until: recurrenceUntil } : {}), showOnCalendar: calendar }, recurringCompletions: [] } : {}),
        parentId,
        title: cleanTitle,
        ...(cleanTitle !== rawTitle ? { titleMentionText: rawTitle } : {}),
        status,
        priority,
        ownerId: provided.has('owner') ? flags.owner : 'U-ME',
        participantIds: [],
        assignments: [],
        raisedAt: today,
        raisedPrecision: 'day',
        dueDate,
        plannedAt: '',
        ...(!isRecurring && startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        lastMovedAt: today,
        nextFollowUpAt: '',
        ...(status !== '未开始' ? { statusUpdatedAt: today } : {}),
        ...(status === '已完成' ? { completedAt: today } : {}),
        ...(resolvedAttributionMode ? { attributionMode: resolvedAttributionMode } : {}),
        contractId: resolvedContractId,
        contractModuleId: resolvedModuleId,
        ...(effectiveContractScope ? { contractScope: effectiveContractScope } : {}),
        contractRef: null,
        riskFlag,
        ...(status === '已终止' ? { terminationReason: String(flags.reason).trim(), nextFollowUpAt: '' } : {}),
        summary,
        sources: [{ id: createChildId('SRC'), type: '手工记录', refId: actor, label: `${actor} 创建 · ${today}`, quote: rawTitle }],
        actions: [],
        activities: [{ id: createActivityId(), date: today, actor, kind: 'created', text: '通过 pmbook CLI 创建事项。' }],
        fileIds: [],
        createdBy: actor,
        source,
      };
      itemById.set(item.id, item);
      item.expectedFolderPath = computeExpectedWorkItemRelativeDir(item, itemById, data.contracts || []);
      data.workItems.unshift(item);

      addMentionParticipants(item, extractMentionedPersonIds(`${rawTitle}\n${summary}`, data.people));
      commitSqliteMutation(ctx, { work_items: [item], sequences: ['WI'] });
      output({ ok: true, item }, flags, () => console.log(`已创建事项 ${item.id} · ${item.title}`));
    } else if (cmd === 'items progress') {
      if (!flags.id || !String(flags.text || '').trim()) throw new Error('请提供 --id <WI-xxx> --text <进展内容>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      if (!Array.isArray(item.activities)) item.activities = [];
      const progressText = flags.text.trim();
      const mentionedPersonIds = extractMentionedPersonIds(progressText, data.people);
      const act = {
        id: createActivityId(),
        date: today,
        actor,
        kind: 'progress',
        text: progressText,
        ...(mentionedPersonIds.length > 0 ? { mentions: mentionedPersonIds } : {}),
      };
      item.activities.unshift(act);
      if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
      if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
      if (!item.createdBy) item.createdBy = actor;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;

      addMentionParticipants(item, mentionedPersonIds);
      commitSqliteMutation(ctx, { work_items: [item], sequences: [] });
      output({ ok: true, id: item.id, lastMovedAt: item.lastMovedAt }, flags,
        () => console.log(`已向 ${item.id} 追加推进记录`));
    } else if (cmd === 'items status') {
      if (!flags.id || !flags.status) throw new Error('请提供 --id <WI-xxx> --status <目标状态>');
      assertOneOf(flags.status, VALID_WORK_ITEM_STATUSES, '--status');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      if (item.recurrence) throw new Error('周期任务没有普通流程状态，请使用 items complete 记录某期完成');
      if (flags.status === '已终止' && !String(flags.reason || '').trim()) throw new Error('终止事项必须提供 --reason <终止原因>');
      applyWorkItemStatusTransition(item, {
        status: flags.status, date: today, actor, reason: flags.reason, activityId: createActivityId(),
      });
      if (!item.createdBy) item.createdBy = actor;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;
      commitSqliteMutation(ctx, { work_items: [item] });
      output({ ok: true, id: item.id, status: item.status }, flags, () => console.log(`${item.id} 状态已更新为「${item.status}」`));
    } else if (cmd === 'items complete') {
      if (!flags.id || !provided.has('occurrence')) throw new Error('请提供 --id <WI-xxx> 和 --occurrence <期次>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item?.recurrence) throw new Error('未找到周期任务');
      const occurrenceDate = assertRecurringTaskOccurrence(data, item, flags.occurrence);
      const completedAt = assertCompletionTime(provided.has('completed-at') ? flags['completed-at'] : '');
      const entries = Array.isArray(item.recurringCompletions) ? item.recurringCompletions : [];
      let completion = entries.find((entry) => entry.occurrenceDate === occurrenceDate);
      if (!completion) {
        completion = { id: `RC-${occurrenceDate}`, occurrenceDate, completedAt };
        entries.push(completion);
      } else completion.completedAt = completedAt;
      if (provided.has('note')) {
        const note = String(flags.note || '').trim();
        if (note) completion.note = note;
        else delete completion.note;
      }
      item.recurringCompletions = entries;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;
      commitSqliteMutation(ctx, { work_items: [item] });
      output({ ok: true, id: item.id, completion }, flags, () => console.log(`已记录 ${item.id} ${occurrenceDate} 的完成情况`));
    } else if (cmd === 'items update') {
      if (!flags.id) throw new Error('请提供 --id <WI-xxx>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);

      if (!item.recurrence && (provided.has('frequency') || provided.has('until') || provided.has('calendar'))) throw new Error('普通需求和任务不能通过修改规则转换成周期任务');
      if (item.recurrence && (provided.has('status') || provided.has('due') || provided.has('end'))) throw new Error('周期任务使用周期规则，不设置普通状态、截止或排期结束日期');

      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      const typeInfo = provided.has('type') ? normalizeWorkItemTypeInput(flags.type) : null;
      if (item.recurrence && typeInfo && typeInfo !== '任务') throw new Error('周期任务不能转换为其他类型');
      if (provided.has('priority') && !isPriorityLevel(flags.priority)) assertOneOf(flags.priority, VALID_LEVELS, '--priority');
      if (provided.has('status')) {
        assertOneOf(flags.status, VALID_WORK_ITEM_STATUSES, '--status');
        if (flags.status === '已终止' && !String(flags.reason || '').trim()) {
          throw new Error('终止事项必须提供 --reason <终止原因>');
        }
      }
      const nextStart = provided.has('start') && !item.recurrence
        ? (flags.start === '' ? '' : assertStrictYmd(flags.start, '开始日期'))
        : (item.startDate || '');
      const nextEnd = provided.has('end')
        ? (flags.end === '' ? '' : assertStrictYmd(flags.end, '结束日期'))
        : (item.endDate || '');
      assertWorkItemDateSpan(nextStart, nextEnd);

      const nextDue = provided.has('due')
        ? (flags.due === '' || flags.due === 'none' ? '' : assertStrictYmd(flags.due, '截止日期'))
        : (item.dueDate || '');

      let nextParentId = item.parentId ?? null;
      if (provided.has('parent')) {
        if (flags.parent === '' || flags.parent === 'none') {
          nextParentId = null;
        } else {
          const parentCheck = canSetWorkItemParent(data.workItems, item.id, flags.parent);
          if (!parentCheck.ok) throw new Error(parentCheck.reason);
          nextParentId = flags.parent;
        }
      }

      const cmPatch = resolveContractModulePatch(data, flags, provided, item);
      const nextRiskFlag = provided.has('risk') ? parseBooleanFlag(flags.risk, '--risk') : undefined;

      const changed = [];
      if (provided.has('pinned')) {
        item.pinned = parseBooleanFlag(flags.pinned, '--pinned');
        changed.push('置顶');
      }
      if (item.recurrence && (provided.has('frequency') || provided.has('start') || provided.has('until') || provided.has('calendar'))) {
        const nextRule = { ...item.recurrence };
        if (provided.has('frequency')) nextRule.frequency = assertOneOf(flags.frequency, ['weekly', 'monthly'], '--frequency');
        if (provided.has('start')) nextRule.startDate = assertStrictYmd(flags.start, '周期首次日期');
        if (provided.has('until')) {
          if (!flags.until || flags.until === 'none') delete nextRule.until;
          else nextRule.until = assertStrictYmd(flags.until, '周期结束日期');
        }
        if (provided.has('calendar')) nextRule.showOnCalendar = parseBooleanFlag(flags.calendar, '--calendar');
        item.recurrence = nextRule;
        changed.push('周期规则');
      }
      if (provided.has('title')) {
        const rawTitle = flags.title.trim();
        item.title = displayExplicitMentions(rawTitle, data.people);
        if (item.title !== rawTitle) item.titleMentionText = rawTitle;
        else delete item.titleMentionText;
        changed.push('标题');
      }
      if (provided.has('summary')) {
        item.summary = String(flags.summary ?? '');
        changed.push('需求描述');
      }
      if (typeInfo) {
        item.type = typeInfo;
        changed.push('类型');
      }
      if (provided.has('parent')) {
        item.parentId = nextParentId;
        changed.push('上级需求');
      }
      if (provided.has('due')) {
        item.dueDate = nextDue;
        changed.push('截止日期');
      }
      const oldContractId = item.contractId || '';
      const oldModuleId = item.contractModuleId || '';
      const rawUpdModule = provided.has('module') ? String(flags.module ?? '').trim() : '';
      const rawUpdContract = provided.has('contract') ? String(flags.contract ?? '').trim() : '';
      const isUpdUnassigned =
        (provided.has('module') && (!rawUpdModule || rawUpdModule === 'none')) ||
        (!provided.has('module') && provided.has('contract') && (!rawUpdContract || rawUpdContract === 'none'));
      // Parent moves and scope-only edits retain a deletion-time frozen
      // attribution; an explicit contract/module edit resumes normal rules.
      if (provided.has('contract') || provided.has('module')) delete item.attributionBoundary;
      if (provided.has('contract')) {
        if (isUpdUnassigned) {
          item.attributionMode = 'unassigned';
          item.contractId = '';
          item.contractModuleId = '';
          if (!provided.has('scope')) delete item.contractScope;
        } else {
          const wasUnlinked = !oldContractId && !oldModuleId;
          item.attributionMode = 'custom';
          item.contractId = cmPatch.contractId;
          item.contractModuleId = cmPatch.contractModuleId;
          if (!provided.has('scope') && wasUnlinked && item.contractScope === 'out') {
            delete item.contractScope;
          }
        }
        changed.push('关联合同');
      }
      if (provided.has('module')) {
        if (isUpdUnassigned) {
          item.attributionMode = 'unassigned';
          item.contractId = '';
          item.contractModuleId = '';
          if (!provided.has('scope')) delete item.contractScope;
        } else {
          const wasUnlinked = !oldContractId && !oldModuleId;
          item.attributionMode = 'custom';
          item.contractId = cmPatch.contractId;
          item.contractModuleId = cmPatch.contractModuleId;
          if (!provided.has('scope') && wasUnlinked && item.contractScope === 'out') {
            delete item.contractScope;
          }
        }
        changed.push('功能模块');
      }
      if (provided.has('scope')) {
        item.contractScope = cmPatch.contractScope;
        changed.push('合同范围');
      }
      if (nextRiskFlag !== undefined) {
        item.riskFlag = nextRiskFlag;
        changed.push('风险标记');
      }
      if (provided.has('priority')) {
        item.priority = flags.priority;
        changed.push('优先级');
      }
      if (provided.has('status')) {
        applyWorkItemStatusTransition(item, {
          status: flags.status, date: today, actor, reason: flags.reason, activityId: createActivityId(),
        });
        changed.push('状态');
      }
      if (provided.has('owner')) {
        item.ownerId = flags.owner;
        changed.push('主责人');
      }
      if (provided.has('project')) {
        item.projectId = flags.project;
        if (flags.project && Array.isArray(item.relatedProjectIds)) {
          item.relatedProjectIds = item.relatedProjectIds.filter((id) => id !== flags.project);
        }
        changed.push('归属项目');
      }
      if (provided.has('start') && !item.recurrence) {
        item.startDate = nextStart;
        changed.push('开始日期');
      }
      if (provided.has('end')) {
        item.endDate = nextEnd;
        changed.push('结束日期');
      }
      if (changed.length === 0) {
        throw new Error('请至少提供一项待修改字段（--title / --summary / --type / --parent / --due / --contract / --module / --scope / --risk / --priority / --status / --owner / --project / --start / --end）');
      }
      const onlyPin = changed.length === 1 && provided.has('pinned');
      if (!onlyPin) {
        if (!provided.has('priority')) {
          if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
          if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
        }
        const otherChanges = changed.filter((field) => field !== '状态');
        if (!provided.has('status') || otherChanges.length > 0) {
          if (!Array.isArray(item.activities)) item.activities = [];
          item.activities.unshift({
            id: createActivityId(),
            date: today,
            actor,
            kind: 'progress',
            text: `通过 pmbook CLI 更新字段：${otherChanges.join('、')}`,
          });
        }
      }
      if (!item.createdBy) item.createdBy = actor;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;

      const itemByIdForDir = new Map(data.workItems.map((w) => [w.id, w]));
      if (provided.has('priority')) applyWorkItemPriority(item, flags.priority, today, itemByIdForDir, data.contracts || []);
      else item.expectedFolderPath = computeExpectedWorkItemRelativeDir(item, itemByIdForDir, data.contracts || []);

      const tableWrites = { work_items: [item], sequences: [] };
      if (provided.has('title') || provided.has('summary')) {
        addMentionParticipants(item, extractMentionedPersonIds([item.titleMentionText || item.title, item.summary].filter(Boolean).join('\n'), data.people));
      }
      if (provided.has('project') || provided.has('due')) {
        const changedMeetings = [];
        for (const meeting of data.meetings || []) {
          let changed = false;
          for (const candidate of meeting.candidates || []) {
            if (candidate.targetItemId !== item.id) continue;
            if (provided.has('project')) candidate.projectId = item.projectId;
            if (provided.has('due')) candidate.dueDate = item.dueDate || '';
            changed = true;
          }
          if (changed) changedMeetings.push(meeting);
        }
        if (changedMeetings.length) tableWrites.meetings = changedMeetings;
      }

      commitSqliteMutation(ctx, tableWrites);
      output({ ok: true, item, updatedFields: changed }, flags, () => console.log(`已更新事项 ${item.id}（${changed.join('、')}）`));
    } else if (cmd === 'items convert') {
      if (!flags.id || !flags.to) throw new Error('请提供 --id <WI-xxx> --to <需求|任务>');
      const targetType = assertOneOf(flags.to, VALID_CANONICAL_WORK_ITEM_TYPES, '--to');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      if (item.recurrence && targetType !== '任务') throw new Error('周期任务不能转换为需求');

      const prevType = item.type;
      const converted = prevType !== targetType;
      if (converted) {
        item.type = targetType;
        if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
        if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
        if (!Array.isArray(item.activities)) item.activities = [];
        item.activities.unshift({
          id: createActivityId(),
          date: today,
          actor,
          kind: 'progress',
          text: `通过 pmbook CLI 将事项类型由「${prevType}」转换为「${targetType}」。`,
        });
        if (!item.createdBy) item.createdBy = actor;
        item.updatedBy = actor;
        if (provided.has('source') || !item.source) item.source = source;
        commitSqliteMutation(ctx, { work_items: [item] });
      }
      output({ ok: true, item, previousType: prevType, converted }, flags, () =>
        console.log(converted ? `已将 ${item.id} 从「${prevType}」转换为「${targetType}」` : `${item.id} 当前已是「${targetType}」`)
      );
    } else if (cmd === 'contracts list') {
      const list = (data.contracts || []).filter((c) => !flags.project || c.projectId === flags.project);
      output(list, flags, (rows) => {
        console.log(`合同列表（共 ${rows.length} 份）`);
        rows.forEach((c) => {
          const modCount = Array.isArray(c.modules) ? c.modules.length : 0;
          console.log(`- ${c.id} [${c.code || '-'}] ${c.name} (项目: ${c.projectId || '未归属'} · 模块: ${modCount} 个)`);
        });
      });
    } else if (cmd === 'contracts modules') {
      const contractId = flags.contract || flags.id;
      if (!contractId) throw new Error('请提供 --contract <CT-001>');
      const contract = (data.contracts || []).find((c) => c.id === contractId);
      if (!contract) throw new Error(`未找到合同: ${contractId}`);
      const tree = flattenHierarchyTree(contract.modules || [], (m) => m.name).map((entry) => ({
        ...entry.node,
        depth: entry.depth,
        hasChildren: entry.hasChildren,
        childCount: entry.childCount,
        pathNames: entry.pathNames,
      }));
      output(
        {
          contractId: contract.id,
          contractCode: contract.code || '',
          contractName: contract.name,
          modules: tree,
        },
        flags,
        (res) => {
          console.log(`合同功能模块树 [${res.contractId} ${res.contractName}]（共 ${res.modules.length} 个模块）`);
          res.modules.forEach((m) => {
            const indent = '  '.repeat(m.depth);
            console.log(`${indent}- ${m.id} [${m.code || '-'}] ${m.name} (${m.scope === 'out' ? '合同外' : '合同内'})`);
          });
        }
      );
    } else if (cmd === 'contracts create') {
      const name = String(flags.name || '').trim();
      if (!name) throw new Error('请提供 --name <合同名称>');
      if (!Array.isArray(data.contracts)) data.contracts = [];
      const projectId = provided.has('project') ? String(flags.project || '').trim() : (data.projects[0]?.id || '');
      if (projectId && !(data.projects || []).some((p) => p.id === projectId)) {
        throw new Error(`项目不存在: ${projectId}`);
      }
      const direction = assertOneOf(String(flags.direction || 'receivable').trim(), ['receivable', 'payable'], '--direction');
      const totalAmount = provided.has('total') ? Number(flags.total) : 0;
      const paidAmount = provided.has('paid') ? Number(flags.paid) : 0;
      if (!Number.isFinite(totalAmount) || totalAmount < 0) throw new Error(`无效参数 --total: ${flags.total}`);
      if (!Number.isFinite(paidAmount) || paidAmount < 0) throw new Error(`无效参数 --paid: ${flags.paid}`);
      const id = allocateId(data, 'CT', data.contracts);
      const contract = {
        id,
        projectId,
        direction,
        code: String(flags.code || '').trim(),
        version: String(flags.version || 'V1.0').trim(),
        name,
        vendor: String(flags.vendor || '').trim(),
        totalAmount,
        paidAmount,
        signDate: String(flags['sign-date'] || '').trim(),
        createdBy: actor,
        updatedBy: actor,
        source,
        modules: [],
        clauses: [],
        teams: [],
        attachments: [],
        installments: [],
      };
      data.contracts.push(contract);
      commitSqliteMutation(ctx, { contracts: [contract], sequences: ['CT'] });
      output({ ok: true, contract }, flags, () =>
        console.log(`已创建合同 ${contract.id} [${contract.code || '-'}] ${contract.name}（项目: ${contract.projectId || '未归属'}）`)
      );
    } else if (cmd === 'contracts update') {
      const contractId = String(flags.id || flags.contract || '').trim();
      if (!contractId) throw new Error('请提供 --id <CT-001>');
      const contract = (data.contracts || []).find((c) => c.id === contractId);
      if (!contract) throw new Error(`未找到合同: ${contractId}`);
      if (provided.has('project')) {
        const nextProject = String(flags.project || '').trim();
        if (nextProject && nextProject !== 'none' && !(data.projects || []).some((p) => p.id === nextProject)) {
          throw new Error(`项目不存在: ${nextProject}`);
        }
        contract.projectId = nextProject === 'none' ? '' : nextProject;
      }
      if (provided.has('name')) {
        const nextName = String(flags.name || '').trim();
        if (!nextName) throw new Error('合同名称不能为空');
        contract.name = nextName;
      }
      if (provided.has('code')) contract.code = String(flags.code || '').trim();
      if (provided.has('version')) contract.version = String(flags.version || '').trim();
      if (provided.has('vendor')) contract.vendor = String(flags.vendor || '').trim();
      if (provided.has('direction')) {
        contract.direction = assertOneOf(String(flags.direction || '').trim(), ['receivable', 'payable'], '--direction');
      }
      if (provided.has('total')) {
        const totalAmount = Number(flags.total);
        if (!Number.isFinite(totalAmount) || totalAmount < 0) throw new Error(`无效参数 --total: ${flags.total}`);
        contract.totalAmount = totalAmount;
      }
      if (provided.has('paid')) {
        const paidAmount = Number(flags.paid);
        if (!Number.isFinite(paidAmount) || paidAmount < 0) throw new Error(`无效参数 --paid: ${flags.paid}`);
        contract.paidAmount = paidAmount;
      }
      if (provided.has('sign-date')) contract.signDate = String(flags['sign-date'] || '').trim();
      if (provided.has('installments-file')) {
        const filePath = String(flags['installments-file'] || '').trim();
        if (!filePath) throw new Error('请提供 --installments-file <路径>');
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!Array.isArray(parsed)) throw new Error('付款批次文件必须是 JSON 数组');
        contract.installments = parsed;
      }
      if (!contract.createdBy) contract.createdBy = actor;
      contract.updatedBy = actor;
      if (provided.has('source') || !contract.source) contract.source = source;
      commitSqliteMutation(ctx, { contracts: [contract] });
      output({ ok: true, contract }, flags, () =>
        console.log(`已更新合同 ${contract.id} [${contract.code || '-'}] ${contract.name}`)
      );
    } else if (cmd === 'contracts modules-import') {
      const contractId = String(flags.contract || flags.id || '').trim();
      if (!contractId) throw new Error('请提供 --contract <CT-001>');
      const contract = (data.contracts || []).find((c) => c.id === contractId);
      if (!contract) throw new Error(`未找到合同: ${contractId}`);
      const filePath = String(flags.file || flags['content-file'] || '').trim();
      if (!filePath) throw new Error('请提供 --file <modules.json>');
      const drafts = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!Array.isArray(drafts) || drafts.length === 0) throw new Error('模块导入文件必须是非空 JSON 数组');
      const replace = provided.has('replace') ? parseBooleanFlag(flags.replace, '--replace') : false;

      const existingModules = Array.isArray(contract.modules) ? contract.modules : [];
      const baseModules = replace ? [] : [...existingModules];
      const allKnownModules = [
        ...(data.contracts || []).filter((c) => c.id !== contract.id).flatMap((c) => c.modules || []),
        ...baseModules,
      ];
      const refToId = new Map();
      const imported = [];
      const siblingCounters = new Map();
      for (const existing of baseModules) {
        const key = existing.parentId || '__root__';
        siblingCounters.set(key, Math.max(siblingCounters.get(key) || 0, Number(existing.sortOrder) || 0));
      }

      for (const draft of drafts) {
        if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
          throw new Error('模块导入条目必须是对象');
        }
        const modName = String(draft.name || '').trim();
        if (!modName) throw new Error('模块导入条目缺少 name');
        const id = typeof draft.id === 'string' && draft.id.trim()
          ? draft.id.trim()
          : allocateId(data, 'MOD', [...allKnownModules, ...imported]);
        if (allKnownModules.some((m) => m.id === id) || imported.some((m) => m.id === id)) {
          throw new Error(`模块 ID 重复: ${id}`);
        }
        let parentId = null;
        if (typeof draft.parentRef === 'string' && draft.parentRef.trim()) {
          parentId = refToId.get(draft.parentRef.trim()) || null;
          if (!parentId) throw new Error(`模块「${modName}」的上级引用不存在或顺序晚于子模块: ${draft.parentRef}`);
        } else if (typeof draft.parentId === 'string' && draft.parentId.trim()) {
          parentId = draft.parentId.trim();
        }
        const siblingKey = parentId || '__root__';
        const nextOrder = (siblingCounters.get(siblingKey) || 0) + 1;
        siblingCounters.set(siblingKey, nextOrder);
        const modCode = String(draft.code || '').trim();
        const mod = {
          id,
          contractId: contract.id,
          parentId,
          code: modCode,
          codeSource: draft.codeSource === 'auto' || !modCode ? 'auto' : 'explicit',
          name: modName,
          scope: draft.scope === 'out' ? 'out' : 'in',
          description: String(draft.description || '').trim(),
          sortOrder: typeof draft.sortOrder === 'number' && Number.isFinite(draft.sortOrder) ? draft.sortOrder : nextOrder,
        };
        if (typeof draft.ref === 'string' && draft.ref.trim()) {
          const refKey = draft.ref.trim();
          if (refToId.has(refKey)) throw new Error(`模块导入 ref 重复: ${refKey}`);
          refToId.set(refKey, mod.id);
        }
        imported.push(mod);
      }

      const nextModules = [...baseModules, ...imported];
      if (replace && existingModules.length) {
        const nextIds = new Set(nextModules.map((m) => m.id));
        const referenced = new Set([
          ...(data.workItems || []).filter((i) => i.contractId === contract.id && i.contractModuleId).map((i) => i.contractModuleId),
          ...(data.worklogs || []).filter((w) => w.contractId === contract.id && w.contractModuleId).map((w) => w.contractModuleId),
          ...(data.milestones || []).filter((m) => m.contractId === contract.id && m.contractModuleId).map((m) => m.contractModuleId),
        ]);
        const orphaned = [...referenced].filter((id) => !nextIds.has(id));
        if (orphaned.length) {
          throw new Error(`替换模块会孤立已关联事项/工时/里程碑的模块: ${orphaned.join(', ')}`);
        }
      }

      contract.modules = nextModules;
      if (!contract.createdBy) contract.createdBy = actor;
      contract.updatedBy = actor;
      if (provided.has('source') || !contract.source) contract.source = source;
      commitSqliteMutation(ctx, { contracts: [contract], sequences: ['MOD'] });
      output({ ok: true, contractId: contract.id, importedCount: imported.length, totalModules: nextModules.length, modules: imported }, flags, () =>
        console.log(`已为合同 ${contract.id} 导入 ${imported.length} 个功能模块（当前共 ${nextModules.length} 个）`)
      );
    } else if (cmd === 'milestones list') {
      const list = (data.milestones || [])
        .filter((m) => !flags.project || m.projectId === flags.project)
        .filter((m) => !flags.contract || m.contractId === flags.contract)
        .filter((m) => !flags.module || m.contractModuleId === flags.module)
        .sort((a, b) => String(a.targetDate || '').localeCompare(String(b.targetDate || '')));
      output(list, flags, (rows) => {
        console.log(`里程碑列表（共 ${rows.length} 个）`);
        rows.forEach((m) => console.log(`- ${m.id} [${m.status}] ${m.targetDate} (${m.phase}) ${m.title} · 项目: ${m.projectId || '全局'}`));
      });
    } else if (cmd === 'milestones create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <里程碑标题>');
      if (!Array.isArray(data.milestones)) data.milestones = [];
      const targetDate = provided.has('date') ? assertStrictYmd(flags.date, '目标日期') : today;
      const status = assertOneOf(provided.has('status') ? flags.status : '未开始', VALID_MILESTONE_STATUSES, '--status');
      const link = resolveContractModulePatch(data, flags, provided);
      const projectId = provided.has('project') ? flags.project : (link.matchedContract?.projectId || data.projects[0]?.id || '');
      if (link.contractId && (data.contracts || []).find((ct) => ct.id === link.contractId)?.projectId !== projectId) {
        throw new Error('所选合同不属于里程碑项目');
      }
      const id = allocateId(data, 'MS', data.milestones);
      const ms = {
        id,
        projectId,
        ...(link.contractId ? { contractId: link.contractId } : {}),
        ...(link.contractModuleId ? { contractModuleId: link.contractModuleId } : {}),
        phase: (flags.phase || '阶段交付').trim(),
        title: flags.title.trim(),
        targetDate,
        status,
        ownerId: provided.has('owner') ? flags.owner : 'U-ME',
        deliverables: (flags.deliverables || '').trim(),
        note: (flags.note || '').trim(),
        createdBy: actor,
        source,
      };
      data.milestones.push(ms);
      data.milestones.sort((a, b) => String(a.targetDate || '').localeCompare(String(b.targetDate || '')));
      commitSqliteMutation(ctx, { milestones: [ms], sequences: ['MS'] });
      output({ ok: true, milestone: ms }, flags, () => console.log(`已创建里程碑 ${ms.id} [${ms.targetDate}] ${ms.title}`));
    } else if (cmd === 'milestones update') {
      if (!flags.id) throw new Error('请提供 --id <MS-xxx>');
      if (!Array.isArray(data.milestones)) data.milestones = [];
      const ms = data.milestones.find((m) => m.id === flags.id);
      if (!ms) throw new Error(`未找到里程碑: ${flags.id}`);
      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      if (provided.has('status')) assertOneOf(flags.status, VALID_MILESTONE_STATUSES, '--status');
      const nextDate = provided.has('date') ? assertStrictYmd(flags.date, '目标日期') : ms.targetDate;
      const nextProject = provided.has('project') ? flags.project : ms.projectId;
      const clearMovedLink = provided.has('project') && nextProject !== ms.projectId && !provided.has('contract') && !provided.has('module');
      const link = resolveContractModulePatch(data, flags, provided, clearMovedLink ? {} : ms);
      if (link.contractId && (data.contracts || []).find((ct) => ct.id === link.contractId)?.projectId !== nextProject) {
        throw new Error('所选合同不属于里程碑项目');
      }

      if (provided.has('title')) ms.title = flags.title.trim();
      if (provided.has('status')) {
        const prevMsStatus = ms.status;
        ms.status = flags.status;
        if (ms.status === '已完成' && !ms.completedDate) ms.completedDate = today;
        else if (prevMsStatus === '已完成' && ms.status !== '已完成') delete ms.completedDate;
      }
      if (provided.has('date')) ms.targetDate = nextDate;
      if (provided.has('phase')) ms.phase = String(flags.phase || '').trim();
      if (provided.has('deliverables')) ms.deliverables = String(flags.deliverables ?? '').trim();
      if (provided.has('note')) ms.note = String(flags.note ?? '').trim();
      if (provided.has('owner')) ms.ownerId = flags.owner;
      if (provided.has('project')) ms.projectId = flags.project;
      ms.contractId = link.contractId;
      ms.contractModuleId = link.contractModuleId;
      if (!ms.createdBy) ms.createdBy = actor;
      ms.updatedBy = actor;
      if (provided.has('source') || !ms.source) ms.source = source;
      data.milestones.sort((a, b) => String(a.targetDate || '').localeCompare(String(b.targetDate || '')));
      commitSqliteMutation(ctx, { milestones: [ms] });
      output({ ok: true, milestone: ms }, flags, () => console.log(`已更新里程碑 ${ms.id} [${ms.status}] ${ms.title}`));
    } else if (cmd === 'risks list') {
      const list = (data.risks || []).filter((r) => !flags.project || r.projectId === flags.project);
      output(list, flags, (rows) => {
        console.log(`风险、问题与决策台账（共 ${rows.length} 条）`);
        rows.forEach((r) => console.log(`- ${r.id} [${r.kind}/${r.level}/${r.status}] ${r.title} · 项目: ${r.projectId || '全局'}`));
      });
    } else if (cmd === 'risks create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <风险/问题/决策标题>');
      if (!Array.isArray(data.risks)) data.risks = [];
      const kind = assertOneOf(provided.has('kind') ? flags.kind : '风险', VALID_RISK_KINDS, '--kind');
      const level = assertOneOf(provided.has('level') ? flags.level : '中', VALID_LEVELS, '--level');
      const probability = assertOneOf(provided.has('probability') ? flags.probability : '中', VALID_LEVELS, '--probability');
      const status = assertOneOf(provided.has('status') ? flags.status : '开放', VALID_RISK_STATUSES, '--status');
      const dueDate = provided.has('due') && flags.due !== '' ? assertStrictYmd(flags.due, '截止日期') : '';

      const id = allocateId(data, 'RSK', data.risks);
      const risk = {
        id,
        projectId: provided.has('project') ? flags.project : '',
        kind,
        title: flags.title.trim(),
        level,
        probability,
        status,
        ownerId: provided.has('owner') ? flags.owner : 'U-ME',
        linkedItemId: flags.item || '',
        mitigation: (flags.mitigation || '').trim(),
        dueDate,
        createdAt: today,
        updatedAt: today,
        createdBy: actor,
        source,
      };
      data.risks.unshift(risk);
      const mentions = syncCliMentionSource(data, { text: risk.mitigation, targetItemId: risk.linkedItemId });
      commitSqliteMutation(ctx, { risks: [risk], ...(mentions.item ? { work_items: [mentions.item] } : {}), sequences: ['RSK'] });
      output({ ok: true, risk }, flags, () => console.log(`已登记${risk.kind} ${risk.id} [${risk.level}] ${risk.title}`));
    } else if (cmd === 'risks update') {
      if (!flags.id) throw new Error('请提供 --id <RSK-xxx>');
      if (!Array.isArray(data.risks)) data.risks = [];
      const r = data.risks.find((x) => x.id === flags.id);
      if (!r) throw new Error(`未找到风险/问题记录: ${flags.id}`);

      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      if (provided.has('status')) assertOneOf(flags.status, VALID_RISK_STATUSES, '--status');
      if (provided.has('level')) assertOneOf(flags.level, VALID_LEVELS, '--level');
      if (provided.has('probability')) assertOneOf(flags.probability, VALID_LEVELS, '--probability');
      if (provided.has('kind')) assertOneOf(flags.kind, VALID_RISK_KINDS, '--kind');
      const nextDue = provided.has('due')
        ? (flags.due === '' ? '' : assertStrictYmd(flags.due, '截止日期'))
        : r.dueDate;

      if (provided.has('title')) r.title = flags.title.trim();
      if (provided.has('status')) r.status = flags.status;
      if (provided.has('level')) r.level = flags.level;
      if (provided.has('probability')) r.probability = flags.probability;
      if (provided.has('kind')) r.kind = flags.kind;
      if (provided.has('mitigation')) r.mitigation = String(flags.mitigation ?? '').trim();
      if (provided.has('owner')) r.ownerId = flags.owner;
      if (provided.has('item')) r.linkedItemId = flags.item;
      if (provided.has('due')) r.dueDate = nextDue;
      if (provided.has('project')) r.projectId = flags.project;
      r.updatedAt = today;
      if (!r.createdBy) r.createdBy = actor;
      r.updatedBy = actor;
      if (provided.has('source') || !r.source) r.source = source;
      const mentions = syncCliMentionSource(data, { text: r.mitigation || '', targetItemId: r.linkedItemId });
      commitSqliteMutation(ctx, { risks: [r], ...(mentions.item ? { work_items: [mentions.item] } : {}) });
      output({ ok: true, risk: r }, flags, () => console.log(`已更新 ${r.id} [${r.status}] ${r.title}`));
    } else if (cmd === 'reports list') {
      const kind = provided.has('kind') ? assertOneOf(flags.kind, ['daily', 'weekly', 'monthly', 'other'], '--kind') : null;
      const reports = (data.reportSnapshots || [])
        .map((report) => reportView(data, report))
        .filter((report) => (!flags.project || report.projectId === flags.project || report.sourceProjectId === flags.project) && (!kind || report.kind === kind))
        .map(({ contentHtml: _contentHtml, originalSnapshot: _originalSnapshot, ...report }) => report);
      output(reports, flags, (rows) => {
        console.log(`报告列表（共 ${rows.length} 篇）`);
        rows.forEach((report) => console.log(`- ${report.id} [${report.kind}] ${report.title}${report.projectId ? ` · 项目 ${report.projectId}` : report.sourceProjectId ? ` · 来源项目 ${report.sourceProjectId}` : ''} · ${report.updatedAt} · 版本 ${report.version}`));
      });
    } else if (cmd === 'reports get') {
      const report = (data.reportSnapshots || []).find((entry) => entry.id === flags.id);
      if (!report) throw new Error(`找不到报告: ${flags.id || '请提供 --id'}`);
      output(reportView(data, report), flags);
    } else if (cmd === 'reports create' || cmd === 'reports update') {
      if (provided.has('content') && provided.has('content-file')) throw new Error('--content 与 --content-file 只能提供一项');
      const hasContent = provided.has('content') || provided.has('content-file');
      const projectId = provided.has('project') ? (flags.project === 'none' ? '' : String(flags.project || '')) : undefined;
      if (projectId && !data.projects.some((project) => project.id === projectId)) throw new Error(`找不到项目: ${projectId}`);
      const kind = provided.has('kind') ? assertOneOf(flags.kind, ['daily', 'weekly', 'monthly', 'other'], '--kind') : undefined;
      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      const stamp = new Date().toISOString();
      if (cmd === 'reports create') {
        if (!String(flags.title || '').trim()) throw new Error('请提供 --title <报告标题>');
        const content = provided.has('content-file') ? prepareCliMentionText(ctx, fs.readFileSync(String(flags['content-file']), 'utf8')) : (flags.content || '');
        const tags = provided.has('tags') ? String(flags.tags || '').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean) : [];
        const report = {
          id: `REPORT-${crypto.randomUUID()}`, period: flags.title.trim(), createdAt: stamp,
          totalHours: 0, totalDays: 0, summary: '', reportKind: kind || 'weekly',
          reportTitle: flags.title.trim(), reportProjectId: projectId || '', reportTags: [...new Set(tags)],
          reportContentHtml: addMentionSpans(reportTextToHtml(content), data.people), reportPinned: false, reportUpdatedAt: stamp,
          isFreeReport: true, reportCreatedBy: actor, reportSource: source,
        };
        data.reportSnapshots.unshift(report);
        const view = commitSqliteMutation(ctx, { report_snapshots: [report] }, (db, workspace) => {
          const saved = readAncillary(db, 'report_snapshots').find((entry) => entry.id === report.id);
          if (!saved) throw new Error('报告写入后无法读取，已回滚。');
          return reportView(workspace, saved);
        });
        output({ ok: true, report: view }, flags, (value) => console.log(`已创建报告 ${value.report.id} · 版本 ${value.report.version}`));
      } else {
        const report = (data.reportSnapshots || []).find((entry) => entry.id === flags.id);
        if (!report) throw new Error(`找不到报告: ${flags.id || '请提供 --id'}`);
        if (!flags['if-version']) throw new Error('修改报告需要 --if-version；请先执行 reports get --id <报告ID> --json 读取版本');
        if (String(flags['if-version']) !== reportVersion(data, report)) {
          throw new Error('报告版本已变化，已拒绝覆盖；请重新执行 reports get 读取并合并后重试。');
        }
        if (!hasContent && !provided.has('title') && !provided.has('kind') && !provided.has('project') && !provided.has('tags')) {
          throw new Error('请提供至少一个待修改字段');
        }
        if (provided.has('title')) report.reportTitle = flags.title.trim();
        if (kind) report.reportKind = kind;
        if (projectId !== undefined) report.reportProjectId = projectId;
        if (provided.has('tags')) report.reportTags = [...new Set(String(flags.tags || '').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))];
        if (hasContent) {
          const content = provided.has('content-file') ? prepareCliMentionText(ctx, fs.readFileSync(String(flags['content-file']), 'utf8')) : flags.content;
          report.reportContentHtml = addMentionSpans(reportTextToHtml(content), data.people);
        }
        report.reportUpdatedAt = stamp;
        report.reportUpdatedBy = actor;
        report.reportSource = source;
        const view = commitSqliteMutation(ctx, { report_snapshots: [report] }, (db, workspace) => {
          const saved = readAncillary(db, 'report_snapshots').find((entry) => entry.id === report.id);
          if (!saved) throw new Error('报告写入后无法读取，已回滚。');
          return reportView(workspace, saved);
        });
        output({ ok: true, report: view }, flags, (value) => console.log(`已更新报告 ${value.report.id} · 版本 ${value.report.version}`));
      }
    } else if (cmd === 'notes list') {
      const list = (data.notes || []).filter((n) =>
        (!flags.project || n.projectId === flags.project) &&
        (!flags.meeting || (n.linkedMeetingIds || []).includes(flags.meeting)) &&
        (!flags.item || (n.linkedItemIds || []).includes(flags.item)));
      output(list, flags, (rows) => {
        console.log(`自由笔记列表（共 ${rows.length} 篇）`);
        rows.forEach((n) => {
          const preview = stripHtml(n.contentHtml).slice(0, 60);
          console.log(`- ${n.id} [${n.updatedAt || n.createdAt}] ${n.title}${preview ? ` · ${preview}` : ''}`);
        });
      });
    } else if (cmd === 'notes create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <笔记标题>');
      if (!Array.isArray(data.notes)) data.notes = [];
      const linkedMeetingIds = provided.has('meetings') ? parseNoteLinkIds(flags.meetings, data.meetings, '--meetings') : [];
      const linkedItemIds = provided.has('items') ? parseNoteLinkIds(flags.items, data.workItems, '--items') : [];
      const id = allocateId(data, 'NOTE', data.notes);
      const stamp = `${today} ${new Date().toTimeString().slice(0, 5)}`;
      const tags = flags.tags
        ? String(flags.tags)
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean)
        : [];
      const note = {
        id,
        title: flags.title.trim(),
        projectId: flags.project || '',
        linkedMeetingIds,
        linkedItemIds,
        tags,
        contentHtml: addMentionSpans(plainTextToHtml(flags.content || ''), data.people),
        pinned: false,
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: actor,
        source,
      };
      data.notes.unshift(note);
      commitSqliteMutation(ctx, { notes: [note], sequences: ['NOTE'] });
      output({ ok: true, note }, flags, () => console.log(`已创建自由笔记 ${note.id} · ${note.title}`));
    } else if (cmd === 'notes update') {
      if (!flags.id || (!provided.has('meetings') && !provided.has('items'))) {
        throw new Error('请提供 --id 及 --meetings 或 --items');
      }
      const note = (data.notes || []).find((entry) => entry.id === flags.id);
      if (!note) throw new Error(`未找到笔记: ${flags.id}`);
      const linkedMeetingIds = provided.has('meetings') ? parseNoteLinkIds(flags.meetings, data.meetings, '--meetings') : undefined;
      const linkedItemIds = provided.has('items') ? parseNoteLinkIds(flags.items, data.workItems, '--items') : undefined;
      if (linkedMeetingIds !== undefined) note.linkedMeetingIds = linkedMeetingIds;
      if (linkedItemIds !== undefined) note.linkedItemIds = linkedItemIds;
      note.updatedAt = `${today} ${new Date().toTimeString().slice(0, 5)}`;
      note.updatedBy = actor;
      commitSqliteMutation(ctx, { notes: [note] });
      output({ ok: true, note }, flags, () => console.log(`已更新笔记关联 ${note.id} · ${note.title}`));
    } else if (cmd === 'search') {
      const keyword = (positional.slice(1).join(' ').trim() || flags.text || '').trim();
      if (!keyword) throw new Error('请提供检索关键词，例如：pmbook search 验收');
      const q = keyword.toLowerCase();
      const projectFilter = flags.project || undefined;
      const has = (...parts) => parts.some((v) => String(v ?? '').toLowerCase().includes(q));
      const ftsHits = ctx.searchHits ?? searchWorkspaceFts(ctx.db, keyword, { projectId: projectFilter, limit: 200 });

      const byId = {
        work_item: new Map((data.workItems || []).map((w) => [w.id, w])),
        note: new Map((data.notes || []).map((n) => [n.id, n])),
        meeting: new Map((data.meetings || []).map((m) => [m.id, m])),
        milestone: new Map((data.milestones || []).map((ms) => [ms.id, ms])),
        risk: new Map((data.risks || []).map((r) => [r.id, r])),
        contract: new Map((data.contracts || []).map((c) => [c.id, c])),
        file: new Map((data.files || []).map((f) => [f.id, f])),
        signal: new Map((data.signals || []).map((s) => [s.id, s])),
      };

      const results = {
        projects: (data.projects || [])
          .filter((p) => (!projectFilter || p.id === projectFilter) && has(p.id, p.code, p.name, p.client, p.phase, p.myRole, p.rootPath))
          .map((p) => ({ id: p.id, code: p.code, name: p.name, phase: p.phase, health: p.health })),
        workItems: [],
        notes: [],
        meetings: [],
        milestones: [],
        risks: [],
        contracts: [],
        files: [],
        signals: [],
        worklogs: (data.worklogs || [])
          .filter((wl) => (!projectFilter || wl.projectId === projectFilter) && has(wl.id, wl.note, wl.date))
          .map((wl) => ({ id: wl.id, date: wl.date, projectId: wl.projectId, personId: wl.personId, hours: wl.hours, note: wl.note })),
      };

      for (const hit of ftsHits) {
        if (hit.entityType === 'work_item') {
          const w = byId.work_item.get(hit.entityId);
          results.workItems.push(
            w
              ? { id: w.id, projectId: w.projectId, status: w.recurrence ? '周期任务' : w.status, title: w.title, ...(w.recurrence ? { recurrence: w.recurrence } : {}), snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, status: '', title: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'note') {
          const n = byId.note.get(hit.entityId);
          results.notes.push(
            n
              ? { id: n.id, projectId: n.projectId, title: n.title, updatedAt: n.updatedAt, snippet: hit.snippet || stripHtml(n.contentHtml).slice(0, 100) }
              : { id: hit.entityId, projectId: hit.projectId, title: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'meeting') {
          const m = byId.meeting.get(hit.entityId);
          results.meetings.push(
            m
              ? { id: m.id, projectId: m.projectId, date: m.date, title: m.title, snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, title: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'milestone') {
          const ms = byId.milestone.get(hit.entityId);
          results.milestones.push(
            ms
              ? { id: ms.id, projectId: ms.projectId, targetDate: ms.targetDate, status: ms.status, title: ms.title, snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, title: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'risk') {
          const r = byId.risk.get(hit.entityId);
          results.risks.push(
            r
              ? { id: r.id, projectId: r.projectId, kind: r.kind, level: r.level, status: r.status, title: r.title, snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, title: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'contract') {
          const c = byId.contract.get(hit.entityId);
          results.contracts.push(
            c
              ? { id: c.id, projectId: c.projectId, code: c.code, name: c.name, snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, name: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'file') {
          const f = byId.file.get(hit.entityId);
          results.files.push(
            f
              ? { id: f.id, projectId: f.projectId, folder: f.folder, name: f.name, status: f.status, snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, name: hit.title, snippet: hit.snippet }
          );
        } else if (hit.entityType === 'signal') {
          const s = byId.signal.get(hit.entityId);
          results.signals.push(
            s
              ? { id: s.id, projectId: s.projectId, sourceHint: s.sourceHint, raw: s.raw, snippet: hit.snippet }
              : { id: hit.entityId, projectId: hit.projectId, title: hit.title, snippet: hit.snippet }
          );
        }
      }

      const totalHits = Object.values(results).reduce((s, arr) => s + arr.length, 0);
      output({ keyword, projectFilter: projectFilter || 'ALL', totalHits, results, ftsHits }, flags, (out) => {
        console.log(`全局全文检索「${out.keyword}」（共命中 ${out.totalHits} 条）`);
        const labels = [
          ['projects', '项目'],
          ['workItems', '事项'],
          ['notes', '自由笔记'],
          ['meetings', '会议纪要'],
          ['milestones', '里程碑'],
          ['risks', '风险与问题'],
          ['contracts', '合同与付款'],
          ['files', '本地资料'],
          ['signals', '快速捕获'],
          ['worklogs', '工作与工时'],
        ];
        for (const [k, label] of labels) {
          const arr = out.results[k];
          if (!arr.length) continue;
          console.log(`\n[${label} · ${arr.length}]`);
          arr.forEach((row) => console.log(`  - ${row.id} ${row.title || row.name || row.note || row.sourceHint || row.raw}`));
        }
      });
    } else if (cmd === 'analytics summary') {
      const range = flags.range || 'week';
      if (!['day', 'week', 'month', 'year', 'all'].includes(range)) {
        throw new Error('--range 须为 day|week|month|year|all');
      }
      const projectFilter = provided.has('project') && flags.project && flags.project !== 'all' ? flags.project : null;
      const personFilter = provided.has('person') && flags.person && flags.person !== 'all' ? flags.person : null;
      const dateInRange = (d) => {
        const clean = String(d || '').slice(0, 10);
        if (range === 'day') return clean === today;
        if (range === 'week') return isDateInWeek(clean, today);
        if (range === 'month') return clean.slice(0, 7) === today.slice(0, 7);
        if (range === 'year') return clean.slice(0, 4) === today.slice(0, 4);
        return true;
      };
      const { before: _before, ...sqlDateBounds } = analyticsDateBounds(range, today);
      const sqlAnalytics = queryWorkspaceAnalytics(ctx.db, {
        ...(projectFilter ? { projectId: projectFilter } : {}),
        ...(personFilter ? { personId: personFilter } : {}),
        ...sqlDateBounds,
      });
      const periodLabel =
        range === 'day'
          ? today
          : range === 'week'
            ? week.label
            : range === 'month'
              ? today.slice(0, 7)
              : range === 'year'
                ? `${today.slice(0, 4)} 全年`
                : '全部历史';

      const scopedLogs = (data.worklogs || []).filter(
        (wl) => dateInRange(wl.date) && (!projectFilter || wl.projectId === projectFilter) && (!personFilter || wl.personId === personFilter)
      );
      const isPlannedLog = (wl) => wl?.entryType === 'planned' || wl?.entryType === 'prefill';
      const actualScopedLogs = scopedLogs.filter((wl) => !isPlannedLog(wl));
      const pendingHoursLogs = actualScopedLogs.filter((wl) => typeof wl.hours !== 'number' || !Number.isFinite(wl.hours)).length;
      const numericLogs = actualScopedLogs.filter((wl) => typeof wl.hours === 'number' && Number.isFinite(wl.hours) && wl.hours > 0);
      const totalHoursRaw = personFilter
        ? numericLogs.reduce((s, wl) => s + wl.hours, 0)
        : sqlAnalytics.hoursSummary.totalActualHours;
      const totalHours = Number(totalHoursRaw.toFixed(1));
      const totalDays = Number((totalHoursRaw / hpd).toFixed(2));

      // Per-person-per-day sum for accurate extra hours (> hpd, default 8h)
      const dayPersonHours = new Map();
      const projMap = new Map();
      const personMap = new Map();

      for (const wl of numericLogs) {
        const pid = wl.projectId || 'COMMON';
        const uid = wl.personId || 'U-ME';
        if (isStrictYmd(wl.date)) {
          const dpKey = `${uid}::${wl.date}`;
          dayPersonHours.set(dpKey, (dayPersonHours.get(dpKey) || 0) + wl.hours);
        }

        if (!projMap.has(pid)) {
          const proj = pid === 'COMMON' ? null : (data.projects || []).find((p) => p.id === pid);
          projMap.set(pid, {
            projectId: pid === 'COMMON' ? '' : pid,
            projectName: proj ? proj.name : '日常跨项目协同',
            hours: 0,
            manDays: 0,
            logCount: 0,
          });
        }
        const pBucket = projMap.get(pid);
        pBucket.hours += wl.hours;
        pBucket.logCount += 1;

        if (!personMap.has(uid)) {
          const person = (data.people || []).find((u) => u.id === uid);
          personMap.set(uid, {
            personId: uid,
            personName: person ? person.name : uid,
            hours: 0,
            manDays: 0,
            extraHours: 0,
            logCount: 0,
          });
        }
        const uBucket = personMap.get(uid);
        uBucket.hours += wl.hours;
        uBucket.logCount += 1;
      }

      let extraHoursRaw = 0;
      for (const [dpKey, daySum] of dayPersonHours.entries()) {
        if (daySum > hpd) {
          const extra = daySum - hpd;
          extraHoursRaw += extra;
          const uid = dpKey.split('::')[0];
          if (personMap.has(uid)) personMap.get(uid).extraHours += extra;
        }
      }

      const byProject = [...projMap.values()]
        .map((row) => ({
          ...row,
          hours: Number(row.hours.toFixed(1)),
          manDays: Number((row.hours / hpd).toFixed(2)),
          sharePercent: totalHoursRaw > 0 ? Number(((row.hours / totalHoursRaw) * 100).toFixed(1)) : 0,
        }))
        .sort((a, b) => b.hours - a.hours);

      const byPerson = [...personMap.values()]
        .map((row) => ({
          ...row,
          hours: Number(row.hours.toFixed(1)),
          manDays: Number((row.hours / hpd).toFixed(2)),
          extraHours: Number(row.extraHours.toFixed(1)),
        }))
        .sort((a, b) => b.hours - a.hours);

      const rollup = computeHierarchyRollup({
        worklogs: scopedLogs,
        workItems: data.workItems || [],
        contracts: data.contracts || [],
      });
      const byContractModule = [];
      for (const c of data.contracts || []) {
        const flatMods = flattenHierarchyTree(c.modules || [], (m) => m.name);
        for (const entry of flatMods) {
          const mod = entry.node;
          const bucket = rollup.byModuleId.get(mod.id);
          if (!bucket || bucket.cumulativeHours <= 0) continue;
          byContractModule.push({
            contractId: c.id,
            contractName: c.name,
            moduleId: mod.id,
            parentId: mod.parentId ?? null,
            code: mod.code || '',
            name: mod.name,
            scope: mod.scope === 'out' ? 'out' : 'in',
            depth: entry.depth,
            pathNames: entry.pathNames,
            directHours: Number(bucket.directHours.toFixed(1)),
            descendantHours: Number(bucket.descendantHours.toFixed(1)),
            cumulativeHours: Number(bucket.cumulativeHours.toFixed(1)),
            directLogCount: bucket.directLogCount,
          });
        }
      }

      const summary = {
        range,
        periodLabel,
        projectFilter: projectFilter || 'ALL',
        personFilter: personFilter || 'ALL',
        hoursPerDay: hpd,
        totalLogs: actualScopedLogs.length,
        pendingHoursLogs,
        totalHours,
        plannedHours: personFilter ? Number(rollup.plannedHours.toFixed(1)) : Number(sqlAnalytics.hoursSummary.totalPlannedHours.toFixed(1)),
        totalDays,
        extraHours: Number(extraHoursRaw.toFixed(1)),
        extraDays: Number((extraHoursRaw / hpd).toFixed(2)),
        inContractHours: Number(rollup.inContractHours.toFixed(1)),
        outContractHours: Number(rollup.outContractHours.toFixed(1)),
        unassignedModuleHours: Number(rollup.unassignedModuleHours.toFixed(1)),
        byContractModule,
        byProject,
        byPerson,
        byContractScope: sqlAnalytics.byContractScope,
        byWorkCategory: sqlAnalytics.byWorkCategory,
        itemHealth: sqlAnalytics.itemHealth,
      };
      output(summary, flags, (s) => {
        console.log(`工时与投入汇总 [${s.periodLabel} · 人员: ${s.personFilter}]`);
        console.log(
          `- 总工时: ${s.totalHours.toFixed(1)}h (${s.totalDays.toFixed(2)} 人天) · 计划/预填工时: ${s.plannedHours.toFixed(1)}h · 超出每日 ${s.hoursPerDay}h 加班: ${s.extraHours.toFixed(1)}h · 记录: ${s.totalLogs} 条`
        );
        console.log(
          `- 合同口径: 合同内 ${s.inContractHours.toFixed(1)}h · 合同外 ${s.outContractHours.toFixed(1)}h · 未关联合同模块 ${s.unassignedModuleHours.toFixed(1)}h`
        );
        if (s.byProject.length) {
          console.log('\n按项目分布:');
          s.byProject.forEach((p) =>
            console.log(`  - ${p.projectName}: ${p.hours.toFixed(1)}h (${p.manDays.toFixed(2)} 人天 · ${p.sharePercent}%)`)
          );
        }
        if (s.byContractModule.length) {
          console.log('\n按合同功能模块归集:');
          s.byContractModule.forEach((m) =>
            console.log(
              `  ${'  '.repeat(m.depth)}- [${m.contractName}] ${m.code ? `${m.code} ` : ''}${m.name}: 直接 ${m.directHours.toFixed(1)}h / 累计 ${m.cumulativeHours.toFixed(1)}h`
            )
          );
        }
      });
    } else if (cmd === 'meetings list') {
      const list = data.meetings.filter((meeting) => meetingBelongsToProject(meeting, flags.project));
      const itemById = new Map(data.workItems.map((item) => [item.id, item]));
      const summary = list.map((m) => {
        const unresolved = (m.candidates || []).filter((candidate) =>
          isMeetingCandidateUnresolved(candidate, itemById.get(candidate.targetItemId), today)).length;
        return { id: m.id, projectId: m.projectId, date: m.date, title: m.title, recurrence: m.recurrence, seriesId: m.seriesId, occurrenceDate: m.occurrenceDate, ...(m.cancelledOccurrence ? { cancelledOccurrence: true } : {}), ...(m.cancelledSeries ? { cancelledSeries: true } : {}), unresolvedCount: unresolved };
      });
      output(summary, flags, (rows) => {
        console.log(`会议记录（共 ${rows.length} 场）`);
        rows.forEach((m) => console.log(`- ${m.id} [${m.date}] ${m.title}${m.cancelledSeries ? ' [系列已停止]' : m.cancelledOccurrence ? ' [已取消]' : ''} · 未关闭遗留 ${m.unresolvedCount} 项`));
      });
    } else if (cmd === 'meetings create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <会议主题>');
      const mtgDatePrefix = provided.has('date') ? assertStrictYmd(flags.date, '会议日期') : today;
      const frequency = provided.has('frequency') ? String(flags.frequency).trim() : '';
      if (frequency && !['daily', 'weekly', 'monthly'].includes(frequency)) throw new Error('--frequency 须为 daily|weekly|monthly');
      const until = provided.has('until') ? assertStrictYmd(flags.until, '重复结束日期') : '';
      if (until && (!frequency || until < mtgDatePrefix)) throw new Error('重复结束日期必须不早于会议日期且需要重复频率');
      const holidayPolicy = provided.has('holiday-policy') ? String(flags['holiday-policy']).trim() : '';
      if (holidayPolicy && !['none', 'next_workday', 'prev_workday', 'skip'].includes(holidayPolicy)) {
        throw new Error('--holiday-policy 须为 none|next_workday|prev_workday|skip');
      }
      if (holidayPolicy && holidayPolicy !== 'none' && !frequency) throw new Error('--holiday-policy 需要配合 --frequency 使用');
      const meetingTime = provided.has('time') ? assertMeetingTime(flags.time) : '';
      const nowTime = new Date().toTimeString().slice(0, 5);
      const id = allocateId(data, 'MTG', data.meetings);
      const mtg = {
        id,
        projectId: provided.has('project') ? flags.project : '',
        relatedProjectIds: [],
        title: flags.title.trim(),
        ...(provided.has('summary') ? { summary: String(flags.summary || '').trim() } : {}),
        date: meetingTime ? `${mtgDatePrefix} ${meetingTime}` : mtgDatePrefix,
        ...(frequency ? { recurrence: { frequency, ...(until ? { until } : {}), ...(holidayPolicy && holidayPolicy !== 'none' ? { holidayPolicy } : {}) } } : {}),
        createdAt: `${today} ${nowTime}`,
        location: 'CLI 导入',
        attendees: ['U-ME'],
        mediaFiles: [],
        transcriptSnippet: '',
        notesHtml: flags.note ? String(flags.note).split('\n') : [],
        candidates: [],
        createdBy: actor,
        source,
      };
      data.meetings.unshift(mtg);
      commitSqliteMutation(ctx, { meetings: [mtg], sequences: ['MTG'] });
      output({ ok: true, meeting: mtg }, flags, () => console.log(`已创建会议 ${mtg.id} · ${mtg.title}`));
    } else if (cmd === 'meetings update') {
      const series = data.meetings.find((meeting) => meeting.id === flags.id);
      if (!series) throw new Error(`会议不存在: ${flags.id}`);
      if (!['title', 'summary', 'date', 'time', 'frequency', 'until', 'holiday-policy', 'restore-series', 'note', 'project'].some((field) => provided.has(field))) throw new Error('请提供待修改的会议字段');
      let meeting = series;
      let occurrenceDate = '';
      if (provided.has('occurrence')) {
        occurrenceDate = assertMeetingOccurrence(data, series, flags.occurrence);
        if (provided.has('frequency') || provided.has('until') || provided.has('holiday-policy') || provided.has('restore-series')) {
          throw new Error('单次会议不能修改系列重复规则');
        }
        meeting = data.meetings.find((entry) => entry.seriesId === series.id && entry.occurrenceDate === occurrenceDate);
        if (!meeting) {
          const displayed = meetingWorklogDate(series, occurrenceDate, data.meetings, data.workspaceConfig?.holidays) || occurrenceDate;
          meeting = { id: `${series.id}@${occurrenceDate}`, projectId: series.projectId, relatedProjectIds: [...(series.relatedProjectIds || [])], title: series.title,
            ...(series.summary ? { summary: series.summary } : {}),
            date: `${displayed}${series.date.slice(10)}`, createdAt: today, location: series.location, attendees: [...(series.attendees || [])],
            mediaFiles: [], transcriptSnippet: '', notesHtml: [], candidates: [], seriesId: series.id, occurrenceDate };
          data.meetings.unshift(meeting);
        }
      }
      if (provided.has('restore-series')) {
        if (meeting.seriesId || !meeting.recurrence) throw new Error('仅周期会议系列本体支持 --restore-series');
        meeting.cancelledSeries = false;
      }
      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('会议主题不能为空');
      const nextDate = provided.has('date') ? assertStrictYmd(flags.date, '会议日期') : meeting.date.slice(0, 10);
      const timeSuffix = provided.has('time')
        ? (flags.time === 'none' || flags.time === '' ? '' : ` ${assertMeetingTime(flags.time)}`)
        : meeting.date.slice(10);
      const frequency = provided.has('frequency') ? String(flags.frequency || '').trim() : meeting.recurrence?.frequency || '';
      if (frequency && !['daily', 'weekly', 'monthly', 'none'].includes(frequency)) throw new Error('--frequency 须为 daily|weekly|monthly|none');
      const until = provided.has('until') ? (flags.until === 'none' ? '' : assertStrictYmd(flags.until, '重复结束日期')) : frequency === 'none' ? '' : meeting.recurrence?.until || '';
      if (until && (!frequency || frequency === 'none' || until < nextDate)) throw new Error('重复结束日期必须不早于会议日期且需要重复频率');
      const holidayPolicy = provided.has('holiday-policy')
        ? String(flags['holiday-policy'] || '').trim()
        : (frequency === 'none' ? '' : meeting.recurrence?.holidayPolicy || '');
      if (holidayPolicy && !['none', 'next_workday', 'prev_workday', 'skip'].includes(holidayPolicy)) {
        throw new Error('--holiday-policy 须为 none|next_workday|prev_workday|skip');
      }
      if (holidayPolicy && holidayPolicy !== 'none' && (!frequency || frequency === 'none')) {
        throw new Error('--holiday-policy 需要有效的重复频率');
      }
      if (provided.has('title')) meeting.title = flags.title.trim();
      if (provided.has('summary')) meeting.summary = String(flags.summary || '').trim();
      if (provided.has('project')) {
        const nextProject = flags.project === 'none' ? '' : String(flags.project || '').trim();
        if (nextProject && !data.projects.some((p) => p.id === nextProject)) throw new Error(`项目不存在: ${nextProject}`);
        meeting.projectId = nextProject;
      }
      if (provided.has('date') || provided.has('time')) meeting.date = `${nextDate}${timeSuffix}`;
      if (provided.has('note')) meeting.notesHtml = flags.note ? String(flags.note).split('\n') : [];
      if (provided.has('frequency') || provided.has('until') || provided.has('holiday-policy')) {
        if (!frequency || frequency === 'none') delete meeting.recurrence;
        else meeting.recurrence = {
          frequency,
          ...(until ? { until } : {}),
          ...(holidayPolicy && holidayPolicy !== 'none' ? { holidayPolicy } : {}),
          ...(meeting.recurrence?.exceptions ? { exceptions: meeting.recurrence.exceptions } : {}),
        };
      }
      const parent = meeting.seriesId ? data.meetings.find((entry) => entry.id === meeting.seriesId) : null;
      if (parent?.recurrence && provided.has('date')) parent.recurrence.exceptions = { ...(parent.recurrence.exceptions || {}), [meeting.occurrenceDate]: nextDate };
      const updatedLogs = provided.has('date') && !meeting.recurrence ? data.worklogs.filter((log) =>
        log.meetingId === meeting.id || (parent && log.meetingId === parent.id && log.meetingOccurrenceDate === meeting.occurrenceDate)) : [];
      for (const log of updatedLogs) log.meetingActualDate = nextDate;
      commitSqliteMutation(ctx, { meetings: parent ? [meeting, parent] : [meeting], ...(updatedLogs.length ? { worklogs: updatedLogs } : {}), sequences: [] });
      output({ ok: true, meeting }, flags, () => console.log(`已更新会议 ${meeting.id} · ${meeting.title}`));
    } else if (cmd === 'worklogs list') {
      let rows = data.worklogs;
      if (flags.project) rows = rows.filter((l) => l.projectId === flags.project);
      if (flags.from) rows = rows.filter((l) => l.date >= flags.from);
      if (flags.to) rows = rows.filter((l) => l.date <= flags.to);
      output(rows, flags, (list) => {
        const sumH = list.filter((l) => l.entryType !== 'planned' && l.entryType !== 'prefill').reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0);
        const planned = list.filter((l) => l.entryType === 'planned' || l.entryType === 'prefill').reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0);
        console.log(`工作记录（${list.length} 条 · 实际 ${sumH.toFixed(1)}h / ${(sumH / hpd).toFixed(2)} 人天 · 计划 ${planned.toFixed(1)}h）`);
        list.forEach((l) => console.log(`- ${l.id} [${l.date || '未设置日期'}] ${l.personId} ${l.hours === null ? '待补工时' : `${l.hours}h`} · ${l.note}`));
      });
    } else if (cmd === 'worklogs add') {
      if (!String(flags.note || '').trim()) throw new Error('请提供 --note <工作内容>');
      const wlDate = provided.has('date') ? assertStrictYmd(flags.date, '日期') : today;
      const hours = provided.has('hours') ? normalizeHoursInput(flags.hours) : null;
      const workCategory = provided.has('category') ? String(flags.category ?? '').trim() : '';
      const rawEntryType = provided.has('entry-type') ? String(flags['entry-type'] ?? '').trim() : '';
      if (rawEntryType && !['actual', 'planned', 'prefill'].includes(rawEntryType)) {
        throw new Error(`无效参数 --entry-type: ${rawEntryType}（须为 actual|planned|prefill）`);
      }
      const id = allocateId(data, 'WL', data.worklogs);
      const linkedItemForAdd = flags.item ? data.workItems.find((w) => w.id === flags.item) : null;
      const linkedMeetingForAdd = flags.meeting ? data.meetings.find((meeting) => meeting.id === flags.meeting) : null;
      if (!isValidNewWorklogTarget(flags.item, flags.meeting, linkedItemForAdd, linkedMeetingForAdd)) throw new Error('请选择一个已有需求、任务或会议（--item 或 --meeting）');
      if (linkedMeetingForAdd?.cancelledOccurrence || linkedMeetingForAdd?.cancelledSeries) throw new Error('该会议已取消，不能新建关联工时');
      if (linkedMeetingForAdd?.recurrence && !provided.has('occurrence')) throw new Error('周期会议须提供 --occurrence 场次原始日期');
      if (linkedItemForAdd?.recurrence && !provided.has('occurrence')) throw new Error('周期任务须提供 --occurrence 期次日期');
      const occurrence = provided.has('occurrence') && linkedMeetingForAdd ? assertMeetingOccurrence(data, linkedMeetingForAdd, flags.occurrence) : linkedMeetingForAdd?.occurrenceDate;
      const taskOccurrence = provided.has('occurrence') && !linkedMeetingForAdd ? assertRecurringTaskOccurrence(data, linkedItemForAdd, flags.occurrence) : undefined;
      const meetingActualDate = linkedMeetingForAdd ? meetingWorklogActualDate(data, linkedMeetingForAdd, occurrence) : undefined;
      const linkedTarget = linkedItemForAdd || linkedMeetingForAdd;
      const effectiveProjId = resolveNewWorklogProject(flags.project, linkedTarget);
      if (!isWorklogProjectCompatible(effectiveProjId, linkedTarget)) throw new Error('所选项目与关联对象不匹配');
      const rawModuleFlag = provided.has('module') ? String(flags.module ?? '').trim() : '';
      const rawContractFlag = provided.has('contract') ? String(flags.contract ?? '').trim() : '';
      const isExplicitUnassigned =
        (provided.has('module') && (!rawModuleFlag || rawModuleFlag === 'none')) ||
        (!provided.has('module') && provided.has('contract') && (!rawContractFlag || rawContractFlag === 'none'));
      const autoScope = provided.has('scope') && String(flags.scope ?? '').trim() === 'auto';
      const contractOptions = autoScope ? new Set([...provided].filter((option) => option !== 'scope')) : provided;
      const cmPatch = (contractOptions.has('contract') || contractOptions.has('module') || contractOptions.has('scope'))
        ? resolveContractModulePatch(data, flags, contractOptions)
        : null;
      const attributionMode = isExplicitUnassigned
        ? 'unassigned'
        : (provided.has('module') && cmPatch?.contractModuleId) || (provided.has('contract') && cmPatch?.contractId)
          ? 'custom'
          : 'inherit';
      const explicitScope = contractOptions.has('scope') ? cmPatch?.contractScope : undefined;
      const wl = {
        id,
        date: wlDate,
        personId: provided.has('person') ? (flags.person || 'U-ME') : 'U-ME',
        recorderId: 'U-ME',
        projectId: effectiveProjId,
        itemId: flags.item || '',
        ...(taskOccurrence ? { recurringOccurrenceDate: taskOccurrence } : {}),
        ...(linkedMeetingForAdd ? { meetingId: linkedMeetingForAdd.id, meetingTitle: linkedMeetingForAdd.title } : {}),
        ...(occurrence ? { meetingOccurrenceDate: occurrence } : {}),
        ...(meetingActualDate ? { meetingActualDate } : {}),
        ...createWorklogAttribution({ attributionMode, contractId: cmPatch?.contractId,
          contractModuleId: cmPatch?.contractModuleId, contractScope: explicitScope }),
        hours,
        ...(workCategory ? { workCategory } : {}),
        ...(rawEntryType ? { entryType: rawEntryType } : {}),
        note: flags.note.trim(),
        createdBy: actor,
        source,
      };
      const mismatch = worklogContractProjectMismatch(wl, data.workItems, data.contracts);
      if (mismatch) throw new Error(describeWorklogContractProjectMismatch(mismatch));
      data.worklogs.unshift(wl);

      const tableWrites = { worklogs: [wl], sequences: ['WL'] };
      const updatedProj = recalcProjectUsedDays(data, wl.projectId, hpd);
      if (updatedProj) tableWrites.projects = [updatedProj];

      if (wl.itemId) {
        const linkedItem = data.workItems.find((w) => w.id === wl.itemId);
        if (linkedItem) {
          addMentionParticipants(linkedItem, extractMentionedPersonIds(wl.note, data.people));
          if (!Array.isArray(linkedItem.activities)) linkedItem.activities = [];
          const isActualEffective = wl.date <= today && !isPlannedEntry(wl);
          if (isActualEffective) {
            preserveNonWorklogMove(linkedItem);
            if (!linkedItem.lastMovedAt || wl.date >= linkedItem.lastMovedAt) {
              linkedItem.lastMovedAt = wl.date;
            }
          }
          const hrsTag = wl.hours !== null ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
          linkedItem.activities.unshift({
            id: createActivityId(),
            date: wl.date,
            actor,
            kind: 'progress',
            text: `${hrsTag}${wl.note}`,
            worklogId: wl.id,
            ...(wl.recurringOccurrenceDate ? { recurringOccurrenceDate: wl.recurringOccurrenceDate } : {}),
          });
          tableWrites.work_items = [linkedItem];
        }
      }

      const materialized = materializeMeetingForWorklog(data, linkedMeetingForAdd, occurrence, today);
      if (materialized) tableWrites.meetings = [materialized];
      commitSqliteMutation(ctx, tableWrites);
      output({ ok: true, worklog: wl }, flags, () => console.log(`已记录工时 ${wl.id} [${wl.date}] ${wl.hours ?? '待补'}h`));
    } else if (cmd === 'worklogs update') {
      if (!flags.id) throw new Error('请提供 --id <WL-xxx>');
      const wl = data.worklogs.find((x) => x.id === flags.id);
      if (!wl) throw new Error(`未找到工作记录: ${flags.id}`);
      const hasUpdates =
        provided.has('date') ||
        provided.has('note') ||
        provided.has('hours') ||
        provided.has('person') ||
        provided.has('project') ||
        provided.has('item') ||
        provided.has('meeting') ||
        provided.has('occurrence') ||
        provided.has('category') ||
        provided.has('entry-type') ||
        provided.has('contract') ||
        provided.has('module') ||
        provided.has('scope');
      if (!hasUpdates) {
        throw new Error('请至少提供一项待修改字段（--date / --note / --hours / --person / --project / --item / --category / --entry-type / --contract / --module / --scope）');
      }

      const nextDate = provided.has('date') ? assertStrictYmd(flags.date, '日期') : wl.date;
      if (provided.has('note') && !String(flags.note || '').trim()) {
        throw new Error('--note 不能为空');
      }
      if (provided.has('entry-type')) {
        const et = String(flags['entry-type'] ?? '').trim();
        if (et && !['actual', 'planned', 'prefill'].includes(et)) {
          throw new Error(`无效参数 --entry-type: ${et}（须为 actual|planned|prefill 或空串）`);
        }
      }
      const nextNote = provided.has('note') ? flags.note.trim() : wl.note;
      const nextHours = provided.has('hours') ? normalizeHoursInput(flags.hours) : wl.hours;
      const nextPersonId = provided.has('person') ? (flags.person || 'U-ME') : wl.personId;
      const nextItemId = provided.has('item') ? flags.item : (provided.has('meeting') && flags.meeting ? '' : wl.itemId || '');
      const nextMeetingId = provided.has('meeting') ? flags.meeting : (provided.has('item') && flags.item ? '' : wl.meetingId || '');
      const targetChanged = nextItemId !== (wl.itemId || '') || nextMeetingId !== (wl.meetingId || '');
      const nextItem = data.workItems.find((item) => item.id === nextItemId);
      const nextMeeting = data.meetings.find((meeting) => meeting.id === nextMeetingId);
      if (targetChanged && (nextMeeting?.cancelledOccurrence || nextMeeting?.cancelledSeries)) throw new Error('该会议已取消，不能新增关联工时');
      if (!isValidWorklogTarget(nextItemId, nextMeetingId, nextItem, nextMeeting, targetChanged, wl.itemId, wl.meetingId)) throw new Error('请选择一个有效的需求、任务或会议');
      const nextTarget = nextItem || nextMeeting;
      const nextProjectId = resolveUpdatedWorklogProject(flags.project, wl.projectId, targetChanged, nextTarget, provided.has('project'));
      if ((targetChanged || nextProjectId !== wl.projectId) && !isWorklogProjectCompatible(nextProjectId, nextTarget)) throw new Error('所选项目与关联对象不匹配');
      const nextOccurrence = provided.has('occurrence') && nextMeeting ? assertMeetingOccurrence(data, nextMeeting, flags.occurrence) : (targetChanged ? nextMeeting?.occurrenceDate : wl.meetingOccurrenceDate);
      const nextTaskOccurrence = provided.has('occurrence') && !nextMeeting ? assertRecurringTaskOccurrence(data, nextItem, flags.occurrence) : (targetChanged ? undefined : wl.recurringOccurrenceDate);
      if (targetChanged && nextMeeting?.recurrence && !nextOccurrence) throw new Error('周期会议须提供 --occurrence 场次原始日期');
      if (targetChanged && nextItem?.recurrence && !nextTaskOccurrence) throw new Error('周期任务须提供 --occurrence 期次日期');

      const previewProjectId = nextProjectId || (nextItemId ? nextItem?.projectId || '' : '');
      const attributionPreview = { ...wl, projectId: previewProjectId, itemId: nextItemId };
      const rawModuleFlag = provided.has('module') ? String(flags.module ?? '').trim() : '';
      const rawContractFlag = provided.has('contract') ? String(flags.contract ?? '').trim() : '';
      const isExplicitUnassigned =
        (provided.has('module') && (!rawModuleFlag || rawModuleFlag === 'none')) ||
        (!provided.has('module') && provided.has('contract') && (!rawContractFlag || rawContractFlag === 'none'));
      const autoScope = provided.has('scope') && String(flags.scope ?? '').trim() === 'auto';
      const contractOptions = autoScope ? new Set([...provided].filter((option) => option !== 'scope')) : provided;
      const cmPatch = (contractOptions.has('contract') || contractOptions.has('module') || contractOptions.has('scope'))
        ? resolveContractModulePatch(data, flags, contractOptions, attributionPreview)
        : null;
      if (isExplicitUnassigned) {
        const attribution = createWorklogAttribution({ attributionMode: 'unassigned',
          contractScope: contractOptions.has('scope') ? cmPatch.contractScope : attributionPreview.contractScope });
        Object.assign(attributionPreview, attribution);
        if (attribution.contractScope === undefined) delete attributionPreview.contractScope;
      } else if (cmPatch) {
        if (provided.has('module')) {
          attributionPreview.attributionMode = 'custom';
          if (cmPatch.contractId) attributionPreview.contractId = cmPatch.contractId;
          else delete attributionPreview.contractId;
          if (cmPatch.contractModuleId) attributionPreview.contractModuleId = cmPatch.contractModuleId;
          else delete attributionPreview.contractModuleId;
        } else if (provided.has('contract')) {
          if (cmPatch.contractId) attributionPreview.contractId = cmPatch.contractId;
          else delete attributionPreview.contractId;
          if (cmPatch.contractModuleId) attributionPreview.contractModuleId = cmPatch.contractModuleId;
          else delete attributionPreview.contractModuleId;
          attributionPreview.attributionMode = 'custom';
        }
        if (contractOptions.has('scope')) {
          attributionPreview.contractScope = cmPatch.contractScope;
        }
      }
      if (!provided.has('contract') && !provided.has('module') && provided.has('item') &&
          nextItemId !== wl.itemId && attributionPreview.attributionMode !== 'unassigned') {
        attributionPreview.attributionMode = 'inherit';
        delete attributionPreview.contractId;
        delete attributionPreview.contractModuleId;
      }
      if (autoScope) delete attributionPreview.contractScope;
      if (targetChanged || nextProjectId !== wl.projectId || provided.has('contract') || provided.has('module')) {
        const mismatch = worklogContractProjectMismatch(attributionPreview, data.workItems, data.contracts);
        if (mismatch) throw new Error(describeWorklogContractProjectMismatch(mismatch));
      }
      const oldProjId = wl.projectId;
      const oldItemId = wl.itemId;
      const oldDate = wl.date;
      const oldEntryType = wl.entryType;

      const wlById = new Map((data.worklogs || []).map((entry) => [entry.id, entry]));
      const recomputeItemLastMoved = (item, removedOrOld) => {
        item.lastMovedAt = worklogLastMovedAt(item, today, wlById, removedOrOld);
      };

      wl.date = nextDate;
      wl.note = nextNote;
      wl.hours = nextHours;
      wl.personId = nextPersonId;
      wl.projectId = nextProjectId;
      wl.itemId = nextItemId;
      if (targetChanged) {
        delete wl.itemTitle;
        if (nextMeeting) { wl.meetingId = nextMeeting.id; wl.meetingTitle = nextMeeting.title; }
        else { delete wl.meetingId; delete wl.meetingTitle; }
      }
      if (nextOccurrence) wl.meetingOccurrenceDate = nextOccurrence;
      else delete wl.meetingOccurrenceDate;
      if (nextTaskOccurrence) wl.recurringOccurrenceDate = nextTaskOccurrence;
      else delete wl.recurringOccurrenceDate;
      if (targetChanged || provided.has('occurrence')) {
        const meetingActualDate = nextMeeting ? meetingWorklogActualDate(data, nextMeeting, nextOccurrence) : undefined;
        if (meetingActualDate) wl.meetingActualDate = meetingActualDate;
        else delete wl.meetingActualDate;
      }
      if ((targetChanged || provided.has('project')) && !wl.projectId && wl.itemId) {
        wl.projectId = data.workItems.find((w) => w.id === wl.itemId)?.projectId || '';
      }
      if (provided.has('category')) {
        const cat = String(flags.category ?? '').trim();
        if (cat) wl.workCategory = cat;
        else delete wl.workCategory;
      }
      if (provided.has('entry-type')) {
        const et = String(flags['entry-type'] ?? '').trim();
        if (et) wl.entryType = et;
        else delete wl.entryType;
      }
      for (const key of ['attributionMode', 'contractId', 'contractModuleId', 'contractScope']) {
        if (Object.prototype.hasOwnProperty.call(attributionPreview, key)) wl[key] = attributionPreview[key];
        else delete wl[key];
      }
      if (!wl.createdBy) wl.createdBy = actor;
      wl.updatedBy = actor;
      if (provided.has('source') || !wl.source) wl.source = source;

      const affectedProjectsMap = new Map();
      const oldProj = recalcProjectUsedDays(data, oldProjId, hpd);
      if (oldProj) affectedProjectsMap.set(oldProj.id, oldProj);
      const newProj = recalcProjectUsedDays(data, wl.projectId, hpd);
      if (newProj) affectedProjectsMap.set(newProj.id, newProj);

      const hrsTag = wl.hours !== null ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
      const syncedText = `${hrsTag}${wl.note}`;
      const affectedItemsMap = new Map();
      let hadLinkedActivityOnOld = false;

      const wasActualEffective = oldDate <= today && !isPlannedEntry({ entryType: oldEntryType });
      const isActualEffective = wl.date <= today && !isPlannedEntry(wl);
      for (const item of data.workItems) {
        if (!Array.isArray(item.activities)) continue;
        const hasLinked = item.activities.some((a) => a.worklogId === wl.id);
        if (!hasLinked) continue;
        if (wl.itemId === item.id) {
          if (isActualEffective && (!wasActualEffective || wl.date > oldDate)) {
            preserveNonWorklogMove(item);
          }
          for (const act of item.activities) {
            if (act.worklogId === wl.id) {
              act.date = wl.date;
              act.text = syncedText;
              if (wl.recurringOccurrenceDate) act.recurringOccurrenceDate = wl.recurringOccurrenceDate;
              else delete act.recurringOccurrenceDate;
              if (provided.has('actor') || !act.actor) act.actor = actor;
            }
          }
          if (!isActualEffective || wl.date < oldDate) {
            recomputeItemLastMoved(item, oldDate);
          } else if (!item.lastMovedAt || wl.date >= item.lastMovedAt) {
            item.lastMovedAt = wl.date;
          }
          affectedItemsMap.set(item.id, item);
        } else {
          if (item.id === oldItemId) hadLinkedActivityOnOld = true;
          item.activities = item.activities.filter((a) => a.worklogId !== wl.id);
          recomputeItemLastMoved(item, oldDate);
          affectedItemsMap.set(item.id, item);
        }
      }

      if (wl.itemId && provided.has('item') && oldItemId !== wl.itemId && wl.syncToItemProgress !== false && (hadLinkedActivityOnOld || !oldItemId)) {
          const targetItem = data.workItems.find((w) => w.id === wl.itemId);
          if (targetItem) {
            if (!Array.isArray(targetItem.activities)) targetItem.activities = [];
            if (isActualEffective) {
              preserveNonWorklogMove(targetItem);
            }
            if (!targetItem.activities.some((a) => a.worklogId === wl.id)) {
              targetItem.activities.unshift({
                id: createActivityId(),
                date: wl.date,
                actor,
                kind: 'progress',
                text: syncedText,
                worklogId: wl.id,
                ...(wl.recurringOccurrenceDate ? { recurringOccurrenceDate: wl.recurringOccurrenceDate } : {}),
              });
              if (isActualEffective && (!targetItem.lastMovedAt || wl.date >= targetItem.lastMovedAt)) {
                targetItem.lastMovedAt = wl.date;
              }
              affectedItemsMap.set(targetItem.id, targetItem);
            }
          }
        }

        if (wl.itemId) {
          const target = data.workItems.find((w) => w.id === wl.itemId);
          if (target) {
            addMentionParticipants(target, extractMentionedPersonIds(wl.note, data.people));
            affectedItemsMap.set(target.id, target);
          }
        }
        const tableWrites = { worklogs: [wl], sequences: [] };
        if (affectedProjectsMap.size > 0) tableWrites.projects = [...affectedProjectsMap.values()];
        if (affectedItemsMap.size > 0) tableWrites.work_items = [...affectedItemsMap.values()];
        const materialized = targetChanged || provided.has('occurrence')
          ? materializeMeetingForWorklog(data, nextMeeting, nextOccurrence, today) : null;
        if (materialized) tableWrites.meetings = [materialized];
        commitSqliteMutation(ctx, tableWrites);
        output({ ok: true, worklog: wl }, flags, () => console.log(`已更新工作记录 ${wl.id}`));
      } else if (cmd === 'worklogs delete') {
        if (!flags.id) throw new Error('请提供 --id <WL-001>');
        const wlIdx = data.worklogs.findIndex((x) => x.id === flags.id);
        if (wlIdx < 0) throw new Error(`未找到工作记录: ${flags.id}`);
        const wl = data.worklogs[wlIdx];
        const oldDate = wl.date;
        data.worklogs.splice(wlIdx, 1);

        const wlByIdDel = new Map((data.worklogs || []).map((entry) => [entry.id, entry]));
        const affectedItems = [];
        for (const item of data.workItems) {
          const removal = planWorklogProgressRemoval(item, wl.id, oldDate, today, wlByIdDel);
          if (!removal) continue;
          item.activities = removal.activities;
          item.lastMovedAt = removal.lastMovedAt;
          affectedItems.push(item);
        }

        const affectedProj = recalcProjectUsedDays(data, wl.projectId, hpd);
        const tableWrites = { deletes: { worklogs: [wl.id] }, sequences: [] };
        if (affectedProj) tableWrites.projects = [affectedProj];
        if (affectedItems.length > 0) tableWrites.work_items = affectedItems;
        commitSqliteMutation(ctx, tableWrites);
        output({ ok: true, deletedId: wl.id }, flags, () => console.log(`已删除工作记录 ${wl.id}`));
      } else if (cmd === 'resources inventory') {
        const scoped = flags.project ? data.files.filter((f) => f.projectId === flags.project) : data.files;
        const summary = {
          project: flags.project || 'ALL',
          totalFiles: scoped.length,
          okFiles: scoped.filter((f) => f.status !== 'missing').length,
          missingFiles: scoped.filter((f) => f.status === 'missing').length,
          unsorted99: scoped.filter((f) => f.folder === '99-未归档').length,
          brokenLinks: scoped.filter((f) => f.status === 'missing').map((f) => ({ id: f.id, folder: f.folder, relativePath: f.relativePath, name: f.name })),
        };
        output(summary, flags, (s) => {
          console.log(`本地资料盘点 [${s.project}]：总计 ${s.totalFiles} · 正常 ${s.okFiles} · 失联 ${s.missingFiles} · 99-未归档 ${s.unsorted99}`);
        });
      } else if (cmd === 'reports preview') {
        const weekAllLogs = data.worklogs.filter((l) => isDateInWeek(l.date, today));
        const weekLogs = weekAllLogs.filter((l) => l.entryType !== 'planned' && l.entryType !== 'prefill');
        const weekPlannedLogs = weekAllLogs.filter((l) => l.entryType === 'planned' || l.entryType === 'prefill');
        const totalHours = Number(weekLogs.reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0).toFixed(1));
        const plannedHours = Number(
          weekPlannedLogs.reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0).toFixed(1)
        );
        const payload = {
          period: week.label,
          weekStart: week.start,
          weekEnd: week.end,
          hoursPerDay: hpd,
          totalLogs: weekLogs.length,
          plannedLogs: weekPlannedLogs.length,
          historicalLogsExcluded: data.worklogs.length - weekAllLogs.length,
          totalHours,
          plannedHours,
          totalDays: Number((totalHours / hpd).toFixed(2)),
          projectCount: data.projects.filter((p) => !p.archived).length,
        };
        output(payload, flags, (p) => {
          console.log(`# PM Book 本周报草稿 (${p.period})`);
          console.log(`- 统计周期：${p.weekStart} ~ ${p.weekEnd}（已排除 ${p.historicalLogsExcluded} 条历史记录）`);
          console.log(`- 已登记工时：${p.totalHours.toFixed(1)}h（${p.totalDays.toFixed(2)} 人天，按 ${p.hoursPerDay}h/天）`);
          if (p.plannedHours > 0 || p.plannedLogs > 0) {
            console.log(`- 计划/预填工时（不计入实际工时）：${p.plannedHours.toFixed(1)}h（${p.plannedLogs} 条）`);
          }
        });
      } else {
        throw new Error(`未知命令: ${cmd}（运行 pmbook help 查看可用命令）`);
      }
    } catch (err) {
      if (ctx.inTransaction && ctx.db) {
        try { ctx.db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
        ctx.inTransaction = false;
      }
      throw err;
    } finally {
      if (ctx.readTransaction && ctx.inTransaction && ctx.db) {
        ctx.db.exec('COMMIT');
        ctx.inTransaction = false;
      }
      if (ctx.db) ctx.db.close();
    }
  }

let homeAccessLease;
try {
  const args = process.argv.slice(2);
  homeAccessLease = homeLocation.acquireHomeLease(args[0] === 'config' && ['move-home', 'use-home'].includes(args[1]));
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  homeAccessLease?.close();
}
