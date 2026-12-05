import type {
  AcceptanceTemplateItem,
  Contract,
  LocalFileRef,
  Meeting,
  Person,
  PersistedWorkspaceData,
  Project,
  ProjectHealth,
  ProjectRole,
  ReportSnapshot,
  SignalCapture,
  StatusMeta,
  WorkItem,
  Worklog,
} from '@/types/pmbook';

export const PM_TODAY = new Date().toISOString().slice(0, 10);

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
  '01-前期对接',
  '02-采购与立项',
  '03-合同与付款',
  '04-项目档案',
  '05-人员协作',
  '06-事项资料',
  '07-会议记录',
  '08-研发与交付',
  '09-运营与运维',
  '10-汇报与沟通',
  '11-验收与移交',
  '12-结项归档',
  '99-未归档',
];

export const PM_ACCEPTANCE_CHECKLIST: AcceptanceTemplateItem[] = [
  { code: '01', name: '项目章程', folder: '04-项目档案', required: true },
  { code: '02', name: '工作说明书 (SOW)', folder: '04-项目档案', required: true },
  { code: '03', name: '需求规格说明书', folder: '04-项目档案', required: true },
  { code: '04', name: '概要设计说明书', folder: '04-项目档案', required: true },
  { code: '05', name: '详细设计说明书', folder: '04-项目档案', required: false },
  { code: '06', name: '源代码清单', folder: '08-研发与交付', required: true },
  { code: '07', name: '测试计划', folder: '08-研发与交付', required: true },
  { code: '08', name: '测试用例集', folder: '08-研发与交付', required: true },
  { code: '09', name: '软件测试报告', folder: '08-研发与交付', required: true },
  { code: '10', name: '安装部署手册', folder: '08-研发与交付', required: true },
  { code: '11', name: '系统运维手册', folder: '08-研发与交付', required: true },
  { code: '12', name: '用户使用手册', folder: '08-研发与交付', required: true },
  { code: '13', name: '试运行计划', folder: '11-验收与移交', required: true },
  { code: '14', name: '试运行方案', folder: '11-验收与移交', required: false },
  { code: '15', name: '试运行问题汇总', folder: '11-验收与移交', required: true },
  { code: '16', name: '试运行总结报告', folder: '11-验收与移交', required: true },
  { code: '17', name: '项目终验报告', folder: '11-验收与移交', required: true },
];

export function createSeedWorkspace(): PersistedWorkspaceData {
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

  const coreProjects: Project[] = [
    {
      id: 'P-001', code: 'PICC-ECAI-2', name: '人保 e采商城二期', client: '人保电商公司',
      myRole: '项目经理', phase: '研发与试运行', progress: 78, health: '关注', pinned: true,
      color: '#0F766E', rootPath: 'D:\\7_Job\\01_人保e采商城二期', budgetDays: 420, usedDays: 322,
      nextMilestone: '12-18 外部采购立项 & 初验材料补齐',
      members: [
        { personId: 'U-ME', role: '项目经理', since: '2026-01-10' },
        { personId: 'U-01', role: '需求/专项分析', since: '2026-01-15' },
        { personId: 'U-03', role: '数据分析', since: '2026-02-01' },
        { personId: 'U-04', role: '前端主程', since: '2026-01-15' },
        { personId: 'U-05', role: '测试验收', since: '2026-03-01' },
        { personId: 'U-06', role: '现场运维', since: '2026-02-15' },
        { personId: 'U-09', role: '甲方业务负责人', since: '2026-01-10' },
        { personId: 'U-11', role: '商务回款对接', since: '2026-01-10' },
      ],
    },
    {
      id: 'P-002', code: 'UUC-2026', name: '统一用户中心改造', client: '集团科技部',
      myRole: '主管', phase: '架构联调', progress: 64, health: '风险', pinned: true,
      color: '#4338CA', rootPath: 'D:\\7_Job\\02_统一用户中心改造', budgetDays: 260, usedDays: 194,
      nextMilestone: '12-12 跨系统 SSO 灰度切流',
      members: [
        { personId: 'U-ME', role: '分管主管', since: '2026-03-01' },
        { personId: 'U-02', role: '主架构师', since: '2026-03-01' },
        { personId: 'U-04', role: '登录页联调', since: '2026-04-10' },
        { personId: 'U-12', role: '安全审计', since: '2026-03-20' },
        { personId: 'U-08', role: '集团决策人', since: '2026-03-01' },
      ],
    },
    {
      id: 'P-003', code: 'DATA-GOV', name: '集团数据治理平台', client: '集团数据中心',
      myRole: '项目参与者', phase: '主数据建模', progress: 48, health: '关注', pinned: true,
      color: '#0369A1', rootPath: 'D:\\7_Job\\03_集团数据治理平台', budgetDays: 350, usedDays: 171,
      nextMilestone: '12-22 物资商品标准编码落地',
      members: [
        { personId: 'U-ME', role: '方案协调/执行', since: '2026-05-01' },
        { personId: 'U-10', role: '主数据开发', since: '2026-05-01' },
        { personId: 'U-01', role: '电商口径对齐', since: '2026-06-01' },
        { personId: 'U-03', role: '指标校验', since: '2026-06-15' },
      ],
    },
    {
      id: 'P-004', code: 'XC-DB-26', name: '信创基础平台国产替代', client: '集团基础架构',
      myRole: '项目负责人', phase: '压测验证', progress: 84, health: '正常', pinned: true,
      color: '#B45309', rootPath: 'D:\\7_Job\\04_信创基础平台替代', budgetDays: 180, usedDays: 151,
      nextMilestone: '12-15 达梦集群切换演练报告',
      members: [
        { personId: 'U-ME', role: '项目负责人', since: '2026-02-20' },
        { personId: 'U-13', role: '信创DBA', since: '2026-02-20' },
        { personId: 'U-02', role: '中间件改造', since: '2026-03-10' },
        { personId: 'U-05', role: '兼容性测试', since: '2026-04-01' },
      ],
    },
    {
      id: 'P-005', code: 'RISK-AUD', name: '智能审计与采购风控系统', client: '内审合规部',
      myRole: '技术顾问', phase: '规则评审', progress: 71, health: '正常', pinned: false,
      color: '#B91C1C', rootPath: 'D:\\7_Job\\05_智能审计风控', budgetDays: 210, usedDays: 145,
      nextMilestone: '12-20 风控模型二轮评审',
      members: [
        { personId: 'U-ME', role: '技术顾问', since: '2026-04-12' },
        { personId: 'U-03', role: '风控规则分析', since: '2026-04-15' },
        { personId: 'U-12', role: '合规审查', since: '2026-05-01' },
      ],
    },
    {
      id: 'P-006', code: 'EZB-OPS', name: '易招标采购平台年度运维', client: '采购中心',
      myRole: '项目经理', phase: '持续运营', progress: 92, health: '正常', pinned: false,
      color: '#0D9488', rootPath: 'D:\\7_Job\\06_易招标年度运维', budgetDays: 300, usedDays: 276,
      nextMilestone: '12-30 年度运维服务终验',
      members: [
        { personId: 'U-ME', role: '项目经理', since: '2026-01-01' },
        { personId: 'U-06', role: '日常运维', since: '2026-01-01' },
        { personId: 'U-11', role: '季度结算', since: '2026-01-01' },
      ],
    },
    {
      id: 'P-007', code: 'SUP-EVAL', name: '供应商履约数字化考核系统', client: '采购管理部',
      myRole: '项目参与者', phase: '试运行', progress: 88, health: '正常', pinned: false,
      color: '#15803D', rootPath: 'D:\\7_Job\\07_供应商数字化考核', budgetDays: 140, usedDays: 121,
      nextMilestone: '12-16 季度打分试运行',
      members: [
        { personId: 'U-ME', role: '需求评审参与', since: '2026-06-01' },
        { personId: 'U-07', role: '产品主责', since: '2026-06-01' },
        { personId: 'U-01', role: '指标规则', since: '2026-06-15' },
      ],
    },
    {
      id: 'P-008', code: 'HELP-BUY', name: '消费帮扶助农专区运营专项', client: '工会与电商部',
      myRole: '项目经理', phase: '复盘优化', progress: 69, health: '关注', pinned: false,
      color: '#059669', rootPath: 'D:\\7_Job\\08_消费帮扶专项', budgetDays: 95, usedDays: 69,
      nextMilestone: '12-10 提交县域助农复盘PPT',
      members: [
        { personId: 'U-ME', role: '项目经理', since: '2026-08-01' },
        { personId: 'U-03', role: '销量统计复盘', since: '2026-08-05' },
        { personId: 'U-07', role: '活动页策划', since: '2026-08-10' },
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
      rootPath: `D:\\7_Job\\${String(idx + 9).padStart(2, '0')}_${t[0]}`,
      budgetDays: budget,
      usedDays: Math.round((budget * prog) / 100),
      nextMilestone: `12-${String(10 + (idx % 19)).padStart(2, '0')} 阶段检查点`,
      members: [
        { personId: 'U-ME', role: t[2], since: '2026-04-01' },
        { personId: memberPool[idx % memberPool.length], role: '核心执行', since: '2026-04-10' },
        { personId: memberPool[(idx + 3) % memberPool.length], role: '协同支持', since: '2026-05-01' },
      ],
    };
  });

  const projects = [...coreProjects, ...extraProjects];

  const workItems: WorkItem[] = [
    {
      id: 'WI-001', projectId: 'P-001', relatedProjectIds: ['P-003'],
      type: '专项', title: '外部数据采购（商品标准化与价格监控服务商调研）',
      status: '进行中', priority: '高', ownerId: 'U-01',
      raisedAt: '2026-07-14', raisedPrecision: 'day',
      plannedAt: '2026-12-20', lastMovedAt: '2026-12-05', nextFollowUpAt: '2026-12-08',
      contractRef: { contractId: 'CT-001', version: 'V2.1', clause: '第4.3条 外部商品数据接口与比价服务' },
      summary: '跨季度长期专项：7月起由甲方提出，经历两轮方案收敛，当前需补齐2家外部价格监控供应商比选报价后提交采购立项。',
      sources: [
        { type: '会议原文', refId: 'MTG-001', label: '外部数据采购专题会 · 12-03', quote: '刘处长：价格监控要再补充两家服务商比选，重点看数据更新频率与SKU覆盖率。' },
        { type: '合同条款', refId: 'CT-001', label: '人保e采二期主合同 V2.1 · 第4.3条', quote: '乙方应协助完成外部比价数据源接入规范与评估报告。' },
        { type: '本地文件', refId: 'F-004', label: '06-事项资料/外部数据采购_服务商需求与报价对比_v2.xlsx', quote: '已汇总首批3家服务商接口参数与年费区间。' },
      ],
      actions: [
        { id: 'A-1', title: '确认外部数据采购SKU范围与更新频次', ownerId: 'U-01', done: true },
        { id: 'A-2', title: '补充两家商品价格监控服务商比选报价', ownerId: 'U-01', done: false },
        { id: 'A-3', title: '完成预算测算并提交采购立项材料', ownerId: 'U-ME', done: false },
      ],
      activities: [
        { date: '2026-12-05', actor: '我自己 (秦经理)', kind: 'progress', text: '复核了李薇整理的三家比选表，要求补充京东/苏宁同款比价命中率指标。' },
        { date: '2026-12-03', actor: '会议行动确认', kind: 'meeting', text: '关联《外部数据采购专题会》纪要，明确下周二前完成补充报价。' },
        { date: '2026-09-18', actor: '李薇', kind: 'progress', text: '完成初版业务需求与技术接入方案，转入商务报价阶段。' },
        { date: '2026-07-14', actor: '刘处长 (甲方)', kind: 'created', text: '首次在月度例会上提出外部数据采购诉求，建立长期专项台账。' },
      ],
      fileIds: ['F-004', 'F-006'],
    },
    {
      id: 'WI-002', projectId: 'P-001', relatedProjectIds: ['P-008'],
      type: '专项', title: '商城全量 SKU 销售情况动态分析模型',
      status: '待反馈', priority: '中', ownerId: 'U-03',
      raisedAt: '2026-08-10', raisedPrecision: 'day',
      plannedAt: '', lastMovedAt: '2026-11-22', nextFollowUpAt: '2026-12-07',
      contractRef: null,
      summary: '非合同内专项分析，已输出首版全量 SKU 动销率与毛利分层报表，正等待甲方业务处室确认统计口径。',
      sources: [
        { type: '客户反馈', refId: '', label: '刘处长微信沟通 · 2026-08', quote: '希望能按月看商城全量SKU的动销和滞销分布。' },
        { type: '本地文件', refId: 'F-005', label: '06-事项资料/商城全量SKU销售情况动态分析_1127.xlsx', quote: '包含12万SKU分层透视结果。' },
      ],
      actions: [
        { id: 'A-4', title: '导出1-10月全量SKU动销明细', ownerId: 'U-03', done: true },
        { id: 'A-5', title: '跟进甲方确认退换货剔除口径', ownerId: 'U-ME', done: false },
      ],
      activities: [
        { date: '2026-11-22', actor: '周晓敏', kind: 'status', text: '已发送分析初稿给甲方业务处，状态转为「待反馈」。' },
        { date: '2026-08-10', actor: '我自己 (秦经理)', kind: 'created', text: '建立专项事项，明确无合同依据，归属人保e采并关联消费帮扶专区。' },
      ],
      fileIds: ['F-005'],
    },
    {
      id: 'WI-003', projectId: 'P-002', relatedProjectIds: ['P-001', 'P-004'],
      type: '问题', title: '跨系统 SSO 灰度切流后旧版 Cookie 兼容异常',
      status: '已阻塞', priority: '高', ownerId: 'U-02',
      raisedAt: '2026-11-19', raisedPrecision: 'day',
      plannedAt: '2026-12-11', lastMovedAt: '2026-12-04', nextFollowUpAt: '2026-12-06',
      contractRef: { contractId: 'CT-002', version: 'V1.0', clause: '第3.2条 存量业务系统平滑迁移与单点登录兼容' },
      summary: '影响人保e采与信创基础平台联调，需集团安全部审批放行跨域 SameSite 策略白名单。',
      sources: [
        { type: '会议原文', refId: 'MTG-002', label: '统一用户中心灰度评审会 · 12-02', quote: '陈志远提出旧版 IE/信创浏览器在切流后出现二次跳转，需黄涛协调安全策略。' },
      ],
      actions: [
        { id: 'A-6', title: '提交跨域白名单安全评估表', ownerId: 'U-02', done: true },
        { id: 'A-7', title: '协调信息安全部审批放行', ownerId: 'U-12', done: false },
      ],
      activities: [
        { date: '2026-12-04', actor: '陈志远', kind: 'status', text: '安全部尚未批复白名单，标记为「已阻塞」，请主管介入协调。' },
        { date: '2026-11-19', actor: '王昊', kind: 'created', text: '联调环境复现登录态丢失问题。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-004', projectId: 'P-001', relatedProjectIds: [],
      type: '需求', title: '协议员工惠采专区移动端免密登录方案',
      status: '已搁置', priority: '低', ownerId: 'U-07',
      raisedAt: '2026-07 (约)', raisedPrecision: 'month',
      plannedAt: '', lastMovedAt: '2026-10-12', nextFollowUpAt: '2026-12-15',
      contractRef: null,
      summary: '领导7月随口提过一次，10月因优先级调整暂缓，但并未明确取消；设定每月15日低打扰回顾。',
      sources: [
        { type: '手工记录', refId: '', label: '领导口头提及 · 2026年7月', quote: '张总在电梯里提过一句：员工惠采是不是能直接企微免密进？' },
      ],
      actions: [{ id: 'A-8', title: '输出一页纸可行性草图', ownerId: 'U-07', done: true }],
      activities: [
        { date: '2026-10-12', actor: '我自己 (秦经理)', kind: 'status', text: '当前全力保二期验收，状态改为「已搁置」，保留方案草图。' },
        { date: '2026-07-20', actor: '我自己 (秦经理)', kind: 'created', text: '由收件箱转入事项，提出日期按月份记录。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-005', projectId: 'P-003', relatedProjectIds: ['P-001'],
      type: '专项', title: '历史商品主数据编码清洗与国标映射',
      status: '待反馈', priority: '中', ownerId: 'U-10',
      raisedAt: '2026-07-05', raisedPrecision: 'day',
      plannedAt: '2026-12-22', lastMovedAt: '2026-10-28', nextFollowUpAt: '2026-12-06',
      contractRef: null,
      summary: '长期遗留事项（已存续154天），映射规则已发数据中心业务方，39天未获签字确认。',
      sources: [
        { type: '会议原文', refId: 'MTG-003', label: '主数据标准对齐会 · 10-25', quote: '郭明完成38类大类映射，待业务方确认历史脏数据兜底策略。' },
      ],
      actions: [{ id: 'A-9', title: '催办集团数据中心确认兜底规则', ownerId: 'U-ME', done: false }],
      activities: [
        { date: '2026-10-28', actor: '郭明', kind: 'progress', text: '已发邮件及钉钉确认函，等待对方回复。' },
        { date: '2026-07-05', actor: '我自己 (秦经理)', kind: 'created', text: '纳入跨项目数据治理台账。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-006', projectId: 'P-008', relatedProjectIds: ['P-001'],
      type: '专项', title: '2026 消费帮扶县域助农复盘与宣传材料编制',
      status: '进行中', priority: '高', ownerId: 'U-03',
      raisedAt: '2026-11-12', raisedPrecision: 'day',
      plannedAt: '2026-12-10', lastMovedAt: '2026-12-05', nextFollowUpAt: '2026-12-07',
      contractRef: null,
      summary: '汇总全年帮扶县域成交额、客单价及重点单品复盘，12月10日向工会与分管总汇报。',
      sources: [
        { type: '会议原文', refId: 'MTG-001', label: '外部数据采购专题会 · 12-03', quote: '顺带确认下周四前把消费帮扶复盘PPT定稿发给张总审阅。' },
      ],
      actions: [
        { id: 'A-10', title: '核对各省分公司帮扶订单汇总表', ownerId: 'U-03', done: true },
        { id: 'A-11', title: '完善县域助农案例与亮点页PPT', ownerId: 'U-07', done: false },
      ],
      activities: [{ date: '2026-12-05', actor: '周晓敏', kind: 'progress', text: '数据口径与财务核对一致，PPT完成度80%。' }],
      fileIds: ['F-007'],
    },
    {
      id: 'WI-007', projectId: 'P-004', relatedProjectIds: [],
      type: '任务', title: '达梦 DM8 主备集群故障切换压测与演练报告',
      status: '进行中', priority: '高', ownerId: 'U-13',
      raisedAt: '2026-11-01', raisedPrecision: 'day',
      plannedAt: '2026-12-15', lastMovedAt: '2026-12-05', nextFollowUpAt: '2026-12-09',
      contractRef: null,
      summary: '验证主库宕机后 30 秒内自动接管且零数据丢失，输出可签字的验收演练报告。',
      sources: [{ type: '合同条款', refId: '', label: '信创替代合同 V1.2 · 第5.1条', quote: 'RTO ≤ 30s，RPO = 0，需提供第三方或联合演练报告。' }],
      actions: [
        { id: 'A-12', title: '执行 5000 TPS 模拟断电切换', ownerId: 'U-13', done: true },
        { id: 'A-13', title: '赵静复核业务无感恢复日志并出具报告', ownerId: 'U-05', done: false },
      ],
      activities: [{ date: '2026-12-05', actor: '吴磊', kind: 'progress', text: '实测主备切换耗时 14.2s，RPO=0，正在整理演练报告附件。' }],
      fileIds: [],
    },
    {
      id: 'WI-008', projectId: 'P-001', relatedProjectIds: [],
      type: '需求', title: '商城积分兑换第三方视频会员卡券功能',
      status: '已终止', priority: '低', ownerId: 'U-07',
      raisedAt: '2026-07-10', raisedPrecision: 'day',
      plannedAt: '', lastMovedAt: '2026-11-28', nextFollowUpAt: '',
      terminationReason: '11月28日合规评估会明确：积分直兑外部虚拟卡券涉及发票税率与合规审计风险，张总决策不再实施，保留调研文档备查。',
      contractRef: null,
      summary: '7月提出、9月调研、11月底明确终止的典型长周期事项——不再进入待办队列，但完整保留决策与原因。',
      sources: [{ type: '会议原文', refId: 'MTG-002', label: '合规与业务月度评审会 · 11-28', quote: '张总明确：虚拟卡券税务链条复杂，本项目不再推进。' }],
      actions: [],
      activities: [
        { date: '2026-11-28', actor: '我自己 (秦经理)', kind: 'terminated', text: '标记「已终止」：合规审计风险高，张总确认不再实施。' },
        { date: '2026-09-12', actor: '林嘉', kind: 'progress', text: '完成两家权益供应商接口调研。' },
        { date: '2026-07-10', actor: '我自己 (秦经理)', kind: 'created', text: '记录业务方初步建设想法。' },
      ],
      fileIds: [],
    },
    {
      id: 'WI-009', projectId: 'P-001', relatedProjectIds: [],
      type: '任务', title: '人保 e采二期初验17类文档自查与签字材料准备',
      status: '进行中', priority: '高', ownerId: 'U-ME',
      raisedAt: '2026-11-20', raisedPrecision: 'day',
      plannedAt: '2026-12-18', lastMovedAt: '2026-12-06', nextFollowUpAt: '2026-12-08',
      contractRef: { contractId: 'CT-001', version: 'V2.1', clause: '第7.2条 初验交付物清单与二期款触发条件' },
      summary: '直接关联二期付款 35% 节点，当前还缺「软件测试报告终版」和「试运行问题汇总」。',
      sources: [{ type: '合同条款', refId: 'CT-001', label: '人保e采二期主合同 V2.1 · 第7.2条', quote: '提交完整初验文档并签署初验合格单后支付合同总额35%。' }],
      actions: [
        { id: 'A-14', title: '核对01-12类基线与研发手册归档情况', ownerId: 'U-ME', done: true },
        { id: 'A-15', title: '催收赵静签署软件测试报告终版', ownerId: 'U-05', done: false },
        { id: 'A-16', title: '联系徐菲准备开票与二期付款申请包', ownerId: 'U-11', done: false },
      ],
      activities: [{ date: '2026-12-06', actor: '我自己 (秦经理)', kind: 'progress', text: '在本地资料映射中完成基线文档挂接，发现 2 份文档在本地被重命名待修复。' }],
      fileIds: ['F-001', 'F-002', 'F-003'],
    },
    {
      id: 'WI-010', projectId: 'P-005', relatedProjectIds: ['P-007'],
      type: '风险', title: '围串标异常 IP 与报价雷同风控规则误报率偏高',
      status: '待确认', priority: '中', ownerId: 'U-03',
      raisedAt: '2026-11-26', raisedPrecision: 'day',
      plannedAt: '2026-12-20', lastMovedAt: '2026-12-01', nextFollowUpAt: '2026-12-09',
      contractRef: null,
      summary: '内审部希望把阈值收紧，但可能导致同园区企业正常投标被误拦截，需二轮评审定夺。',
      sources: [{ type: '客户反馈', refId: '', label: '内审合规部评审意见 · 11-26', quote: '需要平衡召回率与误报率，下轮评审前给三组阈值对比。' }],
      actions: [{ id: 'A-17', title: '跑三组历史标段回测误报率', ownerId: 'U-03', done: false }],
      activities: [{ date: '2026-12-01', actor: '周晓敏', kind: 'progress', text: '已抽取近半年 1,200 个标段作为回测样本。' }],
      fileIds: [],
    },
  ];

  const signals: SignalCapture[] = [
    {
      id: 'SIG-001', createdAt: '2026-12-06 09:42', projectId: 'P-001',
      raw: '张总刚在群里提了一句：人保e采明年的运维续签方案最好本月先出个框架，让 @徐菲 提前对下预算口径 #人保e采',
      mentions: ['U-11'], sourceHint: '微信群随手记', aiSuggestion: '建议新建「待确认」事项，归属人保e采二期，并关联商务徐菲。',
    },
    {
      id: 'SIG-002', createdAt: '2026-12-05 17:15', projectId: 'P-001',
      raw: '外部数据采购那边，李薇反馈第四家供应商（数聚通）报价低30%但缺少历史价格曲线，下周一要重点对比 #人保e采 @李薇',
      mentions: ['U-01'], sourceHint: '电话沟通速记', aiSuggestion: '检测到已有高度相似事项 WI-001（外部数据采购），建议直接「追加为推进记录」避免重复建单。',
    },
    {
      id: 'SIG-003', createdAt: '2026-12-05 14:20', projectId: 'P-002',
      raw: '统一用户中心切流演练如果推迟到12月18日，会影响人保e采初验窗口，需要明天找 @陈志远 @黄涛 拉通确认 #统一用户中心',
      mentions: ['U-02', 'U-12'], sourceHint: '走廊沟通', aiSuggestion: '建议关联到阻塞事项 WI-003 并触发跨项目风险提醒。',
    },
    {
      id: 'SIG-004', createdAt: '2026-12-04 19:05', projectId: '',
      raw: '灵感：周报导出时能不能把每个项目的「本周新增风险」和「已投入人天/预算人天」自动拼成一个表？公司OA模板每次手工粘太累了',
      mentions: [], sourceHint: '个人想法', aiSuggestion: '个人工具优化想法，可暂存待梳理或归入「项目群管理与度量中台」。',
    },
    {
      id: 'SIG-005', createdAt: '2026-12-04 11:30', projectId: 'P-006',
      raw: '易招标运维第四季度SLA巡检报告 @孙鹏 说周五下班前给，记得催一下用于年度终验 #易招标',
      mentions: ['U-06'], sourceHint: '口头交代', aiSuggestion: '建议转为执行任务，计划完成日 2026-12-11。',
    },
    {
      id: 'SIG-006', createdAt: '2026-12-03 16:40', projectId: 'P-008',
      raw: '消费帮扶复盘PPT里，刘处长希望加一页「各省分公司复购率Top5」榜单 @周晓敏 #消费帮扶',
      mentions: ['U-03'], sourceHint: '会后补充', aiSuggestion: '建议直接追加至 WI-006（消费帮扶助农复盘）作为子行动项。',
    },
  ];

  const meetings: Meeting[] = [
    {
      id: 'MTG-001', projectId: 'P-001', relatedProjectIds: ['P-008'],
      title: '外部数据采购与年底初验推进专题会',
      date: '2026-12-03 14:00 - 15:30', location: '主楼 1102 会议室 / 腾讯会议',
      attendees: ['U-ME', 'U-09', 'U-01', 'U-03', 'U-05', 'U-11'],
      audioFile: '07-会议记录/20261203_外部数据采购专题会_录音.m4a (86 min)',
      transcriptSnippet: '[00:34:18] 刘处长：商品价格监控这块不能只看一家报价，至少要三家以上横向对比，特别是更新频率和京东/天猫同款匹配率...\n[01:08:42] 刘处长：二期初验材料12月18日前要全部齐套，测试报告和试运行问题单别卡在最后一天...',
      notesHtml: [
        '一、外部数据采购方向确认：商品价格监控服务商需补齐至少 2 家比选报价，重点核验 SKU 覆盖率、日更新频次与年费区间。',
        '二、人保 e采二期初验倒排：对照 17 类验收文档清单，12 月 15 日前完成内部自查，12 月 18 日正式提交甲方签字以触发二期 35% 付款。',
        '三、消费帮扶复盘同步：12 月 10 日前将县域助农复盘 PPT 发张总预审。',
      ],
      candidates: [
        { id: 'MC-1', ownerId: 'U-01', text: '补充 2 家商品价格监控服务商比选报价及命中率指标', targetItemId: 'WI-001', mode: 'append', confirmed: true },
        { id: 'MC-2', ownerId: 'U-05', text: '12月12日前出具《软件测试报告终版》并归档至 08-研发与交付', targetItemId: 'WI-009', mode: 'append', confirmed: false },
        { id: 'MC-3', ownerId: 'U-11', text: '提前核对二期初验付款申请包与发票开具抬头清单', targetItemId: '', mode: 'new', confirmed: false },
      ],
    },
    {
      id: 'MTG-002', projectId: 'P-002', relatedProjectIds: ['P-001', 'P-004'],
      title: '统一用户中心 SSO 灰度切流风险评审会',
      date: '2026-12-02 10:00 - 11:15', location: '科技部 504 会议室',
      attendees: ['U-ME', 'U-08', 'U-02', 'U-04', 'U-12'],
      audioFile: '07-会议记录/20261202_SSO灰度切流评审.m4a (71 min)',
      transcriptSnippet: '[00:22:10] 陈志远：目前阻断点在旧版浏览器 Cookie 跨域策略，需要安全部批复白名单...\n[00:55:04] 张总：人保e采和信创平台都要接，宁可多验证两天也不能上线出登录故障。',
      notesHtml: [
        '一、技术风险定级：旧版信创浏览器登录态二次跳转定级为高风险阻塞，由安全顾问黄涛牵头 48 小时内推进白名单审批。',
        '二、回滚预案：灰度切流必须保留 5 分钟一键回切原认证中心能力。',
        '三、顺带决策：商城积分兑换虚拟卡券方案因税务与合规链条风险，明确终止不再开展。',
      ],
      candidates: [
        { id: 'MC-4', ownerId: 'U-12', text: '跟进信息安全部批复跨域 SameSite 白名单', targetItemId: 'WI-003', mode: 'append', confirmed: false },
        { id: 'MC-5', ownerId: 'U-02', text: '补充 5 分钟一键回滚演练脚本与验证截图', targetItemId: '', mode: 'new', confirmed: false },
      ],
    },
    {
      id: 'MTG-003', projectId: 'P-003', relatedProjectIds: ['P-001'],
      title: '集团商品主数据标准编码对齐会',
      date: '2026-10-25 15:00 - 16:30', location: '线上会议',
      attendees: ['U-ME', 'U-10', 'U-01', 'U-03'],
      audioFile: '07-会议记录/20261025_主数据标准对齐.m4a (88 min)',
      transcriptSnippet: '[00:41:12] 郭明：38个大类已经映射完毕，剩历史脏数据需要数据中心签字确认兜底口径。',
      notesHtml: [
        '一、确认 38 类物资国标编码映射方案，电商侧与数据中心侧口径对齐。',
        '二、历史遗留 1.4 万条无类目商品需业务方确认兜底归类原则。',
      ],
      candidates: [
        { id: 'MC-6', ownerId: 'U-ME', text: '催办集团数据中心签字确认历史脏数据兜底规则', targetItemId: 'WI-005', mode: 'append', confirmed: false },
      ],
    },
  ];

  const files: LocalFileRef[] = [
    { id: 'F-001', projectId: 'P-001', folder: '04-项目档案', name: '01_人保e采二期_项目章程与SOW_签字版.pdf', size: '4.2 MB', updatedAt: '2026-02-18', ext: 'pdf', status: 'ok', acceptanceCode: '01', linkedItems: ['WI-009'], preview: '【项目章程摘要】项目目标：完成人保e采商城二期交易链路重构、外部比价集成及信创兼容适配。总工期11个月，预算420人天。' },
    { id: 'F-002', projectId: 'P-001', folder: '04-项目档案', name: '03_需求规格说明书_V2.4_基线版.docx', size: '11.8 MB', updatedAt: '2026-05-12', ext: 'docx', status: 'ok', acceptanceCode: '03', linkedItems: ['WI-009'], preview: '【SRS V2.4 基线】覆盖采购寻源、协议供货、外部价格监控、预算校验及统一用户中心单点登录共 6 大模块 142 项功能需求。' },
    { id: 'F-003', projectId: 'P-001', folder: '08-研发与交付', name: '09_人保e采二期_软件测试报告_初稿.docx', size: '6.4 MB', updatedAt: '2026-11-29', ext: 'docx', status: 'missing', acceptanceCode: '09', linkedItems: ['WI-009'], expectedPath: 'D:\\7_Job\\01_人保e采商城二期\\08-研发与交付\\09_人保e采二期_软件测试报告_初稿.docx', detectedCandidate: 'D:\\7_Job\\01_人保e采商城二期\\08-研发与交付\\09_软件测试报告_V1.2_待签字.docx', preview: '文件在外部资源管理器被重命名，等待确认重新绑定（稳定 FileID 不丢失历史关联）。' },
    { id: 'F-004', projectId: 'P-001', folder: '06-事项资料', name: '外部数据采购_服务商需求与报价对比_v2.xlsx', size: '1.6 MB', updatedAt: '2026-12-05', ext: 'xlsx', status: 'ok', acceptanceCode: '', linkedItems: ['WI-001'], preview: '【报价对比摘要】服务商A：38万/年（日更，命中率89%）；服务商B：42万/年（小时级，命中率93%）；服务商C：29万/年（周更，命中率78%）。' },
    { id: 'F-005', projectId: 'P-001', folder: '06-事项资料', name: '商城全量SKU销售情况动态分析_1127.xlsx', size: '18.5 MB', updatedAt: '2026-11-27', ext: 'xlsx', status: 'ok', acceptanceCode: '', linkedItems: ['WI-002'], preview: '【SKU动销分析】在架SKU 124,800个，近90天动销占比 34.2%，Top 500 爆品贡献 61.8% GMV。' },
    { id: 'F-006', projectId: 'P-001', folder: '07-会议记录', name: '20261203_外部数据采购专题会_录音.m4a', size: '48.2 MB', updatedAt: '2026-12-03', ext: 'm4a', status: 'ok', acceptanceCode: '', linkedItems: ['WI-001'], preview: '【会议录音元数据】时长 86 分钟 · 已关联会议 MTG-001 · 已生成带时间戳转录过程稿。' },
    { id: 'F-007', projectId: 'P-001', folder: '10-汇报与沟通', name: '2026_消费帮扶助农专区复盘汇报_v0.8.pptx', size: '14.1 MB', updatedAt: '2026-12-05', ext: 'pptx', status: 'ok', acceptanceCode: '', linkedItems: ['WI-006'], preview: '【复盘PPT大纲】P1-P4 全年助农交易总览；P5-P9 重点帮扶县域案例；P10-P12 2027年常态化运营建议。' },
    { id: 'F-008', projectId: 'P-001', folder: '03-合同与付款', name: '人保e采二期技术开发合同_V2.1_盖章版.pdf', size: '9.3 MB', updatedAt: '2026-01-22', ext: 'pdf', status: 'ok', acceptanceCode: '', linkedItems: ['WI-001', 'WI-009'], preview: '【合同主文】合同总额 ¥2,860,000.00，分三期支付（30% / 35% / 35%），含第4.3条外部比价数据接入规范。' },
    { id: 'F-009', projectId: 'P-001', folder: '08-研发与交付', name: '10_安装部署与信创运维手册_V2.0.pdf', size: '5.7 MB', updatedAt: '2026-11-18', ext: 'pdf', status: 'ok', acceptanceCode: '10', linkedItems: ['WI-009'], preview: '【部署手册】覆盖麒麟V10 + 达梦DM8 + 东方通中间件完整部署拓扑与回滚步骤。' },
    { id: 'F-010', projectId: 'P-001', folder: '11-验收与移交', name: '13_试运行计划与保障方案_已审批.docx', size: '2.9 MB', updatedAt: '2026-11-25', ext: 'docx', status: 'ok', acceptanceCode: '13', linkedItems: ['WI-009'], preview: '【试运行计划】试运行周期 2026-11-26 至 2026-12-17，7×12 现场值守响应机制。' },
    { id: 'F-011', projectId: 'P-001', folder: '99-未归档', name: '数聚通_补充报价单_1205微信接收.pdf', size: '1.1 MB', updatedAt: '2026-12-05', ext: 'pdf', status: 'ok', acceptanceCode: '', linkedItems: [], preview: '【未归档文件】刚刚从微信拖入的第四家比价服务商报价单，建议归档至「06-事项资料」并关联 WI-001。' },
    { id: 'F-012', projectId: 'P-001', folder: '99-未归档', name: '临时_二期付款开票信息核对截图.png', size: '680 KB', updatedAt: '2026-12-06', ext: 'png', status: 'missing', acceptanceCode: '', linkedItems: [], expectedPath: 'D:\\7_Job\\01_人保e采商城二期\\99-未归档\\临时_二期付款开票信息核对截图.png', detectedCandidate: 'D:\\7_Job\\01_人保e采商城二期\\03-合同与付款\\二期付款开票信息核对.png', preview: '检测到文件已移动至 03-合同与付款 目录，可一键同步更新路径映射。' },
  ];

  const contracts: Contract[] = [
    {
      id: 'CT-001', projectId: 'P-001', code: 'HT-2026-ECAI-002', version: 'V2.1',
      name: '人保 e采商城二期研发与集成技术服务合同', vendor: '人保电商公司 (甲方)',
      totalAmount: 2860000, paidAmount: 858000, signDate: '2026-01-22',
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
          payments: [{ date: '2026-02-05', amount: 858000, channel: '对公银行转账', note: '人保电商基本户全额支付' }],
          receipts: [{ name: '20260205_工行电子回单_85.8万.pdf', verified: true, remaining: 0 }],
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
      id: 'CT-002', projectId: 'P-002', code: 'HT-2026-UUC-019', version: 'V1.0',
      name: '集团统一用户中心 SSO 架构改造合同', vendor: '集团科技部 (甲方)',
      totalAmount: 1450000, paidAmount: 580000, signDate: '2026-03-08',
      clauses: [{ no: '第3.2条', title: '存量业务系统平滑迁移与单点登录兼容', linkedItemIds: ['WI-003'] }],
      installments: [
        {
          id: 'INS-4', name: '第一期 · 架构评审通过款 (40%)', amount: 580000, status: '已到账',
          conditions: [{ text: '概要设计与安全架构评审签字通过', met: true }],
          applyMaterials: [{ name: '架构评审纪要签字扫描件.pdf', ready: true }],
          payments: [{ date: '2026-04-18', amount: 580000, channel: '对公银行转账', note: '一期全额到账' }],
          receipts: [{ name: '20260418_建行回单_58万.pdf', verified: true, remaining: 0 }],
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
    { id: 'WL-1', date: '2026-12-06', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-009', hours: 3.0, note: '盘点 17 类软件验收文档，核对初验材料缺口并协调赵静补齐测试报告终版。' },
    { id: 'WL-2', date: '2026-12-06', personId: 'U-ME', projectId: 'P-002', itemId: 'WI-003', hours: 2.0, note: '协调安全部黄涛与陈志远对齐旧版浏览器 Cookie 跨域白名单审批路径。' },
    { id: 'WL-3', date: '2026-12-06', personId: 'U-ME', projectId: 'P-001', itemId: '', hours: 1.5, note: '临时项目协调：与甲方刘处长电话沟通下周汇报议程与明年运维续签意向。' },
    { id: 'WL-4', date: '2026-12-05', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 3.5, note: '复核外部数据采购三家服务商报价表，明确补充比价命中率指标。' },
    { id: 'WL-5', date: '2026-12-05', personId: 'U-ME', projectId: 'P-008', itemId: 'WI-006', hours: 2.5, note: '审阅消费帮扶县域助农复盘 PPT，调整核心数据展示页。' },
    { id: 'WL-6', date: '2026-12-05', personId: 'U-01', projectId: 'P-001', itemId: 'WI-001', hours: 6.0, note: '对接第四家比价服务商数聚通，收集接口文档与补充报价。' },
    { id: 'WL-7', date: '2026-12-05', personId: 'U-03', projectId: 'P-008', itemId: 'WI-006', hours: 5.5, note: '核对全量消费帮扶订单数据，输出各省复购率统计表。' },
    { id: 'WL-8', date: '2026-12-05', personId: 'U-13', projectId: 'P-004', itemId: 'WI-007', hours: 7.0, note: '完成达梦 DM8 主备集群 5000 TPS 故障切换压测，实测 RTO 14.2s。' },
    { id: 'WL-9', date: '2026-12-04', personId: 'U-02', projectId: 'P-002', itemId: 'WI-003', hours: 8.0, note: '排查信创浏览器 SSO 切流 Cookie 丢失根因并提交安全白名单申请。' },
  ];

  const reportSnapshots: ReportSnapshot[] = [
    {
      id: 'SNAP-2026-W48',
      period: '2026-W48 (11/23 - 11/29)',
      createdAt: '2026-11-29 18:10',
      totalHours: 42.5,
      totalDays: 5.31,
      summary: '本周重点推进人保e采二期试运行启动、商城全量SKU动销分析初稿交付、统一用户中心SSO联调问题排查，并正式决策终止积分兑换虚拟卡券需求（WI-008）。',
    },
  ];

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
    theme: 'light',
    tabs: [
      { id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#0F766E' },
      { id: 'T-2', route: 'items', projectId: 'P-001', label: '人保 e采商城二期 · 事项', color: '#0F766E' },
    ],
    activeTabId: 'T-1',
  };
}
