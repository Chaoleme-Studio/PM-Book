#!/usr/bin/env node
/**
 * PM Book Unified Same-Core Local CLI
 * Directly reads & writes the SQLite workspace (`pmbook.db`) via built-in `node:sqlite`,
 * sharing identical schema, monotonic non-reusable IDs, and business rules with the Electron app.
 * Also supports reading legacy `--data <file.json>` fixtures for compatibility.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_FILENAME = 'pmbook.db';
const LEGACY_JSON_FILENAME = 'pmbook-workspace.json';
const APP_NAMES = ['PM Book Dev', 'PM Book'];

function formatLocalDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function todayLocalStr(now = new Date()) {
  return formatLocalDate(now);
}

function parseLocalDate(dateStr) {
  const clean = String(dateStr ?? '').trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function getWeekRange(refDateStr = todayLocalStr()) {
  const base = parseLocalDate(refDateStr) ?? new Date();
  const localDay = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const offsetFromMonday = (localDay.getDay() + 6) % 7;
  const monday = new Date(localDay);
  monday.setDate(localDay.getDate() - offsetFromMonday);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const isoYear = thursday.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Offset = (jan4.getDay() + 6) % 7;
  const week1Monday = new Date(jan4);
  week1Monday.setDate(jan4.getDate() - jan4Offset);
  const isoWeek = Math.floor(Math.round((monday.getTime() - week1Monday.getTime()) / 86400000) / 7) + 1;

  const start = formatLocalDate(monday);
  const end = formatLocalDate(sunday);
  return {
    start,
    end,
    isoYear,
    isoWeek,
    label: `${isoYear}-W${String(isoWeek).padStart(2, '0')} (${start.slice(5, 7)}/${start.slice(8, 10)} - ${end.slice(5, 7)}/${end.slice(8, 10)})`,
  };
}

function isDateInWeek(dateStr, refDateStr = todayLocalStr()) {
  const clean = String(dateStr ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  const range = getWeekRange(refDateStr);
  return clean >= range.start && clean <= range.end;
}

function daysBetween(dateStr, refStr = todayLocalStr()) {
  const refDt = parseLocalDate(refStr);
  if (!refDt || !dateStr) return null;
  const exact = parseLocalDate(dateStr);
  if (exact) return Math.max(0, Math.round((refDt.getTime() - exact.getTime()) / 86400000));
  if (/^\d{4}-\d{2}/.test(String(dateStr))) {
    const approx = parseLocalDate(`${String(dateStr).slice(0, 7)}-15`);
    if (approx) return Math.max(0, Math.round((refDt.getTime() - approx.getTime()) / 86400000));
  }
  return null;
}

function getDefaultBaseDirs() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return APP_NAMES.map((n) => path.join(home, 'Library', 'Application Support', n));
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return APP_NAMES.map((n) => path.join(base, n));
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return APP_NAMES.map((n) => path.join(base, n));
}

function resolveTargetStorePath(explicitArg) {
  if (explicitArg) {
    const resolved = path.resolve(explicitArg);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return path.join(resolved, DB_FILENAME);
    }
    return resolved;
  }

  // Respect custom dbDir saved in settings.json if present
  const candidates = [];
  for (const dir of getDefaultBaseDirs()) {
    const settingsPath = path.join(dir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      try {
        const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        if (s?.dbDir) candidates.push(path.join(path.resolve(s.dbDir), DB_FILENAME));
      } catch {}
    }
    candidates.push(path.join(dir, DB_FILENAME));
    candidates.push(path.join(dir, LEGACY_JSON_FILENAME));
  }

  const existing = [...new Set(candidates)]
    .filter((p) => fs.existsSync(p))
    .map((p) => ({ p, mtimeMs: fs.statSync(p).mtimeMs, isDb: p.endsWith('.db') }))
    .sort((a, b) => Number(b.isDb) - Number(a.isDb) || b.mtimeMs - a.mtimeMs);

  return existing[0]?.p ?? path.join(getDefaultBaseDirs()[0], DB_FILENAME);
}

function initDbSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS work_items (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', last_moved_at TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS signals (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL DEFAULT '', relative_path TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ok', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS contracts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', direction TEXT NOT NULL DEFAULT 'receivable', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS worklogs (id TEXT PRIMARY KEY, date TEXT NOT NULL, person_id TEXT NOT NULL DEFAULT 'U-ME', project_id TEXT NOT NULL DEFAULT '', item_id TEXT NOT NULL DEFAULT '', hours REAL, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS report_snapshots (id TEXT PRIMARY KEY, period TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  `);
}

function createEmptyData() {
  return {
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
    hoursPerDay: 8,
    idSequences: {},
    theme: 'light',
    tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
    activeTabId: 'T-1',
  };
}

function loadStore(storePath, allowCreate = false) {
  if (storePath.endsWith('.json')) {
    if (!fs.existsSync(storePath)) {
      if (!allowCreate) throw new Error(`未找到数据文件: ${storePath}`);
      return { kind: 'json', storePath, data: createEmptyData(), db: null };
    }
    const data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    return { kind: 'json', storePath, data: { ...createEmptyData(), ...data }, db: null };
  }

  if (!fs.existsSync(storePath) && !allowCreate) {
    throw new Error(`未找到 SQLite 数据库: ${storePath}（请先启动 PM Book 或执行写入命令初始化）`);
  }
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const db = new DatabaseSync(storePath);
  initDbSchema(db);

  const initRow = db.prepare("SELECT value FROM meta WHERE key = 'initialized'").get();
  if (initRow?.value !== '1') {
    return { kind: 'sqlite', storePath, data: createEmptyData(), db };
  }

  const readRows = (t) => db.prepare(`SELECT payload FROM ${t} ORDER BY sort_order ASC`).all().map((r) => JSON.parse(r.payload));
  let ui = {};
  try {
    const uiRow = db.prepare("SELECT value FROM meta WHERE key = 'ui_state'").get();
    if (uiRow?.value) ui = JSON.parse(uiRow.value);
  } catch {}
  const idSequences = {};
  for (const row of db.prepare("SELECT key, value FROM meta WHERE key LIKE 'seq:%'").all()) {
    idSequences[row.key.slice(4)] = Number(row.value) || 0;
  }

  return {
    kind: 'sqlite',
    storePath,
    db,
    data: {
      projects: readRows('projects'),
      people: readRows('people'),
      workItems: readRows('work_items'),
      signals: readRows('signals'),
      meetings: readRows('meetings'),
      files: readRows('files'),
      contracts: readRows('contracts'),
      worklogs: readRows('worklogs'),
      reportSnapshots: readRows('report_snapshots'),
      notifications: readRows('notifications'),
      theme: ui.theme === 'dark' ? 'dark' : 'light',
      tabs: Array.isArray(ui.tabs) && ui.tabs.length ? ui.tabs : createEmptyData().tabs,
      activeTabId: ui.activeTabId || 'T-1',
      hoursPerDay: typeof ui.hoursPerDay === 'number' && ui.hoursPerDay > 0 ? ui.hoursPerDay : 8,
      idSequences,
    },
  };
}

function saveStore(ctx) {
  const { kind, storePath, data, db } = ctx;
  if (kind === 'json') {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const tmp = `${storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, storePath);
    return;
  }

  const setMeta = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of ['projects', 'people', 'work_items', 'signals', 'meetings', 'files', 'contracts', 'worklogs', 'report_snapshots', 'notifications']) {
      db.exec(`DELETE FROM ${t}`);
    }
    const insProj = db.prepare('INSERT INTO projects(id, code, name, archived, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?)');
    data.projects.forEach((p, i) => insProj.run(p.id, p.code || '', p.name || '', p.archived ? 1 : 0, i, JSON.stringify(p)));

    const insPeo = db.prepare('INSERT INTO people(id, name, sort_order, payload) VALUES(?, ?, ?, ?)');
    data.people.forEach((p, i) => insPeo.run(p.id, p.name || '', i, JSON.stringify(p)));

    const insWi = db.prepare('INSERT INTO work_items(id, project_id, status, owner_id, last_moved_at, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?)');
    data.workItems.forEach((w, i) => insWi.run(w.id, w.projectId || '', w.status || '未开始', w.ownerId || '', w.lastMovedAt || '', i, JSON.stringify(w)));

    const insSig = db.prepare('INSERT INTO signals(id, project_id, sort_order, payload) VALUES(?, ?, ?, ?)');
    data.signals.forEach((s, i) => insSig.run(s.id, s.projectId || '', i, JSON.stringify(s)));

    const insMtg = db.prepare('INSERT INTO meetings(id, project_id, sort_order, payload) VALUES(?, ?, ?, ?)');
    data.meetings.forEach((m, i) => insMtg.run(m.id, m.projectId || '', i, JSON.stringify(m)));

    const insFile = db.prepare('INSERT INTO files(id, project_id, folder, relative_path, status, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?)');
    data.files.forEach((f, i) => insFile.run(f.id, f.projectId || '', f.folder || '', f.relativePath || '', f.status || 'ok', i, JSON.stringify(f)));

    const insCt = db.prepare('INSERT INTO contracts(id, project_id, direction, sort_order, payload) VALUES(?, ?, ?, ?, ?)');
    data.contracts.forEach((c, i) => insCt.run(c.id, c.projectId || '', c.direction || 'receivable', i, JSON.stringify(c)));

    const insWl = db.prepare('INSERT INTO worklogs(id, date, person_id, project_id, item_id, hours, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?, ?)');
    data.worklogs.forEach((wl, i) => {
      const h = wl.hours === null || wl.hours === undefined || wl.hours === '' ? null : Number(wl.hours);
      insWl.run(wl.id, wl.date || '', wl.personId || 'U-ME', wl.projectId || '', wl.itemId || '', Number.isFinite(h) ? h : null, i, JSON.stringify(wl));
    });

    const insSnap = db.prepare('INSERT INTO report_snapshots(id, period, sort_order, payload) VALUES(?, ?, ?, ?)');
    data.reportSnapshots.forEach((s, i) => insSnap.run(s.id, s.period || '', i, JSON.stringify(s)));

    const insNotif = db.prepare('INSERT INTO notifications(id, timestamp, read, sort_order, payload) VALUES(?, ?, ?, ?, ?)');
    (data.notifications || []).forEach((n, i) => insNotif.run(n.id, n.timestamp || '', n.read ? 1 : 0, i, JSON.stringify(n)));

    setMeta.run('ui_state', JSON.stringify({ theme: data.theme, tabs: data.tabs, activeTabId: data.activeTabId, hoursPerDay: data.hoursPerDay || 8 }));
    setMeta.run('initialized', '1');
    setMeta.run('updated_at', new Date().toISOString());
    for (const [k, v] of Object.entries(data.idSequences || {})) {
      setMeta.run(`seq:${k}`, String(v));
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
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
    status: null,
    owner: 'U-ME',
    person: 'U-ME',
    date: todayLocalStr(),
    hours: null,
    note: null,
    text: null,
    from: null,
    to: null,
    item: '',
    reason: '',
    dept: '项目组',
    role: '项目经理',
  };

  const valueFlags = new Set(['--days', '--data', '--project', '--id', '--title', '--name', '--client', '--root', '--type', '--status', '--owner', '--person', '--date', '--hours', '--note', '--text', '--from', '--to', '--item', '--reason', '--dept', '--role']);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--json') flags.json = true;
    else if (arg === '--all') flags.all = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq >= 0 ? arg.slice(0, eq) : arg;
      if (!valueFlags.has(key)) throw new Error(`未知参数: ${key}`);
      const val = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (val === undefined) throw new Error(`参数 ${key} 缺少值`);
      const prop = key.slice(2);
      if (prop === 'days') flags.days = Number(val);
      else if (prop === 'hours') flags.hours = val === '' || val === 'null' ? null : Number(val);
      else flags[prop] = val;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`PM Book Local Core CLI (SQLite 同源业务核心)

用法:
  pmbook <domain> <action> [options]

查询命令:
  projects list [--all] [--json]               列出活跃(或含已归档)项目
  people list [--json]                         列出共享人员池
  people load [--all] [--json]                 汇总本周(或全部)已登记工时负荷
  items list [--project P-001] [--json]        查询事项台账
  items stale [--days 14] [--json]             查询长期未推进活跃事项
  meetings list [--project P-001] [--json]     查询会议及未关闭遗留数
  worklogs list [--from DATE] [--to DATE] [--json] 查询工作记录
  resources inventory [--project P-001] [--json]   盘点本地资料与失联引用
  reports preview [--json]                     生成本周带来源引用的周报草稿

写入命令 (桌面端关闭或打开时均可直接写入同一 SQLite 数据库):
  projects create --name <名称> [--client <甲方>] [--root <本地目录>] [--json]
  people create --name <姓名> [--dept <部门>] [--json]
  items create --title <标题> [--project P-001] [--type 专项] [--owner U-ME] [--json]
  items progress --id <WI-001> --text <进展说明> [--json]
  items status --id <WI-001> --status <状态> [--reason <终止原因>] [--json]
  worklogs add --note <内容> [--project P-001] [--item WI-001] [--date YYYY-MM-DD] [--hours 2] [--person U-ME] [--json]
  worklogs update --id <WL-001> [--hours 3] [--date YYYY-MM-DD] [--note <内容>] [--json]
  meetings create --title <标题> [--project P-001] [--note <纪要>] [--json]

全局选项:
  --data <path>                                指定 pmbook.db 或 JSON 文件路径
  --json                                       以结构化 JSON 输出`);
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
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional.join(' ').trim();
  if (flags.help || !cmd || cmd === 'help') {
    printHelp();
    return;
  }

  const isWriteCmd = ['projects create', 'people create', 'items create', 'items progress', 'items status', 'worklogs add', 'worklogs update', 'meetings create'].includes(cmd);
  const storePath = resolveTargetStorePath(flags.data);
  const ctx = loadStore(storePath, isWriteCmd);
  const { data } = ctx;
  const today = todayLocalStr();
  const week = getWeekRange(today);
  const hpd = Number(data.hoursPerDay) > 0 ? Number(data.hoursPerDay) : 8;

  try {
    if (cmd === 'projects list') {
      const list = flags.all ? data.projects : data.projects.filter((p) => !p.archived);
      output(list, flags, (rows) => {
        console.log(`项目列表（共 ${rows.length} 个）`);
        rows.forEach((p) => console.log(`- ${p.id} [${p.archived ? '已归档' : p.health}] ${p.name} (${p.myRole}) ${p.rootPath || ''}`));
      });
    } else if (cmd === 'projects create') {
      if (!flags.name) throw new Error('请提供 --name <项目名称>');
      const id = allocateId(data, 'P', data.projects);
      const proj = {
        id,
        code: `PRJ-${id.slice(2)}`,
        name: flags.name,
        client: flags.client || '内部项目',
        myRole: flags.role || '项目经理',
        phase: '启动筹备',
        progress: 0,
        health: '正常',
        pinned: false,
        color: '#3B5BDB',
        rootPath: flags.root || '',
        budgetDays: 100,
        usedDays: 0,
        nextMilestone: '待设定阶段里程碑',
        members: [{ personId: 'U-ME', role: flags.role || '项目经理', since: today }],
        archived: false,
      };
      data.projects.unshift(proj);
      saveStore(ctx);
      output({ ok: true, project: proj }, flags, () => console.log(`已创建项目 ${proj.id} · ${proj.name}`));
    } else if (cmd === 'people list') {
      output(data.people, flags, (rows) => {
        console.log(`共享人员池（共 ${rows.length} 人）`);
        rows.forEach((p) => console.log(`- ${p.id} ${p.name} (${p.dept || '未分组'} · ${p.title || ''})`));
      });
    } else if (cmd === 'people create') {
      if (!flags.name) throw new Error('请提供 --name <成员姓名>');
      const id = allocateId(data, 'U', data.people, 2);
      const person = { id, name: flags.name, short: flags.name.slice(0, 1), title: '项目成员', dept: flags.dept || '项目组', capacityHours: 40, tags: ['协作成员'] };
      data.people.push(person);
      saveStore(ctx);
      output({ ok: true, person }, flags, () => console.log(`已添加成员 ${person.id} · ${person.name}`));
    } else if (cmd === 'people load') {
      const targetLogs = flags.all ? data.worklogs : data.worklogs.filter((l) => isDateInWeek(l.date, today));
      const map = new Map();
      for (const p of data.people) {
        map.set(p.id, { id: p.id, name: p.name, dept: p.dept || '', external: Boolean(p.external), capacityHours: Number(p.capacityHours || 0), loggedHours: 0, loggedDays: 0 });
      }
      for (const l of targetLogs) {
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
    } else if (cmd === 'items list') {
      const rows = flags.project
        ? data.workItems.filter((w) => w.projectId === flags.project || (w.relatedProjectIds || []).includes(flags.project))
        : data.workItems;
      output(rows, flags, (list) => {
        console.log(`事项台账（共 ${list.length} 项）`);
        list.forEach((w) => console.log(`- ${w.id} [${w.status}] ${w.title} (主责: ${w.ownerId})`));
      });
    } else if (cmd === 'items stale') {
      const list = data.workItems
        .filter((w) => w.status !== '已完成' && w.status !== '已终止')
        .map((w) => ({ id: w.id, projectId: w.projectId, status: w.status, ownerId: w.ownerId, staleDays: daysBetween(w.lastMovedAt || w.raisedAt, today) ?? 0, title: w.title }))
        .filter((w) => w.staleDays >= flags.days)
        .sort((a, b) => b.staleDays - a.staleDays);
      output(list, flags, (rows) => {
        console.log(`停滞超过 ${flags.days} 天的活跃事项（共 ${rows.length} 项）`);
        rows.forEach((w) => console.log(`- ${w.id} [${w.status}] ${w.staleDays}天未动 · ${w.title}`));
      });
    } else if (cmd === 'items create') {
      if (!flags.title) throw new Error('请提供 --title <事项标题>');
      const id = allocateId(data, 'WI', data.workItems);
      const item = {
        id,
        projectId: flags.project || data.projects[0]?.id || '',
        relatedProjectIds: [],
        type: flags.type || '任务',
        title: flags.title,
        status: '未开始',
        priority: '中',
        ownerId: flags.owner || 'U-ME',
        participantIds: [],
        assignments: [],
        raisedAt: today,
        raisedPrecision: 'day',
        plannedAt: '',
        lastMovedAt: today,
        nextFollowUpAt: '',
        contractRef: null,
        summary: '通过本地 CLI 创建。',
        sources: [{ type: '手工记录', refId: 'CLI', label: `CLI 创建 · ${today}`, quote: flags.title }],
        actions: [],
        activities: [{ date: today, actor: 'CLI', kind: 'created', text: '通过 pmbook CLI 创建事项。' }],
        fileIds: [],
      };
      data.workItems.unshift(item);
      saveStore(ctx);
      output({ ok: true, item }, flags, () => console.log(`已创建事项 ${item.id} · ${item.title}`));
    } else if (cmd === 'items progress') {
      if (!flags.id || !flags.text) throw new Error('请提供 --id <WI-xxx> --text <进展内容>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      item.activities.unshift({ date: today, actor: 'CLI', kind: 'progress', text: flags.text });
      item.lastMovedAt = today;
      saveStore(ctx);
      output({ ok: true, id: item.id, lastMovedAt: today }, flags, () => console.log(`已向 ${item.id} 追加推进记录`));
    } else if (cmd === 'items status') {
      if (!flags.id || !flags.status) throw new Error('请提供 --id <WI-xxx> --status <目标状态>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      if (flags.status === '已终止' && !flags.reason) throw new Error('终止事项必须提供 --reason <终止原因>');
      const prev = item.status;
      item.status = flags.status;
      item.lastMovedAt = today;
      if (flags.status === '已终止') {
        item.terminationReason = flags.reason;
        item.nextFollowUpAt = '';
      }
      item.activities.unshift({
        date: today,
        actor: 'CLI',
        kind: flags.status === '已终止' ? 'terminated' : 'status',
        text: flags.status === '已终止' ? `标记「已终止」：${flags.reason}` : `状态由「${prev}」变更为「${flags.status}」。`,
      });
      saveStore(ctx);
      output({ ok: true, id: item.id, status: item.status }, flags, () => console.log(`${item.id} 状态已更新为「${item.status}」`));
    } else if (cmd === 'meetings list') {
      const list = flags.project ? data.meetings.filter((m) => m.projectId === flags.project) : data.meetings;
      const summary = list.map((m) => {
        const unresolved = (m.candidates || []).filter((c) => {
          if (!c.confirmed) return true;
          const wi = data.workItems.find((w) => w.id === c.targetItemId);
          return wi ? wi.status !== '已完成' && wi.status !== '已终止' : false;
        }).length;
        return { id: m.id, projectId: m.projectId, date: m.date, title: m.title, unresolvedCount: unresolved };
      });
      output(summary, flags, (rows) => {
        console.log(`会议记录（共 ${rows.length} 场）`);
        rows.forEach((m) => console.log(`- ${m.id} [${m.date}] ${m.title} · 未关闭遗留 ${m.unresolvedCount} 项`));
      });
    } else if (cmd === 'meetings create') {
      if (!flags.title) throw new Error('请提供 --title <会议主题>');
      const id = allocateId(data, 'MTG', data.meetings);
      const mtg = {
        id,
        projectId: flags.project || data.projects[0]?.id || '',
        relatedProjectIds: [],
        title: flags.title,
        date: `${today} ${new Date().toTimeString().slice(0, 5)}`,
        location: 'CLI 导入',
        attendees: ['U-ME'],
        audioFile: '',
        transcriptSnippet: '',
        notesHtml: flags.note ? flags.note.split('\n').filter(Boolean) : ['待补充会议要点'],
        candidates: [],
      };
      data.meetings.unshift(mtg);
      saveStore(ctx);
      output({ ok: true, meeting: mtg }, flags, () => console.log(`已创建会议 ${mtg.id} · ${mtg.title}`));
    } else if (cmd === 'worklogs list') {
      let rows = data.worklogs;
      if (flags.project) rows = rows.filter((l) => l.projectId === flags.project);
      if (flags.from) rows = rows.filter((l) => l.date >= flags.from);
      if (flags.to) rows = rows.filter((l) => l.date <= flags.to);
      output(rows, flags, (list) => {
        const sumH = list.reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0);
        console.log(`工作记录（${list.length} 条 · 已登记 ${sumH.toFixed(1)}h / ${(sumH / hpd).toFixed(2)} 人天）`);
        list.forEach((l) => console.log(`- ${l.id} [${l.date}] ${l.personId} ${l.hours === null ? '待补工时' : `${l.hours}h`} · ${l.note}`));
      });
    } else if (cmd === 'worklogs add') {
      if (!flags.note) throw new Error('请提供 --note <工作内容>');
      const id = allocateId(data, 'WL', data.worklogs);
      const wl = {
        id,
        date: parseLocalDate(flags.date) ? flags.date : today,
        personId: flags.person || 'U-ME',
        recorderId: 'U-ME',
        projectId: flags.project || '',
        itemId: flags.item || '',
        hours: flags.hours !== null && Number.isFinite(flags.hours) && flags.hours > 0 ? flags.hours : null,
        note: flags.note,
      };
      data.worklogs.unshift(wl);
      if (wl.projectId) {
        const proj = data.projects.find((p) => p.id === wl.projectId);
        if (proj) {
          const sumH = data.worklogs.filter((x) => x.projectId === wl.projectId && typeof x.hours === 'number').reduce((s, x) => s + x.hours, 0);
          proj.usedDays = Number((sumH / hpd).toFixed(2));
        }
      }
      saveStore(ctx);
      output({ ok: true, worklog: wl }, flags, () => console.log(`已记录工时 ${wl.id} [${wl.date}] ${wl.hours ?? '待补'}h`));
    } else if (cmd === 'worklogs update') {
      if (!flags.id) throw new Error('请提供 --id <WL-xxx>');
      const wl = data.worklogs.find((x) => x.id === flags.id);
      if (!wl) throw new Error(`未找到工作记录: ${flags.id}`);
      if (flags.date && parseLocalDate(flags.date)) wl.date = flags.date;
      if (flags.note) wl.note = flags.note;
      if (flags.hours !== null) wl.hours = Number.isFinite(flags.hours) && flags.hours > 0 ? flags.hours : null;
      saveStore(ctx);
      output({ ok: true, worklog: wl }, flags, () => console.log(`已更新工作记录 ${wl.id}`));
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
      const weekLogs = data.worklogs.filter((l) => isDateInWeek(l.date, today));
      const totalHours = Number(weekLogs.reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0).toFixed(1));
      const payload = {
        period: week.label,
        weekStart: week.start,
        weekEnd: week.end,
        hoursPerDay: hpd,
        totalLogs: weekLogs.length,
        historicalLogsExcluded: data.worklogs.length - weekLogs.length,
        totalHours,
        totalDays: Number((totalHours / hpd).toFixed(2)),
        projectCount: data.projects.filter((p) => !p.archived).length,
      };
      output(payload, flags, (p) => {
        console.log(`# PM Book 本周报草稿 (${p.period})`);
        console.log(`- 统计周期：${p.weekStart} ~ ${p.weekEnd}（已排除 ${p.historicalLogsExcluded} 条历史记录）`);
        console.log(`- 已登记工时：${p.totalHours.toFixed(1)}h（${p.totalDays.toFixed(2)} 人天，按 ${p.hoursPerDay}h/天）`);
      });
    } else {
      throw new Error(`未知命令: ${cmd}（运行 pmbook help 查看可用命令）`);
    }
  } finally {
    if (ctx.db) ctx.db.close();
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
