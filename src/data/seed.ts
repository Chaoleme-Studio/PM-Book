import type {
  AcceptanceTemplateItem,
  Contract,
  FreeNote,
  HolidayRule,
  LocalFileRef,
  Meeting,
  MentionTodo,
  Milestone,
  Person,
  PersistedWorkspaceData,
  Project,
  ProjectHealth,
  ProjectRole,
  ReportSnapshot,
  RiskItem,
  SignalCapture,
  StatusMeta,
  WorkItem,
  Worklog,
  WorkspaceConfig,
} from '@/types/pmbook';
import { computeExpectedWorkItemRelativeDir } from '@/utils/hierarchyRollup';
import { formatLocalDate, getWeekRange, todayLocalStr } from '@/utils/week';

export const PM_TODAY = todayLocalStr();

function shiftLocalYmd(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return formatLocalDate(dt);
}

export const DEFAULT_PROJECT_ROLES: string[] = [
  '项目经理',
  '项目负责人',
  '主管',
  '项目参与者',
  '技术顾问',
  '架构师',
  '产品经理',
  '交付经理',
  '测试负责人',
  '运维负责人',
  '业务对接人',
];

export const DEFAULT_WORK_CATEGORIES: string[] = [
  '需求沟通',
  '方案设计',
  '开发实现',
  '测试验收',
  '会议协调',
  '项目管理',
  '运维支持',
];

export const DEFAULT_HOLIDAYS_2026: Record<string, HolidayRule> = {
  // 2025 法定节假日与补班参考
  '2025-01-01': { type: 'holiday', label: '元旦' },
  '2025-01-26': { type: 'workday', label: '春节补班' },
  '2025-01-28': { type: 'holiday', label: '春节' },
  '2025-01-29': { type: 'holiday', label: '春节' },
  '2025-01-30': { type: 'holiday', label: '春节' },
  '2025-01-31': { type: 'holiday', label: '春节' },
  '2025-02-01': { type: 'holiday', label: '春节' },
  '2025-02-02': { type: 'holiday', label: '春节' },
  '2025-02-03': { type: 'holiday', label: '春节' },
  '2025-02-04': { type: 'holiday', label: '春节' },
  '2025-02-08': { type: 'workday', label: '春节补班' },
  '2025-04-04': { type: 'holiday', label: '清明节' },
  '2025-04-05': { type: 'holiday', label: '清明节' },
  '2025-04-06': { type: 'holiday', label: '清明节' },
  '2025-04-27': { type: 'workday', label: '劳动节补班' },
  '2025-05-01': { type: 'holiday', label: '劳动节' },
  '2025-05-02': { type: 'holiday', label: '劳动节' },
  '2025-05-03': { type: 'holiday', label: '劳动节' },
  '2025-05-04': { type: 'holiday', label: '劳动节' },
  '2025-05-05': { type: 'holiday', label: '劳动节' },
  '2025-05-31': { type: 'holiday', label: '端午节' },
  '2025-06-01': { type: 'holiday', label: '端午节' },
  '2025-06-02': { type: 'holiday', label: '端午节' },
  '2025-09-28': { type: 'workday', label: '国庆节补班' },
  '2025-10-01': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-02': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-03': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-04': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-05': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-06': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-07': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-08': { type: 'holiday', label: '国庆中秋假期' },
  '2025-10-11': { type: 'workday', label: '国庆节补班' },
  // 2026 法定节假日与补班参考
  '2026-01-01': { type: 'holiday', label: '元旦' },
  '2026-01-02': { type: 'holiday', label: '元旦' },
  '2026-01-03': { type: 'holiday', label: '元旦' },
  '2026-01-04': { type: 'workday', label: '元旦补班' },
  '2026-02-14': { type: 'workday', label: '春节补班' },
  '2026-02-15': { type: 'holiday', label: '春节' },
  '2026-02-16': { type: 'holiday', label: '春节' },
  '2026-02-17': { type: 'holiday', label: '春节' },
  '2026-02-18': { type: 'holiday', label: '春节' },
  '2026-02-19': { type: 'holiday', label: '春节' },
  '2026-02-20': { type: 'holiday', label: '春节' },
  '2026-02-21': { type: 'holiday', label: '春节' },
  '2026-02-22': { type: 'holiday', label: '春节' },
  '2026-02-23': { type: 'holiday', label: '春节' },
  '2026-02-28': { type: 'workday', label: '春节补班' },
  '2026-04-04': { type: 'holiday', label: '清明节' },
  '2026-04-05': { type: 'holiday', label: '清明节' },
  '2026-04-06': { type: 'holiday', label: '清明节' },
  '2026-05-01': { type: 'holiday', label: '劳动节' },
  '2026-05-02': { type: 'holiday', label: '劳动节' },
  '2026-05-03': { type: 'holiday', label: '劳动节' },
  '2026-05-04': { type: 'holiday', label: '劳动节' },
  '2026-05-05': { type: 'holiday', label: '劳动节' },
  '2026-05-09': { type: 'workday', label: '劳动节补班' },
  '2026-06-19': { type: 'holiday', label: '端午节' },
  '2026-06-20': { type: 'holiday', label: '端午节' },
  '2026-06-21': { type: 'holiday', label: '端午节' },
  '2026-09-20': { type: 'workday', label: '国庆节补班' },
  '2026-09-25': { type: 'holiday', label: '中秋节假期' },
  '2026-09-26': { type: 'holiday', label: '中秋节假期' },
  '2026-09-27': { type: 'holiday', label: '中秋节假期' },
  '2026-10-01': { type: 'holiday', label: '国庆节假期' },
  '2026-10-02': { type: 'holiday', label: '国庆节假期' },
  '2026-10-03': { type: 'holiday', label: '国庆节假期' },
  '2026-10-04': { type: 'holiday', label: '国庆节假期' },
  '2026-10-05': { type: 'holiday', label: '国庆节假期' },
  '2026-10-06': { type: 'holiday', label: '国庆节假期' },
  '2026-10-07': { type: 'holiday', label: '国庆节假期' },
  '2026-10-10': { type: 'workday', label: '国庆节补班' },
  // 2027 法定节假日与调休安排（依据国务院办公厅 国办发明电〔2026〕10号）
  '2027-01-01': { type: 'holiday', label: '元旦' },
  '2027-01-02': { type: 'holiday', label: '元旦' },
  '2027-01-03': { type: 'holiday', label: '元旦' },
  '2027-01-31': { type: 'workday', label: '春节补班' },
  '2027-02-05': { type: 'holiday', label: '春节' },
  '2027-02-06': { type: 'holiday', label: '春节' },
  '2027-02-07': { type: 'holiday', label: '春节' },
  '2027-02-08': { type: 'holiday', label: '春节' },
  '2027-02-09': { type: 'holiday', label: '春节' },
  '2027-02-10': { type: 'holiday', label: '春节' },
  '2027-02-11': { type: 'holiday', label: '春节' },
  '2027-02-12': { type: 'holiday', label: '春节' },
  '2027-02-13': { type: 'holiday', label: '春节' },
  '2027-02-14': { type: 'workday', label: '春节补班' },
  '2027-04-03': { type: 'holiday', label: '清明节' },
  '2027-04-04': { type: 'holiday', label: '清明节' },
  '2027-04-05': { type: 'holiday', label: '清明节' },
  '2027-05-01': { type: 'holiday', label: '劳动节' },
  '2027-05-02': { type: 'holiday', label: '劳动节' },
  '2027-05-03': { type: 'holiday', label: '劳动节' },
  '2027-05-04': { type: 'holiday', label: '劳动节' },
  '2027-05-05': { type: 'holiday', label: '劳动节' },
  '2027-05-08': { type: 'workday', label: '劳动节补班' },
  '2027-06-09': { type: 'holiday', label: '端午节' },
  '2027-09-15': { type: 'holiday', label: '中秋节' },
  '2027-09-26': { type: 'workday', label: '国庆节补班' },
  '2027-10-01': { type: 'holiday', label: '国庆节假期' },
  '2027-10-02': { type: 'holiday', label: '国庆节假期' },
  '2027-10-03': { type: 'holiday', label: '国庆节假期' },
  '2027-10-04': { type: 'holiday', label: '国庆节假期' },
  '2027-10-05': { type: 'holiday', label: '国庆节假期' },
  '2027-10-06': { type: 'holiday', label: '国庆节假期' },
  '2027-10-07': { type: 'holiday', label: '国庆节假期' },
  '2027-10-09': { type: 'workday', label: '国庆节补班' },
};

export function createDefaultWorkspaceConfig(): WorkspaceConfig {
  return {
    folderTemplates: [...PM_LIFECYCLE_FOLDERS],
    rolePresets: [...DEFAULT_PROJECT_ROLES],
    workCategories: [...DEFAULT_WORK_CATEGORIES],
    savedItemViews: [],
    weeklyTargetHours: 40,
    defaultAutoInitFolders: true,
    holidays: { ...DEFAULT_HOLIDAYS_2026 },
  };
}

export function createEmptyWorkspace(): PersistedWorkspaceData {
  return {
    projects: [],
    people: [
      {
        id: 'U-ME',
        name: '我自己',
        short: '我',
        title: '项目经理',
        dept: '项目管理',
        capacityHours: 40,
        tags: ['负责人'],
      },
    ],
    workItems: [],
    signals: [],
    meetings: [],
    files: [],
    contracts: [],
    worklogs: [],
    reportSnapshots: [],
    notes: [],
    milestones: [],
    risks: [],
    mentionTodos: [],
    workspaceConfig: createDefaultWorkspaceConfig(),
    theme: 'light',
    tabs: [
      { id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' },
    ],
    activeTabId: 'T-1',
  };
}

export const PM_STATUSES: StatusMeta[] = [
  { key: '待梳理', tone: 'slate', desc: '随手记录，待归类与确认上下文' },
  { key: '待确认', tone: 'indigo', desc: '领导或客户提出想法，待确认是否开展' },
  { key: '未开始', tone: 'slate', desc: '已明确要执行，尚未启动' },
  { key: '进行中', tone: 'accent', desc: '当前持续推进中' },
  { key: '待反馈', tone: 'warn', desc: '等待甲方、领导、供应商或组员回复' },
  { key: '已阻塞', tone: 'danger', desc: '存在明确卡点，需协调介入' },
  { key: '已搁置', tone: 'warn', desc: '阶段性暂停，后续按周期回顾' },
  { key: '已完成', tone: 'ok', desc: '已达成交付或收口条件' },
  { key: '已终止', tone: 'danger', desc: '明确决策不再实施，永久保留历史与原因' },
];

export const PM_LIFECYCLE_FOLDERS: string[] = [
  '00 需求对接',
  '01 采购流程及文件',
  '02 合同材料',
  '03 人员管理',
  '04 工作记录',
  '05 会议纪要',
];

export const PM_ACCEPTANCE_CHECKLIST: AcceptanceTemplateItem[] = [
  { code: '01', name: '项目章程', folder: '04 工作记录', required: true },
  { code: '02', name: '工作说明书 (SOW)', folder: '04 工作记录', required: true },
  { code: '03', name: '需求规格说明书', folder: '04 工作记录', required: true },
  { code: '04', name: '概要设计说明书', folder: '04 工作记录', required: true },
  { code: '05', name: '详细设计说明书', folder: '04 工作记录', required: false },
  { code: '06', name: '源代码清单', folder: '04 工作记录', required: true },
  { code: '07', name: '测试计划', folder: '04 工作记录', required: true },
  { code: '08', name: '测试用例集', folder: '04 工作记录', required: true },
  { code: '09', name: '软件测试报告', folder: '04 工作记录', required: true },
  { code: '10', name: '安装部署手册', folder: '04 工作记录', required: true },
  { code: '11', name: '系统运维手册', folder: '04 工作记录', required: true },
  { code: '12', name: '用户使用手册', folder: '04 工作记录', required: true },
  { code: '13', name: '试运行计划', folder: '04 工作记录', required: true },
  { code: '14', name: '试运行方案', folder: '04 工作记录', required: false },
  { code: '15', name: '试运行问题汇总', folder: '04 工作记录', required: true },
  { code: '16', name: '试运行总结报告', folder: '04 工作记录', required: true },
  { code: '17', name: '项目终验报告', folder: '04 工作记录', required: true },
];

export function createSeedWorkspace(): PersistedWorkspaceData {
  const today = todayLocalStr();
  const weekRange = getWeekRange(today);
  const lastWeekRange = getWeekRange(shiftLocalYmd(today, -7));
  const yesterday = shiftLocalYmd(today, -1);
  const twoDaysAgo = shiftLocalYmd(today, -2);
  const overdueDate = shiftLocalYmd(today, -3);
  const fourDaysAgo = shiftLocalYmd(today, -4);
  const fiveDaysAgo = shiftLocalYmd(today, -5);
  const sixDaysAgo = shiftLocalYmd(today, -6);
  const sevenDaysAgo = shiftLocalYmd(today, -7);
  const tenDaysAgo = shiftLocalYmd(today, -10);
  const fourteenDaysAgo = shiftLocalYmd(today, -14);
  const eighteenDaysAgo = shiftLocalYmd(today, -18);
  const staleDay35 = shiftLocalYmd(today, -35);
  const staleDay45 = shiftLocalYmd(today, -45);
  const raisedQuarterAgo = shiftLocalYmd(today, -95);
  const raisedHalfYearAgo = shiftLocalYmd(today, -140);
  const raisedMonth = raisedHalfYearAgo.slice(0, 7);
  const tomorrow = shiftLocalYmd(today, 1);
  const thisWeekDate = weekRange.end > today ? weekRange.end : shiftLocalYmd(today, 2);
  const nextWeekDay = shiftLocalYmd(today, 6);
  const plusNineDays = shiftLocalYmd(today, 9);
  const plusTwelveDays = shiftLocalYmd(today, 12);
  const plusSixteenDays = shiftLocalYmd(today, 16);
  const plusTwentyOneDays = shiftLocalYmd(today, 21);
  // Keep one explicitly scheduled example visible when a new sample workspace
  // is created, including at month and year boundaries.
  const sampleScheduleStart = shiftLocalYmd(today, -2);
  const sampleScheduleEnd = shiftLocalYmd(today, 4);
  // Use the current local week so the sample always shows several fixed
  // tasks in the calendar, including around month and year boundaries.
  const sampleThursday = shiftLocalYmd(weekRange.start, 3);
  const previousThursday = shiftLocalYmd(sampleThursday, -7);
  const sampleFriday = shiftLocalYmd(weekRange.start, 4);
  const previousFriday = shiftLocalYmd(sampleFriday, -7);
  const sampleRecurringEnd = shiftLocalYmd(weekRange.start, 70);
  const md = (ymd: string): string => ymd.slice(5);

  const people: Person[] = [
    { id: 'U-ME', name: '我自己 (秦经理)', short: '秦', title: '项目经理 / 主管', dept: '项目管理部', capacityHours: 40, tags: ['多项目统筹', '商务协调'] },
    { id: 'U-01', name: '李薇', short: '李', title: '高级业务分析师', dept: '电商业务组', capacityHours: 40, tags: ['采购调研', '需求分析'] },
    { id: 'U-02', name: '陈志远', short: '陈', title: '后端架构师', dept: '平台研发部', capacityHours: 40, tags: ['Java', 'SSO', '信创适配'] },
    { id: 'U-03', name: '周晓敏', short: '周', title: '数据分析师', dept: '数据智能部', capacityHours: 40, tags: ['SKU分析', '消费帮扶', '风控指标'] },
    { id: 'U-04', name: '王昊', short: '王', title: '前端工程负责人', dept: '电商研发组', capacityHours: 40, tags: ['Vue3', '商城改版'] },
    { id: 'U-05', name: '赵静', short: '赵', title: '测试经理', dept: '质量保障部', capacityHours: 40, tags: ['验收测试', '压测'] },
    { id: 'U-06', name: '孙鹏', short: '孙', title: '实施运维工程师', dept: '交付运维部', capacityHours: 40, tags: ['部署手册', '发版'] },
    { id: 'U-07', name: '林嘉', short: '林', title: '产品经理', dept: '产品设计部', capacityHours: 40, tags: ['原型设计', '客户对接'] },
    { id: 'U-08', name: '张总 (分管领导)', short: '张', title: '分管领导', dept: '集团甲方', capacityHours: 0, external: true, tags: ['决策审批'] },
    { id: 'U-09', name: '刘处长 (甲方)', short: '刘', title: '采购运营处负责人', dept: '人保电商甲方', capacityHours: 0, external: true, tags: ['需求提出方', '验收签字'] },
    { id: 'U-10', name: '郭明', short: '郭', title: '数据治理工程师', dept: '数据智能部', capacityHours: 40, tags: ['ETL', '主数据'] },
    { id: 'U-11', name: '徐菲', short: '徐', title: '商务与合同专员', dept: '综合商务部', capacityHours: 32, tags: ['合同条款', '开票回款'] },
    { id: 'U-12', name: '黄涛', short: '黄', title: '安全合规顾问', dept: '信息安全部', capacityHours: 36, tags: ['等保', '风控'] },
    { id: 'U-13', name: '吴磊', short: '吴', title: '信创数据库DBA', dept: '基础设施部', capacityHours: 40, tags: ['达梦', '人大金仓'] },
  ];

  // Only keep 1 project pinned by default so the 5-slot sidebar visibly demonstrates
  // both manual pinning and automatic recent/frequency-based recommendations.
  const coreProjects: Project[] = [
    {
      id: 'P-001', code: 'PICC-ECAI-2', name: '人保 e采商城二期', client: '人保电商公司',
      myRole: '项目经理', phase: '研发与试运行', progress: 78, health: '关注', pinned: true,
      color: '#0F766E', rootPath: '', budgetDays: 420, usedDays: 322,
      nextMilestone: `${md(plusNineDays)} 外部采购立项 & 初验材料补齐`,
      members: [
        { personId: 'U-ME', role: '项目经理', since: shiftLocalYmd(today, -180) },
        { personId: 'U-01', role: '需求/专项分析', since: shiftLocalYmd(today, -175) },
        { personId: 'U-03', role: '数据分析', since: shiftLocalYmd(today, -160) },
        { personId: 'U-04', role: '前端主程', since: shiftLocalYmd(today, -175) },
        { personId: 'U-05', role: '测试验收', since: shiftLocalYmd(today, -140) },
        { personId: 'U-06', role: '现场运维', since: shiftLocalYmd(today, -150) },
        { personId: 'U-09', role: '甲方业务负责人', since: shiftLocalYmd(today, -180) },
        { personId: 'U-11', role: '商务回款对接', since: shiftLocalYmd(today, -180) },
      ],
    },
    {
      id: 'P-002', code: 'UUC-2026', name: '统一用户中心改造', client: '集团科技部',
      myRole: '主管', phase: '架构联调', progress: 64, health: '风险', pinned: false,
      color: '#4338CA', rootPath: '', budgetDays: 260, usedDays: 194,
      nextMilestone: `${md(nextWeekDay)} 跨系统 SSO 灰度切流`,
      members: [
        { personId: 'U-ME', role: '分管主管', since: shiftLocalYmd(today, -150) },
        { personId: 'U-02', role: '主架构师', since: shiftLocalYmd(today, -150) },
        { personId: 'U-04', role: '登录页联调', since: shiftLocalYmd(today, -110) },
        { personId: 'U-12', role: '安全审计', since: shiftLocalYmd(today, -130) },
        { personId: 'U-08', role: '集团决策人', since: shiftLocalYmd(today, -150) },
      ],
    },
    {
      id: 'P-003', code: 'DATA-GOV', name: '集团数据治理平台', client: '集团数据中心',
      myRole: '项目参与者', phase: '主数据建模', progress: 48, health: '关注', pinned: false,
      color: '#0369A1', rootPath: '', budgetDays: 350, usedDays: 171,
      nextMilestone: `${md(plusTwelveDays)} 物资商品标准编码落地`,
      members: [
        { personId: 'U-ME', role: '方案协调/执行', since: shiftLocalYmd(today, -120) },
        { personId: 'U-10', role: '主数据开发', since: shiftLocalYmd(today, -120) },
        { personId: 'U-01', role: '电商口径对齐', since: shiftLocalYmd(today, -95) },
        { personId: 'U-03', role: '指标校验', since: shiftLocalYmd(today, -80) },
      ],
    },
    {
      id: 'P-004', code: 'XC-DB-26', name: '信创基础平台国产替代', client: '集团基础架构',
      myRole: '项目负责人', phase: '压测验证', progress: 84, health: '正常', pinned: false,
      color: '#B45309', rootPath: '', budgetDays: 180, usedDays: 151,
      nextMilestone: `${md(plusNineDays)} 达梦集群切换演练报告`,
      members: [
        { personId: 'U-ME', role: '项目负责人', since: shiftLocalYmd(today, -165) },
        { personId: 'U-13', role: '信创DBA', since: shiftLocalYmd(today, -165) },
        { personId: 'U-02', role: '中间件改造', since: shiftLocalYmd(today, -145) },
        { personId: 'U-05', role: '兼容性测试', since: shiftLocalYmd(today, -130) },
      ],
    },
    {
      id: 'P-005', code: 'RISK-AUD', name: '智能审计与采购风控系统', client: '内审合规部',
      myRole: '技术顾问', phase: '规则评审', progress: 71, health: '正常', pinned: false,
      color: '#B91C1C', rootPath: '', budgetDays: 210, usedDays: 145,
      nextMilestone: `${md(plusTwelveDays)} 风控模型二轮评审`,
      members: [
        { personId: 'U-ME', role: '技术顾问', since: shiftLocalYmd(today, -120) },
        { personId: 'U-03', role: '风控规则分析', since: shiftLocalYmd(today, -115) },
        { personId: 'U-12', role: '合规审查', since: shiftLocalYmd(today, -100) },
      ],
    },
    {
      id: 'P-006', code: 'EZB-OPS', name: '易招标采购平台年度运维', client: '采购中心',
      myRole: '项目经理', phase: '持续运营', progress: 92, health: '正常', pinned: false,
      color: '#0D9488', rootPath: '', budgetDays: 300, usedDays: 276,
      nextMilestone: `${md(plusTwentyOneDays)} 年度运维服务终验`,
      members: [
        { personId: 'U-ME', role: '项目经理', since: shiftLocalYmd(today, -210) },
        { personId: 'U-06', role: '日常运维', since: shiftLocalYmd(today, -210) },
        { personId: 'U-11', role: '季度结算', since: shiftLocalYmd(today, -210) },
      ],
    },
    {
      id: 'P-007', code: 'SUP-EVAL', name: '供应商履约数字化考核系统', client: '采购管理部',
      myRole: '项目参与者', phase: '试运行', progress: 88, health: '正常', pinned: false,
      color: '#15803D', rootPath: '', budgetDays: 140, usedDays: 121,
      nextMilestone: `${md(plusNineDays)} 季度打分试运行`,
      members: [
        { personId: 'U-ME', role: '需求评审参与', since: shiftLocalYmd(today, -95) },
        { personId: 'U-07', role: '产品主责', since: shiftLocalYmd(today, -95) },
        { personId: 'U-01', role: '指标规则', since: shiftLocalYmd(today, -80) },
      ],
    },
    {
      id: 'P-008', code: 'HELP-BUY', name: '消费帮扶助农专区运营专项', client: '工会与电商部',
      myRole: '项目经理', phase: '复盘优化', progress: 69, health: '关注', pinned: false,
      color: '#059669', rootPath: '', budgetDays: 95, usedDays: 69,
      nextMilestone: `${md(thisWeekDate)} 提交县域助农复盘PPT`,
      members: [
        { personId: 'U-ME', role: '项目经理', since: shiftLocalYmd(today, -75) },
        { personId: 'U-03', role: '销量统计复盘', since: shiftLocalYmd(today, -70) },
        { personId: 'U-07', role: '活动页策划', since: shiftLocalYmd(today, -65) },
      ],
    },
  ];

  const extraTuples: [string, string, ProjectRole, string, ProjectHealth][] = [
    ['集团电子签章平台集成', '法务合规部', '主管', '联调测试', '正常'],
    ['商旅集采报销对接二期', '财务共享中心', '项目经理', '需求确认', '关注'],
    ['协议员工惠采福利专区', '工会办公室', '项目经理', '暂缓待定', '关注'],
    ['企微移动审批中台改造', '行政办公厅', '项目参与者', '开发实施', '正常'],
    ['固定资产条码盘点系统', '资产管理部', '技术顾问', '试运行', '正常'],
    ['集中采购专家库升级', '招标中心', '主管', '方案评审', '正常'],
    ['发票池与税务直连项目', '财务共享中心', '项目参与者', '测试验收', '正常'],
    ['BI 经营驾驶舱三期', '经营分析部', '项目经理', '交付收尾', '正常'],
    ['全渠道客服工单系统', '客户服务部', '主管', '上线筹备', '关注'],
    ['隐私计算与脱敏网关', '信息安全部', '技术顾问', '架构设计', '正常'],
    ['分支机构采购预算管控', '计划财务部', '项目负责人', '研发中', '风险'],
    ['供应商黑名单联防平台', '内审合规部', '项目参与者', '需求调研', '正常'],
    ['办公用品集采目录治理', '采购运营处', '项目经理', '执行中', '正常'],
    ['合同智能比对与履约助手', '法务合规部', '项目负责人', 'POC验证', '正常'],
    ['电商物流轨迹追踪平台', '人保电商公司', '项目经理', '试运行', '正常'],
    ['大宗物资招投标电子归档', '档案管理部', '项目参与者', '验收筹备', '正常'],
    ['信创终端办公套件迁移', '基础设施部', '主管', '分批推广', '关注'],
    ['企业知识库与问答检索', '科技管理部', '项目负责人', '研发中', '正常'],
    ['核心系统容灾双活演练', '运维保障部', '技术顾问', '演练总结', '正常'],
    ['员工差旅标准合规引擎', '财务共享中心', '项目参与者', '联调中', '正常'],
    ['供应链金融保理接口', '资金结算部', '主管', '前期对接', '关注'],
    ['年度采购数据分析专题', '采购中心', '项目经理', '分析撰写', '正常'],
    ['移动端采购比价小程序', '人保电商公司', '项目参与者', 'UI评审', '正常'],
    ['IT 资产 CMDB 联动治理', '运维保障部', '技术顾问', '试运行', '正常'],
    ['外包人员工时结算系统', '人力资源部', '项目经理', '验收移交', '正常'],
    ['绿色低碳采购评价指标', '战略发展部', '项目参与者', '调研中', '正常'],
    ['子公司采购数据上报网关', '集团数据中心', '主管', '研发中', '风险'],
    ['电子保函直连银行通道', '招标中心', '项目参与者', '测试中', '正常'],
    ['会议室与视频会议预约平台', '行政办公厅', '项目参与者', '持续运营', '正常'],
    ['安全漏洞全生命周期追踪', '信息安全部', '技术顾问', '试运行', '正常'],
    ['营销活动核销与对账中心', '人保电商公司', '项目经理', '研发中', '正常'],
    ['历史订单冷数据归档工程', '集团数据中心', '主管', '压测中', '正常'],
    ['客服语音质检转写接入', '客户服务部', '项目参与者', 'POC验证', '正常'],
    ['物业与后勤集采服务平台', '后勤保障部', '项目参与者', '需求确认', '正常'],
    ['合规培训与考试管理系统', '内审合规部', '项目参与者', '上线运行', '正常'],
    ['采购价格指数监测看板', '采购运营处', '项目经理', '研发中', '关注'],
    ['跨云镜像仓库统一治理', '基础设施部', '技术顾问', '实施中', '正常'],
    ['项目群管理与度量中台', '项目管理部', '项目负责人', '规划中', '正常'],
    ['供应商准入资质自动核验', '采购管理部', '主管', '联调测试', '正常'],
    ['年度信息系统等保三级测评', '信息安全部', '项目参与者', '整改复测', '关注'],
  ];

  const palette = ['#0F766E', '#4338CA', '#0369A1', '#B45309', '#15803D', '#6D28D9', '#0E7490', '#BE123C'];
  const memberPool = ['U-01', 'U-02', 'U-03', 'U-04', 'U-05', 'U-06', 'U-07', 'U-10', 'U-11', 'U-12', 'U-13'];

  const extraProjects: Project[] = extraTuples.map((t, idx) => {
    const num = String(idx + 9).padStart(3, '0');
    const prog = 25 + ((idx * 17) % 72);
    const budget = 60 + ((idx * 29) % 240);
    return {
      id: `P-${num}`,
      code: `PRJ-${num}`,
      name: t[0],
      client: t[1],
      myRole: t[2],
      phase: t[3],
      progress: prog,
      health: t[4],
      pinned: false,
      color: palette[idx % palette.length],
      rootPath: '',
      budgetDays: budget,
      usedDays: Math.round((budget * prog) / 100),
      nextMilestone: `${md(shiftLocalYmd(today, 3 + (idx % 20)))} 阶段检查点`,
      members: [
        { personId: 'U-ME', role: t[2], since: shiftLocalYmd(today, -120) },
        { personId: memberPool[idx % memberPool.length], role: '核心执行', since: shiftLocalYmd(today, -105) },
        { personId: memberPool[(idx + 3) % memberPool.length], role: '协同支持', since: shiftLocalYmd(today, -90) },
      ],
    };
  });

  const projects = [...coreProjects, ...extraProjects];

  const workItems: WorkItem[] = [
    {
      id: 'WI-001', projectId: 'P-001', relatedProjectIds: ['P-003'],
      type: '需求', parentId: null, title: '外部数据采购（商品标准化与价格监控服务商调研）',
      status: '进行中', priority: '高', ownerId: 'U-01',
      raisedAt: raisedHalfYearAgo, raisedPrecision: 'day',
      dueDate: thisWeekDate, plannedAt: thisWeekDate, lastMovedAt: fourDaysAgo, nextFollowUpAt: yesterday,
      contractId: 'CT-001', contractModuleId: 'MOD-001-02', contractScope: 'in',
      contractRef: { contractId: 'CT-001', version: 'V2.1', clause: '第4.3条' },
      riskFlag: true, riskNote: '第四家服务商报价延迟，影响下周采购上会节奏',
      summary: '跨季度长期需求：由甲方提出并经历两轮方案收敛，当前需补齐 2 家外部价格监控供应商比选报价后提交采购立项。',
      sources: [
        { type: '会议原文', refId: 'MTG-001', label: `外部数据采购专题会 · ${md(sixDaysAgo)}`, quote: '刘处长：价格监控要再补充两家服务商比选，重点看数据更新频率与SKU覆盖率。' },
        { type: '合同条款', refId: 'CT-001', label: '人保e采二期主合同 V2.1 · 第4.3条', quote: '乙方应协助完成外部比价数据源接入规范与评估报告。' },
        { type: '本地文件', refId: 'F-004', label: '04 工作记录/01 商品管理/01.02 商品价格监控/外部数据采购_服务商需求与报价对比_v2.xlsx', quote: '已汇总首批3家服务商接口参数与年费区间。' },
      ],
      actions: [
        { id: 'A-1', title: '确认外部数据采购SKU范围与更新频次', ownerId: 'U-01', done: true },
        { id: 'A-2', title: '补充两家商品价格监控服务商比选报价', ownerId: 'U-01', done: false },
        { id: 'A-3', title: '完成预算测算并提交采购立项材料', ownerId: 'U-ME', done: false },
      ],
      activities: [
        { id: 'ACT-S1', date: fourDaysAgo, actor: '我自己 (秦经理)', kind: 'progress', text: '复核了李薇整理的三家比选表，要求补充同款比价命中率指标。' },
        { id: 'ACT-S2', date: sixDaysAgo, actor: '会议行动确认', kind: 'meeting', text: '关联《外部数据采购与初验推进专题会》纪要，明确下周二前完成补充报价。' },
        { id: 'ACT-S3', date: shiftLocalYmd(today, -40), actor: '李薇', kind: 'progress', text: '完成初版业务需求与技术接入方案，转入商务报价阶段。' },
        { id: 'ACT-S4', date: raisedHalfYearAgo, actor: '刘处长 (甲方)', kind: 'created', text: '首次在月度例会上提出外部数据采购诉求，建立长期需求台账。' },
      ],
      fileIds: ['F-004', 'F-006'],
    },
    {
      id: 'WI-002', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '需求', parentId: null, title: '商城全量 SKU 销售情况动态分析模型',
      status: '待反馈', priority: '中', ownerId: 'U-03',
      raisedAt: shiftLocalYmd(today, -110), raisedPrecision: 'day',
      dueDate: '', plannedAt: '', lastMovedAt: eighteenDaysAgo, nextFollowUpAt: twoDaysAgo,
      contractId: '', contractModuleId: '', contractScope: 'out',
      contractRef: null,
      riskFlag: false,
      summary: '合同外需求分析：已输出首版全量 SKU 动销率与毛利分层报表，正等待甲方业务处室确认统计口径（未安排具体截止时间）。',
      sources: [
        { type: '客户反馈', refId: '', label: `刘处长沟通 · ${raisedMonth}`, quote: '希望能按月看商城全量SKU的动销和滞销分布。' },
        { type: '本地文件', refId: 'F-005', label: '04 工作记录/未关联合同模块的工作/商城全量SKU销售情况动态分析.xlsx', quote: '包含12万SKU分层透视结果。' },
      ],
      actions: [
        { id: 'A-4', title: '导出全量SKU动销明细', ownerId: 'U-03', done: true },
        { id: 'A-5', title: '跟进甲方确认退换货剔除口径', ownerId: 'U-ME', done: false },
      ],
      activities: [
        { id: 'ACT-S5', date: eighteenDaysAgo, actor: '周晓敏', kind: 'status', text: '已发送分析初稿给甲方业务处，状态转为「待反馈」。' },
        { id: 'ACT-S6', date: shiftLocalYmd(today, -110), actor: '我自己 (秦经理)', kind: 'created', text: '建立需求事项，明确属合同外分析，归属人保e采并关联消费帮扶专区。' },
      ],
      fileIds: ['F-005'],
    },
    {
      id: 'WI-003', projectId: 'P-002', relatedProjectIds: ['P-001', 'P-004'],
      type: '任务', parentId: null, title: '跨系统 SSO 灰度切流后旧版 Cookie 兼容异常',
      status: '已阻塞', priority: '高', ownerId: 'U-02',
      raisedAt: shiftLocalYmd(today, -20), raisedPrecision: 'day',
      dueDate: overdueDate, plannedAt: overdueDate, lastMovedAt: fiveDaysAgo, nextFollowUpAt: overdueDate,
      contractId: 'CT-002', contractModuleId: 'MOD-006-01', contractScope: 'in',
      contractRef: { contractId: 'CT-002', version: 'V1.0', clause: '第3.2条' },
      riskFlag: true, riskNote: '已超期且受信息安全部白名单审批阻塞，影响人保e采联调窗口',
      summary: '影响人保e采与信创基础平台联调，需集团安全部审批放行跨域 SameSite 策略白名单。',
      sources: [
        { type: '会议原文', refId: 'MTG-002', label: `统一用户中心灰度评审会 · ${md(sevenDaysAgo)}`, quote: '陈志远提出旧版 IE/信创浏览器在切流后出现二次跳转，需黄涛协调安全策略。' },
      ],
      actions: [
        { id: 'A-6', title: '提交跨域白名单安全评估表', ownerId: 'U-02', done: true },
        { id: 'A-7', title: '协调信息安全部审批放行', ownerId: 'U-12', done: false },
      ],
      activities: [
        { id: 'ACT-S7', date: fiveDaysAgo, actor: '陈志远', kind: 'status', text: '安全部尚未批复白名单，标记为「已阻塞」，请主管介入协调。' },
        { id: 'ACT-S8', date: shiftLocalYmd(today, -20), actor: '王昊', kind: 'created', text: '联调环境复现登录态丢失问题。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-004', projectId: 'P-001', relatedProjectIds: [],
      type: '需求', parentId: null, title: '协议员工惠采专区移动端免密登录方案',
      status: '已搁置', priority: '低', ownerId: 'U-07',
      raisedAt: raisedMonth, raisedPrecision: 'month',
      dueDate: '', plannedAt: '', lastMovedAt: staleDay45, nextFollowUpAt: nextWeekDay,
      contractId: 'CT-001', contractModuleId: 'MOD-005', contractScope: 'out',
      contractRef: null,
      riskFlag: false,
      summary: '领导在沟通过程中提过一次，因优先级保二期验收暂缓，但并未明确取消；保留低打扰定期回顾。',
      sources: [
        { type: '手工记录', refId: '', label: `领导口头提及 · ${raisedMonth}`, quote: '张总在沟通时提过一句：员工惠采是不是能直接企微免密进？' },
      ],
      actions: [{ id: 'A-8', title: '输出一页纸可行性草图', ownerId: 'U-07', done: true }],
      activities: [
        { id: 'ACT-S9', date: staleDay45, actor: '我自己 (秦经理)', kind: 'status', text: '当前全力保二期验收，状态改为「已搁置」，保留方案草图。' },
        { id: 'ACT-S10', date: shiftLocalYmd(today, -135), actor: '我自己 (秦经理)', kind: 'created', text: '由收件箱转入事项，提出日期按月份记录。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-005', projectId: 'P-003', relatedProjectIds: ['P-001'],
      type: '需求', parentId: null, title: '历史商品主数据编码清洗与国标映射',
      status: '待反馈', priority: '中', ownerId: 'U-10',
      raisedAt: raisedHalfYearAgo, raisedPrecision: 'day',
      dueDate: overdueDate, plannedAt: overdueDate, lastMovedAt: staleDay35, nextFollowUpAt: overdueDate,
      contractId: '', contractModuleId: '', contractScope: 'out',
      contractRef: null,
      riskFlag: true, riskNote: '超期且长期未获数据中心业务方签字确认兜底规则',
      summary: '长期遗留需求，映射规则已发数据中心业务方，等待签字确认。',
      sources: [
        { type: '会议原文', refId: 'MTG-003', label: `主数据标准对齐会 · ${md(shiftLocalYmd(today, -38))}`, quote: '郭明完成38类大类映射，待业务方确认历史脏数据兜底策略。' },
      ],
      actions: [{ id: 'A-9', title: '催办集团数据中心确认兜底规则', ownerId: 'U-ME', done: false }],
      activities: [
        { id: 'ACT-S11', date: staleDay35, actor: '郭明', kind: 'progress', text: '已发邮件及确认函，等待对方回复。' },
        { id: 'ACT-S12', date: raisedHalfYearAgo, actor: '我自己 (秦经理)', kind: 'created', text: '纳入跨项目数据治理台账。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-006', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '需求', parentId: null, title: '年度消费帮扶复盘专项',
      status: '进行中', priority: '高', ownerId: 'U-03',
      raisedAt: shiftLocalYmd(today, -28), raisedPrecision: 'day',
      dueDate: thisWeekDate, plannedAt: thisWeekDate, lastMovedAt: fourDaysAgo, nextFollowUpAt: twoDaysAgo,
      contractId: 'CT-001', contractModuleId: 'MOD-003', contractScope: 'in',
      contractRef: null,
      riskFlag: false,
      summary: '多级专项示例（一级需求）：汇总全年帮扶县域成交额、客单价及重点单品复盘，拆分「选品及定价专题」与「结算专题」两级推进。',
      sources: [
        { type: '会议原文', refId: 'MTG-001', label: `外部数据采购专题会 · ${md(sixDaysAgo)}`, quote: '顺带确认本周前把消费帮扶复盘PPT定稿发给张总审阅。' },
      ],
      actions: [
        { id: 'A-10', title: '核对各省分公司帮扶订单汇总表', ownerId: 'U-03', done: true },
        { id: 'A-11', title: '完善县域助农案例与亮点页PPT', ownerId: 'U-07', done: false },
      ],
      activities: [{ id: 'ACT-S13', date: fourDaysAgo, actor: '周晓敏', kind: 'progress', text: '数据口径与财务核对一致，已拆分子需求「选品及定价专题」「结算专题」推进。' }],
      fileIds: ['F-007'],
    },
    {
      id: 'WI-007', projectId: 'P-004', relatedProjectIds: [],
      type: '任务', parentId: null, title: '达梦 DM8 主备集群故障切换压测与演练报告',
      status: '进行中', priority: '高', ownerId: 'U-13',
      raisedAt: shiftLocalYmd(today, -36), raisedPrecision: 'day',
      dueDate: thisWeekDate, plannedAt: thisWeekDate, lastMovedAt: fourDaysAgo, nextFollowUpAt: today,
      contractId: '', contractModuleId: '', contractScope: 'out',
      contractRef: null,
      riskFlag: false,
      summary: '验证主库宕机后 30 秒内自动接管且零数据丢失，输出可签字的验收演练报告。',
      sources: [{ type: '合同条款', refId: '', label: '信创替代合同 V1.2 · 第5.1条', quote: 'RTO ≤ 30s，RPO = 0，需提供第三方或联合演练报告。' }],
      actions: [
        { id: 'A-12', title: '执行 5000 TPS 模拟断电切换', ownerId: 'U-13', done: true },
        { id: 'A-13', title: '赵静复核业务无感恢复日志并出具报告', ownerId: 'U-05', done: false },
      ],
      activities: [{ id: 'ACT-S14', date: fourDaysAgo, actor: '吴磊', kind: 'progress', text: '实测主备切换耗时 14.2s，RPO=0，正在整理演练报告附件。' }],
      fileIds: [],
    },
    {
      id: 'WI-008', projectId: 'P-001', relatedProjectIds: [],
      type: '需求', parentId: null, title: '商城积分兑换第三方视频会员卡券功能',
      status: '已终止', priority: '低', ownerId: 'U-07',
      raisedAt: raisedHalfYearAgo, raisedPrecision: 'day',
      dueDate: '', plannedAt: '', lastMovedAt: tenDaysAgo, nextFollowUpAt: '',
      terminationReason: '合规评估会明确：积分直兑外部虚拟卡券涉及发票税率与合规审计风险，张总决策不再实施，保留调研文档备查。',
      contractId: '', contractModuleId: '', contractScope: 'out',
      contractRef: null,
      riskFlag: false,
      summary: '长周期明确终止示例：经过调研后因合规与税务链条风险决策不再实施，退出待办队列但完整保留历史原因。',
      sources: [{ type: '会议原文', refId: 'MTG-002', label: `SSO 灰度风险评审会 · ${md(sevenDaysAgo)}`, quote: '张总明确：虚拟卡券税务链条复杂，本项目不再推进。' }],
      actions: [],
      activities: [
        { id: 'ACT-S15', date: tenDaysAgo, actor: '我自己 (秦经理)', kind: 'terminated', text: '标记「已终止」：合规审计风险高，张总确认不再实施。' },
        { id: 'ACT-S16', date: raisedQuarterAgo, actor: '林嘉', kind: 'progress', text: '完成两家权益供应商接口调研。' },
        { id: 'ACT-S17', date: raisedHalfYearAgo, actor: '我自己 (秦经理)', kind: 'created', text: '记录业务方初步建设想法。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-009', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', parentId: null, title: '人保 e采二期初验17类文档自查与签字材料准备',
      status: '进行中', priority: '高', ownerId: 'U-ME',
      raisedAt: shiftLocalYmd(today, -19), raisedPrecision: 'day',
      dueDate: today, plannedAt: today, lastMovedAt: overdueDate, nextFollowUpAt: yesterday,
      contractId: 'CT-001', contractModuleId: 'MOD-004', contractScope: 'in',
      contractRef: { contractId: 'CT-001', version: 'V2.1', clause: '第7.2条' },
      riskFlag: true, riskNote: '今日到期：仍缺「软件测试报告终版」和「试运行问题汇总」',
      summary: '直接关联二期付款 35% 节点，当前还缺「软件测试报告终版」和「试运行问题汇总」。',
      sources: [{ type: '合同条款', refId: 'CT-001', label: '人保e采二期主合同 V2.1 · 第7.2条', quote: '提交完整初验文档并签署初验合格单后支付合同总额35%。' }],
      actions: [
        { id: 'A-14', title: '核对01-12类基线与研发手册归档情况', ownerId: 'U-ME', done: true },
        { id: 'A-15', title: '催收赵静签署软件测试报告终版', ownerId: 'U-05', done: false },
        { id: 'A-16', title: '联系徐菲准备开票与二期付款申请包', ownerId: 'U-11', done: false },
      ],
      activities: [{ id: 'ACT-S18', date: overdueDate, actor: '我自己 (秦经理)', kind: 'progress', text: '在本地资料映射中完成基线文档挂接，发现测试报告初稿在本地被重命名待确认绑定。' }],
      fileIds: ['F-001', 'F-002', 'F-003'],
    },
    {
      id: 'WI-010', projectId: 'P-005', relatedProjectIds: ['P-007'],
      type: '任务', parentId: null, title: '围串标异常 IP 与报价雷同风控规则误报率偏高',
      status: '待确认', priority: '中', ownerId: 'U-03',
      raisedAt: fourteenDaysAgo, raisedPrecision: 'day',
      dueDate: '', plannedAt: '', lastMovedAt: shiftLocalYmd(today, -8), nextFollowUpAt: today,
      contractId: '', contractModuleId: '', contractScope: 'out',
      contractRef: null,
      riskFlag: true, riskNote: '误报率阈值需二轮评审定夺，避免正常投标企业被误拦截',
      summary: '内审部希望把阈值收紧，但可能导致同园区企业正常投标被误拦截，需二轮评审定夺（未安排具体截止时间）。',
      sources: [{ type: '客户反馈', refId: '', label: `内审合规部评审意见 · ${md(fourteenDaysAgo)}`, quote: '需要平衡召回率与误报率，下轮评审前给三组阈值对比。' }],
      actions: [{ id: 'A-17', title: '跑三组历史标段回测误报率', ownerId: 'U-03', done: false }],
      activities: [{ id: 'ACT-S19', date: shiftLocalYmd(today, -8), actor: '周晓敏', kind: 'progress', text: '已抽取近半年 1,200 个标段作为回测样本。' }],
      fileIds: [],
    },
    {
      id: 'WI-011', projectId: 'P-001', relatedProjectIds: ['P-003'],
      type: '任务', parentId: null, title: '完成商品类目国标编码映射表核验',
      status: '进行中', priority: '高', ownerId: 'U-01', participantIds: ['U-01', 'U-09', 'U-10'], mentionParticipantsMigrated: true,
      raisedAt: today, raisedPrecision: 'day',
      dueDate: today, plannedAt: today, lastMovedAt: today, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-001-01', contractScope: 'in',
      contractRef: null,
      riskFlag: false,
      summary: '普通两级场景（模块 01.01 商品标准化直挂任务）+ 多人 @ 参与同一任务演示：请 @李薇 核对电商类目口径，请 @郭明 同步主数据映射脚本，并请 @刘处长 确认最终标准分类表。',
      sources: [{ type: '合同条款', refId: 'CT-001', label: '01.01 商品标准化功能模块', quote: '完成商城商品标准分类编码与集团主数据国标映射。' }],
      actions: [],
      activities: [{ id: 'ACT-S20', date: today, actor: '我自己 (秦经理)', kind: 'created', text: '建立商品标准化核验任务，并 @李薇 @郭明 @刘处长 分别跟进各自确认项。' }],
      fileIds: [],
    },
    {
      id: 'WI-012', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '需求', parentId: 'WI-006', title: '选品及定价专题',
      status: '进行中', priority: '高', ownerId: 'U-03',
      raisedAt: shiftLocalYmd(today, -24), raisedPrecision: 'day',
      dueDate: today, plannedAt: today, lastMovedAt: fourDaysAgo, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-003-01', contractScope: 'in',
      contractRef: null,
      riskFlag: false,
      summary: '二级子需求：围绕消费帮扶专区核心助农 SKU 展开选品毛利与复购分析。',
      sources: [],
      actions: [],
      activities: [{ id: 'ACT-S21', date: fourDaysAgo, actor: '周晓敏', kind: 'created', text: '归属一级需求「年度消费帮扶复盘专项」。' }],
      fileIds: [],
    },
    {
      id: 'WI-013', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '需求', parentId: 'WI-006', title: '结算专题',
      status: '进行中', priority: '中', ownerId: 'U-11',
      raisedAt: shiftLocalYmd(today, -23), raisedPrecision: 'day',
      dueDate: thisWeekDate, plannedAt: thisWeekDate, lastMovedAt: fiveDaysAgo, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-003-01', contractScope: 'in',
      contractRef: null,
      riskFlag: false,
      summary: '二级子需求：梳理消费帮扶专区供应商对账、开票及分公司结算清单口径。',
      sources: [],
      actions: [],
      activities: [{ id: 'ACT-S22', date: fiveDaysAgo, actor: '徐菲', kind: 'created', text: '归属一级需求「年度消费帮扶复盘专项」。' }],
      fileIds: [],
    },
    {
      id: 'WI-014', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '任务', parentId: 'WI-012', title: '核对帮扶县域农副产品SKU毛利与定价区间',
      status: '进行中', priority: '高', ownerId: 'U-03',
      raisedAt: shiftLocalYmd(today, -19), raisedPrecision: 'day',
      dueDate: today, plannedAt: today, lastMovedAt: today, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-003-01', contractScope: 'in',
      contractRef: null,
      riskFlag: false,
      summary: '三级执行任务（挂在二级子需求「选品及定价专题」下）：输出 Top 50 助农爆品的毛利率与市场同款对比区间。',
      sources: [],
      actions: [],
      activities: [{ id: 'ACT-S23', date: today, actor: '周晓敏', kind: 'progress', text: '已完成 18 个重点帮扶县域农特产 SKU 价格抽样。' }],
      fileIds: [],
    },
    {
      id: 'WI-015', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '任务', parentId: 'WI-013', title: '复核各省分公司帮扶订单对账与结算回款清单',
      status: '未开始', priority: '中', ownerId: 'U-11',
      raisedAt: shiftLocalYmd(today, -17), raisedPrecision: 'day',
      dueDate: thisWeekDate, plannedAt: thisWeekDate, lastMovedAt: fiveDaysAgo, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-003-01', contractScope: 'in',
      contractRef: null,
      riskFlag: false,
      summary: '三级执行任务（挂在二级子需求「结算专题」下）：汇总 31 家省分公司帮扶采购对账明细并核对发票。',
      sources: [],
      actions: [],
      activities: [{ id: 'ACT-S24', date: fiveDaysAgo, actor: '徐菲', kind: 'created', text: '等待财务共享中心导出的最新月度结算单。' }],
      fileIds: [],
    },
    {
      id: 'WI-016', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', parentId: null, title: '临时交办：整理下季度运营汇报提纲与客户访谈纪要',
      status: '未开始', priority: '低', ownerId: 'U-ME',
      raisedAt: today, raisedPrecision: 'day',
      dueDate: '', plannedAt: '', lastMovedAt: today, nextFollowUpAt: '',
      contractId: '', contractModuleId: '', contractScope: 'out',
      contractRef: null,
      riskFlag: false,
      summary: '合同外未关联模块工作示例：临时交办任务，未关联合同功能模块且未安排具体截止时间。',
      sources: [{ type: '手工记录', refId: '', label: '临时交办', quote: '准备下季度运营汇报提纲。' }],
      actions: [],
      activities: [{ id: 'ACT-S25', date: today, actor: '我自己 (秦经理)', kind: 'created', text: '登记合同外临时交办任务。' }],
      fileIds: [],
    },
    {
      id: 'WI-017', sampleFixtureKey: 'module-schedule-v1', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', parentId: 'WI-001', title: '价格监控接口联调与验收准备（示例排期）',
      status: '进行中', priority: '中', ownerId: 'U-ME', participantIds: ['U-01', 'U-05'],
      raisedAt: sampleScheduleStart, raisedPrecision: 'day',
      dueDate: sampleScheduleEnd, plannedAt: sampleScheduleEnd,
      startDate: sampleScheduleStart, endDate: sampleScheduleEnd, lastMovedAt: today, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-001-02', contractScope: 'in',
      contractRef: null, riskFlag: false,
      summary: '演示明确的跨天起止排期：在日历和合同功能时间轴中查看该任务。',
      sources: [], actions: [],
      activities: [{ id: 'ACT-S26', date: today, actor: '我自己 (秦经理)', kind: 'created', text: '登记接口联调示例排期。' }],
      fileIds: [],
    },
    {
      id: 'WI-018', sampleFixtureKey: 'recurring-analysis-v1', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', parentId: 'WI-001', title: '每周四商品标准化定量分析（示例）',
      pinned: false, recurrence: { frequency: 'weekly', startDate: previousThursday, showOnCalendar: false },
      recurringCompletions: [{ id: `RC-${previousThursday}`, occurrenceDate: previousThursday, completedAt: previousThursday, note: '上期分析已完成。' }],
      status: '进行中', priority: '中', ownerId: 'U-ME', participantIds: ['U-01'],
      raisedAt: previousThursday, raisedPrecision: 'day', dueDate: '', plannedAt: '', lastMovedAt: today, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-001-01', contractScope: 'in', contractRef: null, riskFlag: false,
      summary: '每周汇总商品标准化指标；固定事项始终显示在周面板，默认不占用日历日期格。',
      sources: [], actions: [],
      activities: [{ id: 'ACT-SREC-1', date: today, actor: '我自己 (秦经理)', kind: 'progress', text: '[工时 1.5h] 复核上期商品标准化数据并登记工作记录。', worklogId: 'WL-13', recurringOccurrenceDate: previousThursday }],
      fileIds: [],
    },
    {
      id: 'WI-019', sampleFixtureKey: 'recurring-risk-review-v1', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', parentId: null, title: '每周五项目风险回顾（示例）',
      pinned: false, recurrence: { frequency: 'weekly', startDate: previousFriday, until: sampleRecurringEnd, showOnCalendar: true },
      recurringCompletions: [], status: '进行中', priority: '中', ownerId: 'U-ME',
      raisedAt: previousFriday, raisedPrecision: 'day', dueDate: '', plannedAt: '', lastMovedAt: today, nextFollowUpAt: '',
      contractId: 'CT-001', contractModuleId: 'MOD-001-02', contractScope: 'in', contractRef: null, riskFlag: false,
      summary: '在一段时间内每周回顾项目风险，日期格仅在每次发生当天显示标记。',
      sources: [], actions: [],
      activities: [{ id: 'ACT-SREC-2', date: today, actor: '我自己 (秦经理)', kind: 'created', text: '建立有结束日期的每周回顾示例。' }],
      fileIds: [],
    },
    {
      id: 'WI-020', sampleFixtureKey: 'recurring-monthly-review-v1', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', parentId: null, title: '每月投入与人天复核（示例）',
      pinned: false, recurrence: { frequency: 'monthly', startDate: today, showOnCalendar: false },
      recurringCompletions: [], status: '进行中', priority: '低', ownerId: 'U-ME',
      raisedAt: today, raisedPrecision: 'day', dueDate: '', plannedAt: '', lastMovedAt: today, nextFollowUpAt: '',
      contractId: '', contractModuleId: '', contractScope: 'out', contractRef: null, riskFlag: false,
      summary: '每月在相同日期复核项目投入；当月没有对应日期时安排在月底。',
      sources: [], actions: [],
      activities: [{ id: 'ACT-SREC-3', date: today, actor: '我自己 (秦经理)', kind: 'created', text: '建立月度投入复核示例。' }],
      fileIds: [],
    },
  ];

  const signals: SignalCapture[] = [
    {
      id: 'SIG-001', createdAt: `${overdueDate} 09:42`, projectId: 'P-001',
      raw: '张总刚在群里提了一句：人保e采明年的运维续签方案最好本月先出个框架，让 @徐菲 提前对下预算口径 #人保e采',
      mentions: ['U-11'], sourceHint: '微信群随手记', aiSuggestion: '建议新建「待确认」事项，归属人保e采二期，并关联商务徐菲。',
    },
    {
      id: 'SIG-002', createdAt: `${fourDaysAgo} 17:15`, projectId: 'P-001',
      raw: '外部数据采购那边，李薇反馈第四家供应商（数聚通）报价低30%但缺少历史价格曲线，下周一要重点对比 #人保e采 @李薇',
      mentions: ['U-01'], sourceHint: '电话沟通速记', aiSuggestion: '检测到已有高度相似事项 WI-001（外部数据采购），建议直接「追加为推进记录」避免重复建单。',
    },
    {
      id: 'SIG-003', createdAt: `${fourDaysAgo} 14:20`, projectId: 'P-002',
      raw: `统一用户中心切流演练如果推迟到 ${md(plusNineDays)}，会影响人保e采初验窗口，需要明天找 @陈志远 @黄涛 拉通确认 #统一用户中心`,
      mentions: ['U-02', 'U-12'], sourceHint: '走廊沟通', aiSuggestion: '建议关联到阻塞事项 WI-003 并触发跨项目风险提醒。',
    },
    {
      id: 'SIG-004', createdAt: `${fiveDaysAgo} 19:05`, projectId: '',
      raw: '灵感：周报导出时能不能把每个项目的「本周新增风险」和「已投入人天/预算人天」自动拼成一个表？公司OA模板每次手工粘太累了',
      mentions: [], sourceHint: '个人想法', aiSuggestion: '个人工具优化想法，可暂存待梳理或归入「项目群管理与度量中台」。',
    },
    {
      id: 'SIG-005', createdAt: `${fiveDaysAgo} 11:30`, projectId: 'P-006',
      raw: '易招标运维本季度SLA巡检报告 @孙鹏 说周五下班前给，记得催一下用于年度终验 #易招标',
      mentions: ['U-06'], sourceHint: '口头交代', aiSuggestion: `建议转为执行任务，计划完成日 ${thisWeekDate}。`,
    },
    {
      id: 'SIG-006', createdAt: `${sixDaysAgo} 16:40`, projectId: 'P-008',
      raw: '消费帮扶复盘PPT里，刘处长希望加一页「各省分公司复购率Top5」榜单 @周晓敏 #消费帮扶',
      mentions: ['U-03'], sourceHint: '会后补充', aiSuggestion: '建议直接追加至 WI-006（年度消费帮扶复盘专项）作为子行动项。',
    },
  ];

  const meetings: Meeting[] = [
    {
      id: 'MTG-001', projectId: 'P-001', relatedProjectIds: ['P-008'],
      title: '外部数据采购与初验推进专题会',
      summary: '对齐价格监控补充报价节奏、17 类初验材料倒排及消费帮扶复盘交付节点。',
      date: `${sixDaysAgo} 14:00 - 15:30`, location: '主楼 1102 会议室 / 腾讯会议',
      attendees: ['U-ME', 'U-09', 'U-01', 'U-03', 'U-05', 'U-11'],
      mediaFiles: [{ id: 'MED-SEED-001', name: '外部数据采购专题会_录音.m4a', kind: 'audio', path: '', size: '86 min' }],
      transcriptSnippet: '[00:34:18] 刘处长：商品价格监控这块不能只看一家报价，至少要三家以上横向对比，特别是更新频率和京东/天猫同款匹配率...\n[01:08:42] 刘处长：二期初验材料下周前要全部齐套，测试报告和试运行问题单别卡在最后一天...',
      notesHtml: [
        '一、外部数据采购方向确认：商品价格监控服务商需补齐至少 2 家比选报价，重点核验 SKU 覆盖率、日更新频次与年费区间。',
        `二、人保 e采二期初验倒排：对照 17 类验收文档清单，${md(nextWeekDay)} 前完成内部自查，${md(plusNineDays)} 正式提交甲方签字以触发二期 35% 付款。`,
        `三、消费帮扶复盘同步：${md(thisWeekDate)} 前将县域助农复盘 PPT 发张总预审。`,
      ],
      chapters: [
        {
          id: 'CH-1',
          title: '外部商品价格监控服务商比选与命中率评估',
          timestamp: '00:00 - 36:00',
          summary: '明确不能只看单家报价，需由 @李薇 补充至少 2 家比价服务商横向对比，重点核验 SKU 覆盖率、日更新频次及京东/天猫同款命中率指标。',
        },
        {
          id: 'CH-2',
          title: '人保 e采二期初验 17 类材料倒排与请款节点对齐',
          timestamp: '36:00 - 68:00',
          summary: `对照 17 类初验清单逐项盘点缺口，由 @赵静 于 ${md(thisWeekDate)} 前出具《软件测试报告终版》，@徐菲 同步核对二期 35% 初验款开票及申请包材料。`,
        },
        {
          id: 'CH-3',
          title: '年度消费帮扶复盘交付口径同步',
          timestamp: '68:00 - 86:00',
          summary: `同步县域助农专区复盘进展，确认由 @周晓敏 在 ${md(thisWeekDate)} 前将复盘汇报 PPT 定稿提交 @张总 预审。`,
        },
      ],
      candidates: [
        { id: 'MC-1', projectId: 'P-001', ownerId: 'U-01', text: '补充 2 家商品价格监控服务商比选报价及命中率指标', targetItemId: 'WI-001', mode: 'append', confirmed: true },
        { id: 'MC-2', projectId: 'P-001', ownerId: 'U-05', text: `${md(thisWeekDate)} 前出具《软件测试报告终版》并归档至 04 工作记录`, targetItemId: 'WI-009', mode: 'append', confirmed: false },
        { id: 'MC-3', projectId: 'P-001', ownerId: 'U-11', text: '提前核对二期初验付款申请包与发票开具抬头清单 @徐菲', targetItemId: '', mode: 'new', confirmed: false },
      ],
    },
    {
      id: 'MTG-002', projectId: 'P-002', relatedProjectIds: ['P-001', 'P-004'],
      title: '统一用户中心 SSO 灰度切流风险评审会',
      summary: '评审旧版浏览器 Cookie 跨域卡点，落实白名单审批与 5 分钟一键回切预案。',
      date: `${sevenDaysAgo} 10:00 - 11:15`, location: '科技部 504 会议室',
      attendees: ['U-ME', 'U-08', 'U-02', 'U-04', 'U-12'],
      mediaFiles: [{ id: 'MED-SEED-002', name: 'SSO灰度切流评审_录音.m4a', kind: 'audio', path: '', size: '71 min' }],
      transcriptSnippet: '[00:22:10] 陈志远：目前阻断点在旧版浏览器 Cookie 跨域策略，需要安全部批复白名单...\n[00:55:04] 张总：人保e采和信创平台都要接，宁可多验证两天也不能上线出登录故障。',
      notesHtml: [
        '一、技术风险定级：旧版信创浏览器登录态二次跳转定级为高风险阻塞，由安全顾问黄涛牵头 48 小时内推进白名单审批。',
        '二、回滚预案：灰度切流必须保留 5 分钟一键回切原认证中心能力。',
        '三、顺带决策：商城积分兑换虚拟卡券方案因税务与合规链条风险，明确终止不再开展。',
      ],
      chapters: [
        {
          id: 'CH-1',
          title: '旧版信创浏览器 Cookie 跨域二次跳转卡点定位',
          timestamp: '00:00 - 28:00',
          summary: '复现灰度切流后旧版 IE 与信创浏览器登录态丢失问题，由 @陈志远 定级为高风险阻塞，请 @黄涛 48 小时内推进集团安全部白名单审批。',
        },
        {
          id: 'CH-2',
          title: '灰度切流应急回滚机制与联调窗口保障',
          timestamp: '28:00 - 52:00',
          summary: '确定人保 e采与信创平台联调前必须验证 5 分钟一键回切原认证中心能力，@陈志远 负责补齐回滚演练脚本与验证截图。',
        },
        {
          id: 'CH-3',
          title: '积分直兑第三方虚拟卡券需求合规终止决策',
          timestamp: '52:00 - 71:00',
          summary: '@张总 明确虚拟卡券涉及发票税率与合规审计链条风险，决定本项目不再推进实施，保留调研材料归档备查。',
        },
      ],
      candidates: [
        { id: 'MC-4', projectId: 'P-002', ownerId: 'U-12', text: '跟进信息安全部批复跨域 SameSite 白名单', targetItemId: 'WI-003', mode: 'append', confirmed: false },
        { id: 'MC-5', projectId: 'P-002', ownerId: 'U-02', text: '补充 5 分钟一键回滚演练脚本与验证截图', targetItemId: '', mode: 'new', confirmed: false },
      ],
    },
    {
      id: 'MTG-003', projectId: 'P-003', relatedProjectIds: ['P-001'],
      title: '集团商品主数据标准编码对齐会',
      summary: '对齐 38 类物资国标编码口径，明确历史脏数据兜底规则签字路径。',
      date: `${shiftLocalYmd(today, -38)} 15:00 - 16:30`, location: '线上会议',
      attendees: ['U-ME', 'U-10', 'U-01', 'U-03'],
      mediaFiles: [{ id: 'MED-SEED-003', name: '主数据标准对齐_录音.m4a', kind: 'audio', path: '', size: '88 min' }],
      transcriptSnippet: '[00:41:12] 郭明：38个大类已经映射完毕，剩历史脏数据需要数据中心签字确认兜底口径。',
      notesHtml: [
        '一、确认 38 类物资国标编码映射方案，电商侧与数据中心侧口径对齐。',
        '二、历史遗留 1.4 万条无类目商品需业务方确认兜底归类原则。',
      ],
      chapters: [
        {
          id: 'CH-1',
          title: '38 类物资国标编码映射口径对齐',
          timestamp: '00:00 - 46:00',
          summary: '@郭明 汇报已完成 38 个大类的国标编码映射，与 @李薇 核对电商侧类目颗粒度，确认主表映射规则一致。',
        },
        {
          id: 'CH-2',
          title: '历史 1.4 万条脏数据兜底策略与签字确认路径',
          timestamp: '46:00 - 88:00',
          summary: '针对无明确类目的历史遗留 SKU 制定兜底归类方案，明确由项目经理跟进集团数据中心业务方签字确认后落地清洗脚本。',
        },
      ],
      candidates: [
        { id: 'MC-6', projectId: 'P-003', ownerId: 'U-ME', text: '催办集团数据中心签字确认历史脏数据兜底规则', targetItemId: 'WI-005', mode: 'append', confirmed: false },
      ],
    },
    {
      id: 'MTG-004', sampleFixtureKey: 'meeting-weekly-v1', projectId: 'P-001', relatedProjectIds: [],
      title: '商品标准化项目周会（示例）',
      summary: '每周同步商品需求、供应商数据核实及下周工作。',
      date: `${previousFriday} 10:00`, location: '线上会议',
      recurrence: { frequency: 'weekly', until: sampleRecurringEnd, exceptions: { [previousFriday]: null } },
      attendees: ['U-ME', 'U-01'], mediaFiles: [], transcriptSnippet: '', notesHtml: [], candidates: [],
    },
    {
      id: `MTG-004@${previousFriday}`, sampleFixtureKey: 'meeting-weekly-cancel-v1', projectId: 'P-001', relatedProjectIds: [],
      title: '商品标准化项目周会（示例）', summary: '每周同步商品需求、供应商数据核实及下周工作。',
      date: `${previousFriday} 10:00`, location: '线上会议', seriesId: 'MTG-004', occurrenceDate: previousFriday, cancelledOccurrence: true,
      attendees: ['U-ME', 'U-01'], mediaFiles: [], transcriptSnippet: '', notesHtml: [], candidates: [],
    },
    {
      id: 'MTG-005', sampleFixtureKey: 'meeting-tomorrow-v1', projectId: 'P-001', relatedProjectIds: [],
      title: '供应商数据核实沟通（示例）',
      summary: '会前准备第三方商品数据覆盖率和更新频率问题。',
      date: `${tomorrow} 14:00`, location: '线上会议',
      attendees: ['U-ME', 'U-01'], mediaFiles: [], transcriptSnippet: '', notesHtml: [], candidates: [],
    },
  ];

  // Align sample file mappings cleanly to V2 directories; retain only 99-未归档
  // for staging & path-repair demos without emitting legacy V1 folder badges.
  const files: LocalFileRef[] = [
    { id: 'F-001', projectId: 'P-001', folder: '04 工作记录', relativePath: '04 工作记录/01_人保e采二期_项目章程与SOW_签字版.pdf', name: '01_人保e采二期_项目章程与SOW_签字版.pdf', size: '4.2 MB', updatedAt: shiftLocalYmd(today, -150), ext: 'pdf', status: 'ok', acceptanceCode: '01', linkedItems: ['WI-009'], preview: '【项目章程摘要】项目目标：完成人保e采商城二期交易链路重构、外部比价集成及信创兼容适配。总工期11个月，预算420人天。' },
    { id: 'F-002', projectId: 'P-001', folder: '00 需求对接', relativePath: '00 需求对接/03_需求规格说明书_V2.4_基线版.docx', name: '03_需求规格说明书_V2.4_基线版.docx', size: '11.8 MB', updatedAt: shiftLocalYmd(today, -95), ext: 'docx', status: 'ok', acceptanceCode: '03', linkedItems: ['WI-009'], preview: '【SRS V2.4 基线】覆盖采购寻源、协议供货、外部价格监控、预算校验及统一用户中心单点登录共 6 大模块 142 项功能需求。' },
    { id: 'F-003', projectId: 'P-001', folder: '04 工作记录', relativePath: '04 工作记录/试运行与初验交付/09_人保e采二期_软件测试报告_初稿.docx', name: '09_人保e采二期_软件测试报告_初稿.docx', size: '6.4 MB', updatedAt: tenDaysAgo, ext: 'docx', status: 'missing', acceptanceCode: '09', linkedItems: ['WI-009'], expectedPath: '04 工作记录/试运行与初验交付/09_人保e采二期_软件测试报告_初稿.docx', detectedCandidate: '04 工作记录/试运行与初验交付/09_软件测试报告_V1.2_待签字.docx', preview: '文件在外部资源管理器被重命名，等待确认重新绑定（稳定 FileID 不丢失历史关联）。' },
    { id: 'F-004', projectId: 'P-001', folder: '04 工作记录/01 商品管理/01.02 商品价格监控', relativePath: '04 工作记录/01 商品管理/01.02 商品价格监控/外部数据采购_服务商需求与报价对比_v2.xlsx', name: '外部数据采购_服务商需求与报价对比_v2.xlsx', size: '1.6 MB', updatedAt: fourDaysAgo, ext: 'xlsx', status: 'ok', acceptanceCode: '', linkedItems: ['WI-001'], preview: '【报价对比摘要】服务商A：38万/年（日更，命中率89%）；服务商B：42万/年（小时级，命中率93%）；服务商C：29万/年（周更，命中率78%）。' },
    { id: 'F-005', projectId: 'P-001', folder: '04 工作记录/未关联合同模块的工作', relativePath: '04 工作记录/未关联合同模块的工作/商城全量SKU销售情况动态分析.xlsx', name: '商城全量SKU销售情况动态分析.xlsx', size: '18.5 MB', updatedAt: shiftLocalYmd(today, -12), ext: 'xlsx', status: 'ok', acceptanceCode: '', linkedItems: ['WI-002'], preview: '【SKU动销分析】在架SKU 124,800个，近90天动销占比 34.2%，Top 500 爆品贡献 61.8% GMV。' },
    { id: 'F-006', projectId: 'P-001', folder: '05 会议纪要', relativePath: '05 会议纪要/外部数据采购专题会_录音.m4a', name: '外部数据采购专题会_录音.m4a', size: '48.2 MB', updatedAt: sixDaysAgo, ext: 'm4a', status: 'ok', acceptanceCode: '', linkedItems: ['WI-001'], preview: '【会议录音元数据】时长 86 分钟 · 已关联会议 MTG-001 · 已生成带时间戳转录过程稿。' },
    { id: 'F-007', projectId: 'P-001', folder: '04 工作记录/03 消费帮扶', relativePath: '04 工作记录/03 消费帮扶/消费帮扶助农专区复盘汇报_v0.8.pptx', name: '消费帮扶助农专区复盘汇报_v0.8.pptx', size: '14.1 MB', updatedAt: fourDaysAgo, ext: 'pptx', status: 'ok', acceptanceCode: '', linkedItems: ['WI-006'], preview: '【复盘PPT大纲】P1-P4 全年助农交易总览；P5-P9 重点帮扶县域案例；P10-P12 后续常态化运营建议。' },
    { id: 'F-008', projectId: 'P-001', folder: '02 合同材料', relativePath: '02 合同材料/人保e采二期技术开发合同_V2.1_盖章版.pdf', name: '人保e采二期技术开发合同_V2.1_盖章版.pdf', size: '9.3 MB', updatedAt: shiftLocalYmd(today, -175), ext: 'pdf', status: 'ok', acceptanceCode: '', linkedItems: ['WI-001', 'WI-009'], preview: '【合同主文】合同总额 ¥2,860,000.00，分三期支付（30% / 35% / 35%），含第4.3条外部比价数据接入规范。' },
    { id: 'F-009', projectId: 'P-001', folder: '04 工作记录', relativePath: '04 工作记录/试运行与初验交付/10_安装部署与信创运维手册_V2.0.pdf', name: '10_安装部署与信创运维手册_V2.0.pdf', size: '5.7 MB', updatedAt: shiftLocalYmd(today, -21), ext: 'pdf', status: 'ok', acceptanceCode: '10', linkedItems: ['WI-009'], preview: '【部署手册】覆盖麒麟V10 + 达梦DM8 + 东方通中间件完整部署拓扑与回滚步骤。' },
    { id: 'F-010', projectId: 'P-001', folder: '04 工作记录', relativePath: '04 工作记录/试运行与初验交付/13_试运行计划与保障方案_已审批.docx', name: '13_试运行计划与保障方案_已审批.docx', size: '2.9 MB', updatedAt: fourteenDaysAgo, ext: 'docx', status: 'ok', acceptanceCode: '13', linkedItems: ['WI-009'], preview: '【试运行计划】试运行周期 21 天，7×12 现场值守响应机制。' },
    { id: 'F-011', projectId: 'P-001', folder: '99-未归档', relativePath: '数聚通_补充报价单_微信接收.pdf', name: '数聚通_补充报价单_微信接收.pdf', size: '1.1 MB', updatedAt: fourDaysAgo, ext: 'pdf', status: 'ok', acceptanceCode: '', linkedItems: [], preview: '【暂存待归档】从微信拖入的第四家比价服务商报价单，可归档至「01 采购流程及文件」或「04 工作记录」并关联 WI-001。' },
    { id: 'F-012', projectId: 'P-001', folder: '99-未归档', relativePath: '临时_二期付款开票信息核对截图.png', name: '临时_二期付款开票信息核对截图.png', size: '680 KB', updatedAt: overdueDate, ext: 'png', status: 'missing', acceptanceCode: '', linkedItems: [], expectedPath: '99-未归档/临时_二期付款开票信息核对截图.png', detectedCandidate: '02 合同材料/二期付款开票信息核对.png', preview: '检测到文件已移动至 02 合同材料 目录，可一键同步更新路径映射。' },
  ];

  const contracts: Contract[] = [
    {
      id: 'CT-001', projectId: 'P-001', direction: 'receivable', code: 'HT-2026-ECAI-002', version: 'V2.1',
      name: '人保 e采商城二期研发与集成技术服务合同', vendor: '人保电商公司 (甲方)',
      totalAmount: 2860000, paidAmount: 858000, signDate: shiftLocalYmd(today, -175),
      modules: [
        { id: 'MOD-001', contractId: 'CT-001', parentId: null, code: '01', name: '商品管理', scope: 'in', description: '商城商品体系标准化与价格监控核心能力', sortOrder: 1 },
        { id: 'MOD-001-01', contractId: 'CT-001', parentId: 'MOD-001', code: '01.01', name: '商品标准化', scope: 'in', description: '商品类目国标编码与主数据映射', sortOrder: 1 },
        { id: 'MOD-001-02', contractId: 'CT-001', parentId: 'MOD-001', code: '01.02', name: '商品价格监控', scope: 'in', description: '外部比价数据源接入与价格波动监控', sortOrder: 2 },
        { id: 'MOD-002', contractId: 'CT-001', parentId: null, code: '02', name: '订单管理', scope: 'in', description: '全渠道采购订单流转、拆单与售后链路', sortOrder: 2 },
        { id: 'MOD-002-01', contractId: 'CT-001', parentId: 'MOD-002', code: '02.01', name: '订单履约与对账中心', scope: 'in', sortOrder: 1 },
        { id: 'MOD-003', contractId: 'CT-001', parentId: null, code: '03', name: '消费帮扶', scope: 'in', description: '县域助农专区运营、选品与专项结算支持', sortOrder: 3 },
        { id: 'MOD-003-01', contractId: 'CT-001', parentId: 'MOD-003', code: '03.01', name: '助农选品与专项结算', scope: 'in', sortOrder: 1 },
        { id: 'MOD-004', contractId: 'CT-001', parentId: null, code: '04', name: '试运行与初验交付', scope: 'in', sortOrder: 4 },
        { id: 'MOD-005', contractId: 'CT-001', parentId: null, code: '05', name: '协议员工惠采扩展（合同外增补）', scope: 'out', description: '客户口头新增需求，当前不在主合同交付范围内', sortOrder: 5 },
      ],
      clauses: [
        { no: '第4.3条', title: '外部商品数据接口与比价服务', linkedItemIds: ['WI-001'] },
        { no: '第7.2条', title: '初验交付物清单与二期款触发条件', linkedItemIds: ['WI-009'] },
      ],
      installments: [
        {
          id: 'INS-1', name: '第一期 · 合同首付款 (30%)', amount: 858000, status: '已到账',
          conditions: [
            { text: '双方法定代表人或授权代表签署盖章正式合同', met: true },
            { text: '项目启动会召开并确认《项目章程》', met: true },
          ],
          applyMaterials: [
            { name: '盖章版正式合同扫描件.pdf', ready: true },
            { name: '首付款请款函与增值税专票（6%）', ready: true },
          ],
          payments: [{ date: shiftLocalYmd(today, -165), amount: 858000, channel: '对公银行转账', note: '人保电商基本户全额支付' }],
          receipts: [{ name: '工行电子回单_85.8万.pdf', verified: true, remaining: 0 }],
        },
        {
          id: 'INS-2', name: '第二期 · 系统初验款 (35%)', amount: 1001000, status: '准备申请中',
          conditions: [
            { text: '完成全部功能研发与第三方安全漏洞复测通过', met: true },
            { text: '齐套提交 17 类初验材料并签署《初验合格单》', met: false },
          ],
          applyMaterials: [
            { name: '人保e采二期初验合格单（待甲方签字）', ready: false },
            { name: '软件测试报告终版（赵静整理中）', ready: false },
            { name: '二期付款申请表及开票信息核对单', ready: true },
          ],
          payments: [],
          receipts: [{ name: '尚未收到银行回单（待初验签字后开票请款）', verified: false, remaining: 1001000 }],
        },
        {
          id: 'INS-3', name: '第三期 · 终验及质保尾款 (35%)', amount: 1001000, status: '未触发',
          conditions: [
            { text: '系统稳定试运行满 30 天无 P0/P1 故障', met: false },
            { text: '签署《项目终验报告》并完成运维移交', met: false },
          ],
          applyMaterials: [{ name: '试运行总结报告与项目终验报告', ready: false }],
          payments: [],
          receipts: [{ name: '待终验节点触发', verified: false, remaining: 1001000 }],
        },
      ],
    },
    {
      id: 'CT-002', projectId: 'P-002', direction: 'receivable', code: 'HT-2026-UUC-019', version: 'V1.0',
      name: '集团统一用户中心 SSO 架构改造合同', vendor: '集团科技部 (甲方)',
      totalAmount: 1450000, paidAmount: 580000, signDate: shiftLocalYmd(today, -145),
      modules: [
        { id: 'MOD-006', contractId: 'CT-002', parentId: null, code: '01', name: '统一认证与 SSO 网关', scope: 'in', sortOrder: 1 },
        { id: 'MOD-006-01', contractId: 'CT-002', parentId: 'MOD-006', code: '01.01', name: '跨域 Cookie 与信创浏览器兼容', scope: 'in', sortOrder: 1 },
      ],
      clauses: [{ no: '第3.2条', title: '存量业务系统平滑迁移与单点登录兼容', linkedItemIds: ['WI-003'] }],
      installments: [
        {
          id: 'INS-4', name: '第一期 · 架构评审通过款 (40%)', amount: 580000, status: '已到账',
          conditions: [{ text: '概要设计与安全架构评审签字通过', met: true }],
          applyMaterials: [{ name: '架构评审纪要签字扫描件.pdf', ready: true }],
          payments: [{ date: shiftLocalYmd(today, -120), amount: 580000, channel: '对公银行转账', note: '一期全额到账' }],
          receipts: [{ name: '建行回单_58万.pdf', verified: true, remaining: 0 }],
        },
        {
          id: 'INS-5', name: '第二期 · 灰度上线验收款 (60%)', amount: 870000, status: '未触发',
          conditions: [{ text: '全量业务系统完成 SSO 切流并稳定运行 15 天', met: false }],
          applyMaterials: [{ name: '灰度切流验证报告', ready: false }],
          payments: [],
          receipts: [{ name: '待灰度上线验收完成后请款', verified: false, remaining: 870000 }],
        },
      ],
    },
  ];

  const worklogs: Worklog[] = [
    { id: 'WL-1', date: overdueDate, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-009', contractId: 'CT-001', contractModuleId: 'MOD-004', contractScope: 'in', hours: 3.0, workCategory: '测试验收', entryType: 'actual', note: '盘点 17 类软件验收文档，核对初验材料缺口并协调赵静补齐测试报告终版。' },
    { id: 'WL-2', date: overdueDate, personId: 'U-ME', projectId: 'P-002', itemId: 'WI-003', contractId: 'CT-002', contractModuleId: 'MOD-006-01', contractScope: 'in', hours: 2.0, workCategory: '会议协调', entryType: 'actual', note: '协调安全部黄涛与陈志远对齐旧版浏览器 Cookie 跨域白名单审批路径。' },
    { id: 'WL-3', date: overdueDate, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-016', attributionMode: 'unassigned', contractScope: 'out', hours: 1.5, workCategory: '项目管理', entryType: 'actual', note: '临时项目协调：与甲方刘处长电话沟通下季度运营汇报提纲和议程。' },
    { id: 'WL-4', date: fourDaysAgo, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', contractId: 'CT-001', contractModuleId: 'MOD-001-02', contractScope: 'in', hours: 3.5, workCategory: '需求沟通', entryType: 'actual', note: '复核外部数据采购三家服务商报价表，明确补充比价命中率指标。' },
    { id: 'WL-5', date: fourDaysAgo, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-006', contractId: 'CT-001', contractModuleId: 'MOD-003', contractScope: 'in', hours: 2.5, workCategory: '项目管理', entryType: 'actual', note: '统筹消费帮扶复盘专项整体框架，拆分选品及定价与结算专题。' },
    { id: 'WL-6', date: fourDaysAgo, personId: 'U-01', projectId: 'P-001', itemId: 'WI-001', contractId: 'CT-001', contractModuleId: 'MOD-001-02', contractScope: 'in', hours: 6.0, workCategory: '需求沟通', entryType: 'actual', note: '对接第四家比价服务商数聚通，收集接口文档与补充报价。' },
    { id: 'WL-7', date: fourDaysAgo, personId: 'U-03', projectId: 'P-001', itemId: 'WI-014', contractId: 'CT-001', contractModuleId: 'MOD-003-01', contractScope: 'in', hours: 5.5, workCategory: '方案设计', entryType: 'actual', note: '核对帮扶县域农副产品 SKU 毛利与定价区间统计表。' },
    { id: 'WL-8', date: fourDaysAgo, personId: 'U-13', projectId: 'P-004', itemId: 'WI-007', attributionMode: 'unassigned', contractScope: 'out', hours: 7.0, workCategory: '测试验收', entryType: 'actual', note: '完成达梦 DM8 主备集群 5000 TPS 故障切换压测，实测 RTO 14.2s。' },
    { id: 'WL-9', date: fiveDaysAgo, personId: 'U-02', projectId: 'P-002', itemId: 'WI-003', contractId: 'CT-002', contractModuleId: 'MOD-006-01', contractScope: 'in', hours: 8.0, workCategory: '开发实现', entryType: 'actual', note: '排查信创浏览器 SSO 切流 Cookie 丢失根因并提交安全白名单申请。' },
    { id: 'WL-10', date: today, personId: 'U-01', projectId: 'P-001', itemId: 'WI-011', contractId: 'CT-001', contractModuleId: 'MOD-001-01', contractScope: 'in', hours: 4.0, workCategory: '方案设计', entryType: 'actual', note: '完成商品标准化类目国标编码映射表初版核验。' },
    { id: 'WL-11', date: today, personId: 'U-11', projectId: 'P-001', itemId: 'WI-015', contractId: 'CT-001', contractModuleId: 'MOD-003-01', contractScope: 'in', hours: 3.0, workCategory: '项目管理', entryType: 'actual', note: '梳理各省分公司消费帮扶对账口径与开票结算清单。' },
    { id: 'WL-12', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-016', attributionMode: 'unassigned', contractScope: 'out', hours: 1.5, workCategory: '项目管理', entryType: 'actual', note: '整理合同外临时交办的下季度运营汇报提纲。' },
    { id: 'WL-13', sampleFixtureKey: 'recurring-analysis-actual-v1', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-018', recurringOccurrenceDate: previousThursday, attributionMode: 'inherit', hours: 1.5, workCategory: '方案设计', entryType: 'actual', syncToItemProgress: true, note: '复核上期商品标准化数据并登记工作记录。' },
    { id: 'WL-14', sampleFixtureKey: 'recurring-risk-planned-v1', date: sampleFriday, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-019', recurringOccurrenceDate: sampleFriday, attributionMode: 'inherit', hours: 1, workCategory: '项目管理', entryType: 'planned', syncToItemProgress: false, note: '计划为本期项目风险回顾预留时间。' },
  ];

  const snapEntries = [
    {
      worklogId: 'WL-1',
      date: lastWeekRange.end,
      personId: 'U-ME',
      personName: '我自己 (秦经理)',
      projectId: 'P-001',
      projectName: '人保 e采商城二期',
      itemId: 'WI-009',
      itemTitle: '人保 e采二期初验17类文档自查与签字材料准备',
      hours: 3.0,
      workCategory: '测试验收',
      entryType: 'actual' as const,
      note: '盘点 17 类软件验收文档并协调补充测试报告终版。',
    },
    {
      worklogId: 'WL-6',
      date: lastWeekRange.start,
      personId: 'U-01',
      personName: '李薇',
      projectId: 'P-001',
      projectName: '人保 e采商城二期',
      itemId: 'WI-001',
      itemTitle: '外部数据采购（商品标准化与价格监控服务商调研）',
      hours: 6.0,
      workCategory: '需求沟通',
      entryType: 'actual' as const,
      note: '对接第四家比价服务商数聚通，收集接口文档与补充报价。',
    },
    {
      worklogId: 'WL-9',
      date: shiftLocalYmd(lastWeekRange.start, 2),
      personId: 'U-02',
      personName: '陈志远',
      projectId: 'P-002',
      projectName: '统一用户中心改造',
      itemId: 'WI-003',
      itemTitle: '跨系统 SSO 灰度切流后旧版 Cookie 兼容异常',
      hours: 8.0,
      workCategory: '开发实现',
      entryType: 'actual' as const,
      note: '排查信创浏览器 SSO 切流 Cookie 丢失根因并提交安全白名单申请。',
    },
  ];
  const snapSummary = '上周重点推进人保e采二期试运行与初验自查、外部价格监控服务商比选，以及统一用户中心 SSO 灰度联调问题排查。';

  const reportSnapshots: ReportSnapshot[] = [
    {
      id: 'SNAP-SAMPLE-W1',
      kind: 'weekly',
      period: `上周 (${lastWeekRange.start.slice(5).replace('-', '/')} - ${lastWeekRange.end.slice(5).replace('-', '/')})`,
      createdAt: `${lastWeekRange.end} 18:10`,
      totalHours: 17,
      totalDays: 2.13,
      hoursPerDay: 8,
      summary: snapSummary,
      markdown: `# 上周工作投入周报（示例快照）\n\n- 实际投入：**17.0h**（2.13 人天）\n- 涉及项目：人保 e采商城二期、统一用户中心改造\n- 重点推进：WI-001 外部比价服务商对接、WI-009 初验 17 类材料自查、WI-003 SSO 跨域白名单审批`,
      entries: snapEntries,
      referenceIds: {
        projectIds: ['P-001', 'P-002'],
        personIds: ['U-ME', 'U-01', 'U-02'],
        itemIds: ['WI-009', 'WI-001', 'WI-003'],
        milestoneIds: ['MS-004'],
        riskIds: ['RSK-001'],
      },
      reportKind: 'weekly',
      reportTitle: '上周重点项目投入与风险周报（示例）',
      reportProjectId: '',
      reportTags: ['周报', '示例快照'],
      reportContentHtml: `<p>${snapSummary}</p><ul><li>人保 e采商城二期：完成 17 类初验材料缺口盘点与第四家外部比价服务商对接。</li><li>统一用户中心改造：提交信创浏览器跨域白名单审批并保留 5 分钟回切预案。</li></ul>`,
    },
  ];

  const notes: FreeNote[] = [
    {
      id: 'NOTE-001',
      title: '人保 e采二期初验材料收口备忘',
      projectId: 'P-001',
      linkedMeetingIds: ['MTG-001'],
      tags: ['初验', '收口核对'],
      contentHtml: '<p>二期初验 35% 付款条件卡点同步：</p><ul><li>请 <span class="pm-mention" data-person-id="U-01">@李薇(U-01)</span> 本周内补齐外部比价服务商第四家报价命中率对比。</li><li>请 <span class="pm-mention" data-person-id="U-05">@赵静(U-05)</span> 在 04 工作记录目录确认《软件测试报告终版》签字版。</li></ul>',
      pinned: false,
      createdAt: `${twoDaysAgo} 16:20`,
      updatedAt: `${yesterday} 10:15`,
    },
    {
      id: 'NOTE-002',
      title: '多项目周度汇报与跨部门协调模板',
      projectId: '',
      tags: ['跨项目', '汇报模板'],
      contentHtml: '<p>每周汇报统一围绕三个口径整理：<strong>合同内推进</strong>、<strong>合同外临时交办</strong>、<strong>阻塞风险与需领导拍板项</strong>，工时与人天直接从冻结快照引用。</p>',
      pinned: true,
      createdAt: `${sixDaysAgo} 09:30`,
      updatedAt: `${fourDaysAgo} 18:05`,
    },
  ];

  const milestones: Milestone[] = [
    {
      id: 'MS-001',
      projectId: 'P-001',
      phase: '需求与设计',
      title: '二期核心需求与外部比价方案终审',
      targetDate: shiftLocalYmd(today, -50),
      completedDate: shiftLocalYmd(today, -52),
      status: '已完成',
      ownerId: 'U-ME',
      deliverables: '需求规格说明书、比价服务商评估报告',
      note: '甲方业务处室已签字确认',
    },
    {
      id: 'MS-002',
      projectId: 'P-001',
      phase: '试运行与验收',
      title: '17 类软件验收材料齐套并完成初验评审',
      targetDate: plusNineDays,
      status: '进行中',
      ownerId: 'U-ME',
      deliverables: '初验报告、测试报告终版、试运行问题汇总',
      note: '关联二期 35% 回款触发条件',
    },
    {
      id: 'MS-003',
      projectId: 'P-002',
      phase: '灰度上线',
      title: '全量业务系统 SSO 单点登录灰度切流',
      targetDate: plusSixteenDays,
      status: '已延期',
      ownerId: 'U-02',
      deliverables: '灰度切流验证报告、安全白名单审批单',
      note: '受旧版浏览器 Cookie 策略阻塞，已提报风险 RSK-001',
    },
    {
      id: 'MS-004', sampleFixtureKey: 'price-trial-v1', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-001-02',
      phase: '试运行', title: '价格监控功能试运行', targetDate: shiftLocalYmd(today, -7),
      completedDate: shiftLocalYmd(today, -7), status: '已完成', ownerId: 'U-01',
      deliverables: '试运行记录', note: '示例功能模块节点',
    },
    {
      id: 'MS-005', sampleFixtureKey: 'price-launch-v1', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-001-02',
      phase: '上线', title: '价格监控功能上线', targetDate: shiftLocalYmd(today, 3),
      status: '未开始', ownerId: 'U-04', deliverables: '上线确认单', note: '示例功能模块节点',
    },
    {
      id: 'MS-006', sampleFixtureKey: 'price-acceptance-v1', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-001-02',
      phase: '验收', title: '价格监控功能验收', targetDate: shiftLocalYmd(today, 14),
      status: '未开始', ownerId: 'U-05', deliverables: '功能验收记录', note: '示例功能模块节点',
    },
    {
      id: 'MS-007', sampleFixtureKey: 'agriculture-trial-v1', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-003-01',
      phase: '试运行', title: '助农选品与结算试运行', targetDate: shiftLocalYmd(today, -4),
      completedDate: shiftLocalYmd(today, -4), status: '已完成', ownerId: 'U-03',
      deliverables: '试运行记录', note: '示例功能模块节点',
    },
    {
      id: 'MS-008', sampleFixtureKey: 'agriculture-launch-v1', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-003-01',
      phase: '上线', title: '助农选品与结算上线', targetDate: shiftLocalYmd(today, 8),
      status: '未开始', ownerId: 'U-04', deliverables: '上线确认单', note: '示例功能模块节点',
    },
    {
      id: 'MS-009', sampleFixtureKey: 'agriculture-acceptance-v1', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-003-01',
      phase: '验收', title: '助农选品与结算验收', targetDate: shiftLocalYmd(today, 18),
      status: '未开始', ownerId: 'U-05', deliverables: '功能验收记录', note: '示例功能模块节点',
    },
  ];

  const risks: RiskItem[] = [
    {
      id: 'RSK-001',
      projectId: 'P-002',
      kind: '风险',
      title: '信创浏览器 Cookie 跨域策略导致 SSO 灰度切流存在延期风险',
      level: '高',
      probability: '高',
      status: '应对中',
      ownerId: 'U-02',
      linkedItemId: 'WI-003',
      mitigation: '已向信息安全部提交跨域白名单审批，同步准备前端令牌兜底方案。',
      dueDate: nextWeekDay,
      createdAt: shiftLocalYmd(today, -8),
      updatedAt: overdueDate,
    },
    {
      id: 'RSK-002',
      projectId: 'P-001',
      kind: '问题',
      title: '外部价格监控服务商第四家报价延迟，影响采购上会节奏',
      level: '中',
      probability: '中',
      status: '开放',
      ownerId: 'U-01',
      linkedItemId: 'WI-001',
      mitigation: `要求李薇在 ${md(thisWeekDate)} 前催齐数聚通盖章报价与命中率指标。`,
      dueDate: today,
      createdAt: sixDaysAgo,
      updatedAt: fourDaysAgo,
    },
    {
      id: 'RSK-003',
      projectId: 'P-001',
      kind: '决策',
      title: '正式终止「积分兑换虚拟卡券」需求，避免合规与财务核算风险',
      level: '低',
      probability: '低',
      status: '已关闭',
      ownerId: 'U-ME',
      linkedItemId: 'WI-008',
      mitigation: '已在周例会同步甲方刘处长并在事项台账归档终止原因。',
      dueDate: tenDaysAgo,
      createdAt: fourteenDaysAgo,
      updatedAt: shiftLocalYmd(today, -9),
    },
  ];

  const mentionTodos: MentionTodo[] = [
    {
      id: 'MTD-001',
      personId: 'U-01',
      projectId: 'P-001',
      sourceKind: 'item_body',
      sourceRefId: 'WI-011',
      targetItemId: 'WI-011',
      text: '完成商品类目国标编码映射表核验：请 @李薇 核对电商类目口径，请 @郭明 同步主数据映射脚本，并请 @刘处长 确认最终标准分类表。',
      dueDate: today,
      status: 'done',
      createdAt: today,
      completedAt: today,
    },
    {
      id: 'MTD-002',
      personId: 'U-10',
      projectId: 'P-001',
      sourceKind: 'item_body',
      sourceRefId: 'WI-011',
      targetItemId: 'WI-011',
      text: '完成商品类目国标编码映射表核验：请 @李薇 核对电商类目口径，请 @郭明 同步主数据映射脚本，并请 @刘处长 确认最终标准分类表。',
      dueDate: today,
      status: 'pending',
      createdAt: today,
    },
    {
      id: 'MTD-003',
      personId: 'U-09',
      projectId: 'P-001',
      sourceKind: 'item_body',
      sourceRefId: 'WI-011',
      targetItemId: 'WI-011',
      text: '完成商品类目国标编码映射表核验：请 @李薇 核对电商类目口径，请 @郭明 同步主数据映射脚本，并请 @刘处长 确认最终标准分类表。',
      dueDate: today,
      status: 'pending',
      createdAt: today,
    },
    {
      id: 'MTD-004',
      personId: 'U-11',
      projectId: 'P-001',
      sourceKind: 'meeting',
      sourceRefId: 'MC-3',
      meetingId: 'MTG-001',
      text: '提前核对二期初验付款申请包与发票开具抬头清单 @徐菲',
      status: 'pending',
      createdAt: sixDaysAgo,
    },
    {
      id: 'MTD-005',
      personId: 'U-01',
      projectId: 'P-001',
      sourceKind: 'note',
      sourceRefId: 'NOTE-001',
      text: '人保 e采二期初验材料收口备忘：请 @李薇 本周内补齐外部比价服务商第四家报价命中率对比。',
      status: 'pending',
      createdAt: twoDaysAgo,
    },
    {
      id: 'MTD-006',
      personId: 'U-05',
      projectId: 'P-001',
      sourceKind: 'note',
      sourceRefId: 'NOTE-001',
      text: '人保 e采二期初验材料收口备忘：请 @赵静 在 04 工作记录目录确认《软件测试报告终版》签字版。',
      status: 'pending',
      createdAt: twoDaysAgo,
    },
  ];

  // Keep project.usedDays aligned with actual logged hours for seeded projects.
  const actualHoursByProject = new Map<string, number>();
  for (const wl of worklogs) {
    if (wl.entryType === 'planned' || wl.entryType === 'prefill' || wl.hours === null || !wl.projectId) continue;
    actualHoursByProject.set(wl.projectId, (actualHoursByProject.get(wl.projectId) ?? 0) + wl.hours);
  }
  for (const proj of projects) {
    const hrs = actualHoursByProject.get(proj.id);
    if (hrs !== undefined) proj.usedDays = Number((hrs / 8).toFixed(2));
  }

  const itemById = new Map<string, WorkItem>(workItems.map((w) => [w.id, w]));
  for (const w of workItems) {
    w.expectedFolderPath = computeExpectedWorkItemRelativeDir(w, itemById, contracts);
  }

  return {
    projects,
    people,
    workItems,
    signals,
    meetings,
    files,
    contracts,
    worklogs,
    reportSnapshots,
    notifications: [],
    notes,
    milestones,
    risks,
    mentionTodos,
    workspaceConfig: createDefaultWorkspaceConfig(),
    theme: 'light',
    tabs: [
      { id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#0F766E' },
      { id: 'T-2', route: 'items', projectId: 'P-001', label: '人保 e采商城二期 · 事项', color: '#0F766E' },
    ],
    activeTabId: 'T-1',
  };
}
