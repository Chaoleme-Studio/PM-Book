// PM Book — Local-First Project Manager Workspace Data Model (2026-12-04 Baseline)
window.PMBOOK_TODAY = "2026-12-04";

window.PMBOOK_STATUSES = [
  { key: "待梳理", tone: "slate", desc: "随手记录的内容，尚未明确归类" },
  { key: "待确认", tone: "violet", desc: "领导或客户提出想法，待确认是否开展" },
  { key: "未开始", tone: "slate", desc: "已确认需执行，尚未启动" },
  { key: "进行中", tone: "accent", desc: "当前正在持续推进" },
  { key: "待反馈", tone: "warn", desc: "等待客户、领导、供应商或组员答复" },
  { key: "已阻塞", tone: "danger", desc: "存在明确卡点，需协调介入" },
  { key: "已搁置", tone: "warn", desc: "阶段性暂停，后续可能重启回顾" },
  { key: "已完成", tone: "ok", desc: "达到交付或处理完成条件" },
  { key: "已终止", tone: "danger", desc: "明确决策不再开展，保留历史与终止依据" }
];

window.PMBOOK_LIFECYCLE_FOLDERS = [
  "01-前期对接",
  "02-采购与立项",
  "03-合同与付款",
  "04-项目档案",
  "05-人员协作",
  "06-事项资料",
  "07-会议记录",
  "08-研发与交付",
  "09-运营与运维",
  "10-汇报与沟通",
  "11-验收与移交",
  "12-结项归档",
  "99-未归档"
];

window.PMBOOK_ACCEPTANCE_CHECKLIST = [
  { code: "01", name: "项目章程", folder: "04-项目档案", required: true },
  { code: "02", name: "工作说明书 (SOW)", folder: "04-项目档案", required: true },
  { code: "03", name: "需求规格说明书", folder: "04-项目档案", required: true },
  { code: "04", name: "概要设计说明书", folder: "04-项目档案", required: true },
  { code: "05", name: "详细设计说明书", folder: "04-项目档案", required: false },
  { code: "06", name: "源代码清单", folder: "08-研发与交付", required: true },
  { code: "07", name: "测试计划", folder: "08-研发与交付", required: true },
  { code: "08", name: "测试用例集", folder: "08-研发与交付", required: true },
  { code: "09", name: "软件测试报告", folder: "08-研发与交付", required: true },
  { code: "10", name: "安装部署手册", folder: "08-研发与交付", required: true },
  { code: "11", name: "系统运维手册", folder: "08-研发与交付", required: true },
  { code: "12", name: "用户使用手册", folder: "08-研发与交付", required: true },
  { code: "13", name: "试运行计划", folder: "11-验收与移交", required: true },
  { code: "14", name: "试运行方案", folder: "11-验收与移交", required: false },
  { code: "15", name: "试运行问题汇总", folder: "11-验收与移交", required: true },
  { code: "16", name: "试运行总结报告", folder: "11-验收与移交", required: true },
  { code: "17", name: "项目终验报告", folder: "11-验收与移交", required: true }
];

window.PMBOOK_SEED = {
  // 14 Shared People across all 32 projects (Person != Login User)
  people: [
    { id: "U-ME", name: "我自己 (秦经理)", title: "项目经理 / 主管", dept: "项目管理部", phone: "138-0000-1001", capacityHours: 40, tags: ["多项目统筹", "商务协调"] },
    { id: "U-01", name: "李薇", title: "高级业务分析师", dept: "电商业务组", phone: "138-1122-3301", capacityHours: 40, tags: ["采购调研", "需求分析"] },
    { id: "U-02", name: "陈志远", title: "后端架构师", dept: "平台研发部", phone: "138-1122-3302", capacityHours: 40, tags: ["Java", "SSO", "信创适配"] },
    { id: "U-03", name: "周晓敏", title: "数据分析师", dept: "数据智能部", phone: "138-1122-3303", capacityHours: 40, tags: ["SKU分析", "消费帮扶", "风控指标"] },
    { id: "U-04", name: "王昊", title: "前端工程负责人", dept: "电商研发组", phone: "138-1122-3304", capacityHours: 40, tags: ["Vue3", "商城改版"] },
    { id: "U-05", name: "赵静", title: "测试经理", dept: "质量保障部", phone: "138-1122-3305", capacityHours: 40, tags: ["验收测试", "压测", "安全扫描"] },
    { id: "U-06", name: "孙鹏", title: "实施与运维工程师", dept: "交付运维部", phone: "138-1122-3306", capacityHours: 40, tags: ["部署手册", "发版", "客户现场"] },
    { id: "U-07", name: "林嘉", title: "产品经理", dept: "产品设计部", phone: "138-1122-3307", capacityHours: 40, tags: ["原型设计", "客户对接"] },
    { id: "U-08", name: "张总 (分管领导)", title: "业务部门分管总", dept: "集团甲方", phone: "010-8800-0101", capacityHours: 0, tags: ["关键决策人", "预算审批"], external: true },
    { id: "U-09", name: "刘处长 (甲方)", title: "采购运营处负责人", dept: "人保电商甲方", phone: "010-8800-0208", capacityHours: 0, tags: ["业务提出方", "验收签字"], external: true },
    { id: "U-10", name: "郭明", title: "数据治理工程师", dept: "数据智能部", phone: "138-1122-3310", capacityHours: 40, tags: ["ETL", "主数据", "标准编码"] },
    { id: "U-11", name: "徐菲", title: "商务与合同专员", dept: "综合商务部", phone: "138-1122-3311", capacityHours: 32, tags: ["合同条款", "开票回款"] },
    { id: "U-12", name: "黄涛", title: "安全与合规顾问", dept: "信息安全部", phone: "138-1122-3312", capacityHours: 36, tags: ["等保", "风险评估"] },
    { id: "U-13", name: "吴磊", title: "信创数据库DBA", dept: "基础设施部", phone: "138-1122-3313", capacityHours: 40, tags: ["达梦", "人大金仓", "高可用"] }
  ],

  // 32 Projects demonstrating true multi-project scale without sidebar overload
  projects: [
    { id: "P-001", code: "PICC-ECAI-2", name: "人保 e采商城二期", client: "人保电商公司", myRole: "项目经理", phase: "研发与试运行", progress: 78, health: "关注", pinned: true, color: "#3B5BDB", rootPath: "D:\\7_Job\\01_人保e采商城二期", budgetDays: 420, usedDays: 318.5, nextMilestone: "12-18 外部采购立项 & 初验材料补齐", members: [
      { personId: "U-ME", role: "项目经理", since: "2026-01-10" },
      { personId: "U-01", role: "需求/专项分析", since: "2026-01-15" },
      { personId: "U-03", role: "数据分析", since: "2026-02-01" },
      { personId: "U-04", role: "前端主程", since: "2026-01-15" },
      { personId: "U-05", role: "测试验收", since: "2026-03-01" },
      { personId: "U-06", role: "现场运维", since: "2026-02-15" },
      { personId: "U-09", role: "甲方业务负责人", since: "2026-01-10" },
      { personId: "U-11", role: "商务回款对接", since: "2026-01-10" }
    ]},
    { id: "P-002", code: "UUC-2026", name: "统一用户中心改造", client: "集团科技部", myRole: "主管", phase: "架构联调", progress: 64, health: "风险", pinned: true, color: "#7C3AED", rootPath: "D:\\7_Job\\02_统一用户中心改造", budgetDays: 260, usedDays: 192, nextMilestone: "12-12 跨系统 SSO 灰度切流", members: [
      { personId: "U-ME", role: "分管主管", since: "2026-03-01" },
      { personId: "U-02", role: "主架构师", since: "2026-03-01" },
      { personId: "U-04", role: "登录页联调", since: "2026-04-10" },
      { personId: "U-12", role: "安全审计", since: "2026-03-20" },
      { personId: "U-08", role: "集团决策人", since: "2026-03-01" }
    ]},
    { id: "P-003", code: "DATA-GOV", name: "集团数据治理平台", client: "集团数据中心", myRole: "项目参与者", phase: "主数据建模", progress: 46, health: "关注", pinned: true, color: "#0D9488", rootPath: "D:\\7_Job\\03_集团数据治理平台", budgetDays: 350, usedDays: 168, nextMilestone: "12-22 物资商品标准编码落地", members: [
      { personId: "U-ME", role: "方案协调/实际执行", since: "2026-05-01" },
      { personId: "U-10", role: "主数据开发", since: "2026-05-01" },
      { personId: "U-01", role: "电商口径对齐", since: "2026-06-01" },
      { personId: "U-03", role: "指标校验", since: "2026-06-15" }
    ]},
    { id: "P-004", code: "XINCHUANG-DB", name: "信创基础平台国产替代", client: "集团基础架构", myRole: "项目负责人", phase: "压测验证", progress: 84, health: "正常", pinned: true, color: "#D97706", rootPath: "D:\\7_Job\\04_信创基础平台替代", budgetDays: 180, usedDays: 149, nextMilestone: "12-15 达梦集群切换演练报告", members: [
      { personId: "U-ME", role: "项目负责人", since: "2026-02-20" },
      { personId: "U-13", role: "信创DBA", since: "2026-02-20" },
      { personId: "U-02", role: "中间件改造", since: "2026-03-10" },
      { personId: "U-05", role: "兼容性测试", since: "2026-04-01" }
    ]},
    { id: "P-005", code: "RISK-AUDIT", name: "智能审计与采购风控系统", client: "内审合规部", myRole: "技术顾问", phase: "规则评审", progress: 71, health: "正常", pinned: false, color: "#DC2626", rootPath: "D:\\7_Job\\05_智能审计风控", budgetDays: 210, usedDays: 144, nextMilestone: "12-20 风控模型二轮评审", members: [
      { personId: "U-ME", role: "技术顾问", since: "2026-04-12" },
      { personId: "U-03", role: "风控规则分析", since: "2026-04-15" },
      { personId: "U-12", role: "合规审查", since: "2026-05-01" }
    ]},
    { id: "P-006", code: "EZB-OPS", name: "易招标采购平台年度运维", client: "采购中心", myRole: "项目经理", phase: "持续运营", progress: 91, health: "正常", pinned: false, color: "#2563EB", rootPath: "D:\\7_Job\\06_易招标年度运维", budgetDays: 300, usedDays: 274, nextMilestone: "12-30 年度运维服务终验", members: [
      { personId: "U-ME", role: "项目经理", since: "2026-01-01" },
      { personId: "U-06", role: "日常运维", since: "2026-01-01" },
      { personId: "U-11", role: "季度结算", since: "2026-01-01" }
    ]},
    { id: "P-007", code: "SUP-EVAL", name: "供应商履约数字化考核系统", client: "采购管理部", myRole: "项目参与者", phase: "试运行", progress: 88, health: "正常", pinned: false, color: "#059669", rootPath: "D:\\7_Job\\07_供应商数字化考核", budgetDays: 140, usedDays: 121, nextMilestone: "12-16 季度打分试运行", members: [
      { personId: "U-ME", role: "需求评审参与", since: "2026-06-01" },
      { personId: "U-07", role: "产品主责", since: "2026-06-01" },
      { personId: "U-01", role: "指标规则", since: "2026-06-15" }
    ]},
    { id: "P-008", code: "HELP-BUY", name: "消费帮扶助农专区运营专项", client: "工会与电商部", myRole: "项目经理", phase: "复盘优化", progress: 67, health: "关注", pinned: false, color: "#16A34A", rootPath: "D:\\7_Job\\08_消费帮扶专项", budgetDays: 95, usedDays: 68, nextMilestone: "12-10 提交县域助农复盘PPT", members: [
      { personId: "U-ME", role: "项目经理", since: "2026-08-01" },
      { personId: "U-03", role: "销量统计复盘", since: "2026-08-05" },
      { personId: "U-07", role: "活动页策划", since: "2026-08-10" }
    ]},
    { id: "P-009", code: "STAFF-BENEFIT", name: "协议员工惠采专区建设", client: "人力资源部", myRole: "项目经理", phase: "需求搁置观察", progress: 35, health: "关注", pinned: false, color: "#9333EA", rootPath: "D:\\7_Job\\09_协议员工惠采", budgetDays: 120, usedDays: 42, nextMilestone: "等待人事政策重新确认", members: [
      { personId: "U-ME", role: "项目经理", since: "2026-07-20" },
      { personId: "U-01", role: "前期调研", since: "2026-07-25" },
      { personId: "U-04", role: "原型预研", since: "2026-08-10" }
    ]},
    { id: "P-010", code: "ERP-SETTLE", name: "业财一体化订单自动对账", client: "集团财务部", myRole: "主管", phase: "UAT 测试", progress: 82, health: "正常", pinned: false, color: "#0284C7", rootPath: "D:\\7_Job\\10_业财自动对账", budgetDays: 200, usedDays: 162, nextMilestone: "12-14 财务月结压测" },
    { id: "P-011", code: "BI-COCKPIT", name: "管理层经营驾驶舱升级", client: "集团办公厅", myRole: "项目参与者", phase: "开发联调", progress: 59, health: "正常", pinned: false, color: "#4F46E5", rootPath: "D:\\7_Job\\11_经营驾驶舱", budgetDays: 150, usedDays: 88, nextMilestone: "12-19 指标口径对齐会" },
    { id: "P-012", code: "INVOICE-CLOUD", name: "数电票全流程自动开票", client: "财务共享中心", myRole: "主管", phase: "上线准备", progress: 94, health: "正常", pinned: false, color: "#0D9488", rootPath: "D:\\7_Job\\12_数电票自动开票", budgetDays: 110, usedDays: 103, nextMilestone: "12-09 税务接口切换" },
    { id: "P-013", code: "MOBILE-APPROVE", name: "移动办公审批轻应用", client: "综合管理部", myRole: "技术顾问", phase: "试点运行", progress: 86, health: "正常", pinned: false, color: "#2563EB", rootPath: "D:\\7_Job\\13_移动审批轻应用", budgetDays: 90, usedDays: 77, nextMilestone: "12-25 全员推广" },
    { id: "P-014", code: "SEC-DLP", name: "研发与文档数据防泄密改造", client: "信息安全部", myRole: "项目参与者", phase: "策略下发", progress: 52, health: "风险", pinned: false, color: "#DC2626", rootPath: "D:\\7_Job\\14_数据防泄密", budgetDays: 130, usedDays: 74, nextMilestone: "12-11 解决离线PDF导出拦截误报" },
    { id: "P-015", code: "PORTAL-3", name: "集团门户首页视觉重构", client: "品牌宣传部", myRole: "技术顾问", phase: "验收收尾", progress: 96, health: "正常", pinned: false, color: "#059669", rootPath: "D:\\7_Job\\15_集团门户重构", budgetDays: 80, usedDays: 76, nextMilestone: "12-12 归档验收签字" },
    { id: "P-016", code: "CONTRACT-AI", name: "合同条款智能比对试点", client: "法务风控部", myRole: "项目负责人", phase: "POC 评估", progress: 44, health: "正常", pinned: false, color: "#7C3AED", rootPath: "D:\\7_Job\\16_合同智能比对", budgetDays: 75, usedDays: 33, nextMilestone: "12-21 模型准确率汇报" },
    { id: "P-017", code: "CATALOG-CLEAN", name: "历史商品库全量SKU清洗", client: "人保电商公司", myRole: "项目经理", phase: "规则清洗", progress: 61, health: "关注", pinned: false, color: "#D97706", rootPath: "D:\\7_Job\\17_全量SKU清洗", budgetDays: 105, usedDays: 69, nextMilestone: "12-17 历史无效SKU下架评审" },
    { id: "P-018", code: "LOGISTICS-API", name: "京东/顺丰物流轨迹聚合网关", client: "供应链中心", myRole: "主管", phase: "稳定运行", progress: 98, health: "正常", pinned: false, color: "#0D9488", rootPath: "D:\\7_Job\\18_物流轨迹网关", budgetDays: 70, usedDays: 68, nextMilestone: "12-20 结项归档" },
    { id: "P-019", code: "OMS-SPLIT", name: "大宗订单拆单与多仓履约", client: "供应链中心", myRole: "主管", phase: "方案设计", progress: 29, health: "关注", pinned: false, color: "#3B5BDB", rootPath: "D:\\7_Job\\19_大宗拆单履约", budgetDays: 160, usedDays: 45, nextMilestone: "12-16 拆单异常退货评审" },
    { id: "P-020", code: "KMS-RAG", name: "制度库问答知识助手", client: "办公室", myRole: "项目参与者", phase: "灰度内测", progress: 73, health: "正常", pinned: false, color: "#6366F1", rootPath: "D:\\7_Job\\20_制度问答助手", budgetDays: 115, usedDays: 84, nextMilestone: "12-18 检索引用溯源优化" },
    { id: "P-021", code: "BUDGET-CTRL", name: "部门预算额度强管控接口", client: "计划财务部", myRole: "项目参与者", phase: "联调测试", progress: 68, health: "正常", pinned: false, color: "#0284C7", rootPath: "D:\\7_Job\\21_预算强管控", budgetDays: 95, usedDays: 64, nextMilestone: "12-15 跨年度预算结转测试" },
    { id: "P-022", code: "PRICE-PATROL", name: "电商外部比价巡检工具", client: "采购运营处", myRole: "项目经理", phase: "前期立项", progress: 22, health: "正常", pinned: false, color: "#EA580C", rootPath: "D:\\7_Job\\22_外部比价巡检", budgetDays: 85, usedDays: 19, nextMilestone: "12-24 确定外部数据源采购方式" },
    { id: "P-023", code: "ARCHIVE-SYS", name: "电子档案长久保存系统对接", client: "档案管理中心", myRole: "技术顾问", phase: "接口联调", progress: 75, health: "正常", pinned: false, color: "#475569", rootPath: "D:\\7_Job\\23_电子档案对接", budgetDays: 90, usedDays: 67, nextMilestone: "12-19 OFD版式校验" },
    { id: "P-024", code: "TRAIN-PORTAL", name: "采购合规线上培训考试平台", client: "教育培训部", myRole: "主管", phase: "试运行", progress: 89, health: "正常", pinned: false, color: "#16A34A", rootPath: "D:\\7_Job\\24_合规培训平台", budgetDays: 100, usedDays: 88, nextMilestone: "12-13 首次千人模考" },
    { id: "P-025", code: "SSO-MFA", name: "外网合作伙伴双因子认证", client: "信息安全部", myRole: "项目参与者", phase: "编码实现", progress: 54, health: "正常", pinned: false, color: "#DC2626", rootPath: "D:\\7_Job\\25_合作伙伴MFA", budgetDays: 80, usedDays: 44, nextMilestone: "12-17 短信网关容灾切换" },
    { id: "P-026", code: "API-GW", name: "集团开放 API 网关统一治理", client: "平台架构部", myRole: "技术顾问", phase: "限流策略", progress: 66, health: "正常", pinned: false, color: "#4F46E5", rootPath: "D:\\7_Job\\26_API网关治理", budgetDays: 170, usedDays: 112, nextMilestone: "12-22 租户配额告警" },
    { id: "P-027", code: "BID-SEAL", name: "电子招投标 CA 签章升级", client: "采购中心", myRole: "项目经理", phase: "测试验证", progress: 81, health: "正常", pinned: false, color: "#0D9488", rootPath: "D:\\7_Job\\27_CA签章升级", budgetDays: 65, usedDays: 53, nextMilestone: "12-14 国密算法互认" },
    { id: "P-028", code: "MALL-SEARCH", name: "商城全文检索与同义词引擎", client: "人保电商公司", myRole: "项目参与者", phase: "效果调优", progress: 74, health: "正常", pinned: false, color: "#3B5BDB", rootPath: "D:\\7_Job\\28_商城检索引擎", budgetDays: 110, usedDays: 81, nextMilestone: "12-16 办公耗材召回率评估" },
    { id: "P-029", code: "OPS-MONITOR", name: "全链路可观测性告警收敛", client: "运维监控中心", myRole: "主管", phase: "规则上线", progress: 83, health: "正常", pinned: false, color: "#059669", rootPath: "D:\\7_Job\\29_可观测告警收敛", budgetDays: 120, usedDays: 99, nextMilestone: "12-18 夜间误报压降50%" },
    { id: "P-030", code: "WX-MINI", name: "移动端掌上采购小程序改版", client: "人保电商公司", myRole: "项目经理", phase: "已进终验", progress: 95, health: "正常", pinned: false, color: "#2563EB", rootPath: "D:\\7_Job\\30_掌上采购小程序", budgetDays: 145, usedDays: 138, nextMilestone: "12-15 终验文档签章" },
    { id: "P-031", code: "DATA-MASK", name: "生产测试脱敏流水线", client: "数据安全组", myRole: "技术顾问", phase: "试点完成", progress: 92, health: "正常", pinned: false, color: "#64748B", rootPath: "D:\\7_Job\\31_测试脱敏流水线", budgetDays: 70, usedDays: 64, nextMilestone: "12-20 移交运维" },
    { id: "P-032", code: "ANNUAL-REPORT", name: "2026年度集采效能白皮书数据支撑", client: "集团采购委员会", myRole: "项目负责人", phase: "数据采集", progress: 38, health: "关注", pinned: false, color: "#D97706", rootPath: "D:\\7_Job\\32_集采白皮书支撑", budgetDays: 60, usedDays: 23, nextMilestone: "12-26 各省分数据回传校验" }
  ],

  // Inbox Raw Signals (Capture first, structure later)
  inbox: [
    {
      id: "SIG-01",
      content: "刚才@张总 在微信群发了截图，要求人保e采的消费帮扶复盘里把西南三省区县的数据单独拉一页同比表，下周一汇报前看。",
      capturedAt: "2026-12-04 09:42",
      sourceChannel: "领导沟通截图",
      suggestedProjectId: "P-008",
      mentions: ["U-08"],
      aiHint: "建议：并入已有事项 [WI-025 消费帮扶复盘与汇报]，或新建子行动指派 @周晓敏"
    },
    {
      id: "SIG-02",
      content: "灵感想法：能不能把 99专项 里的外部价格监控接口同时复用给 [外部比价巡检工具] 项目，避免两边重复采购服务商数据？ @李薇 #人保e采",
      capturedAt: "2026-12-03 21:15",
      sourceChannel: "个人灵感速记",
      suggestedProjectId: "P-001",
      mentions: ["U-01"],
      aiHint: "检测到跨项目复用建议：关联 P-001 人保e采 + P-022 外部比价巡检，建议追加到 WI-024"
    },
    {
      id: "SIG-03",
      content: "信创数据库切换演练发现达梦在并发批量更新SKU价格时存在锁等待超时，@吴磊 建议把批量提交窗口从500调成100再复测。",
      capturedAt: "2026-12-03 17:30",
      sourceChannel: "现场测试反馈",
      suggestedProjectId: "P-004",
      mentions: ["U-13"],
      aiHint: "建议：建为问题类事项，主项目 P-004 信创基础平台，关联 P-001"
    },
    {
      id: "SIG-04",
      content: "财务@徐菲 提醒：人保e采二期初验款申请单还差一份《试运行问题闭环确认单》，让找@刘处长 补签字。",
      capturedAt: "2026-12-02 16:08",
      sourceChannel: "商务协同",
      suggestedProjectId: "P-001",
      mentions: ["U-11", "U-09"],
      aiHint: "强关联到合同付款节点 [第2期 · 初验款申请材料]，建议转事项跟踪"
    },
    {
      id: "SIG-05",
      content: "7月份集团例会好像提过一嘴‘供应商电子签章要支持移动端扫码’，当时没立项，今天招标中心又问起这个功能。",
      capturedAt: "2026-12-01 11:20",
      sourceChannel: "历史追溯备忘",
      suggestedProjectId: "P-027",
      mentions: [],
      aiHint: "AI 历史检索命中：2026-07-18 季度沟通会曾提及类似想法，建议先建为 [待确认] 事项"
    },
    {
      id: "SIG-06",
      content: "数据防泄密插件在导出大型验收PDF时会卡死15秒，开发同学反馈需要白名单例外。",
      capturedAt: "2026-11-30 14:55",
      sourceChannel: "组员口头反馈",
      suggestedProjectId: "P-014",
      mentions: ["U-12"],
      aiHint: "建议：建为阻塞/问题事项，指定 @黄涛 处理白名单策略"
    }
  ],

  // Work Items (Long-lived RAIL ledger + 4 independent dates + multi-source + multi-project)
  workItems: [
    {
      id: "WI-024",
      title: "外部数据采购与商品价格监控服务引入",
      type: "专项",
      status: "进行中",
      priority: "P0",
      primaryProjectId: "P-001",
      relatedProjectIds: ["P-003", "P-022"],
      ownerId: "U-01",
      assigneeIds: ["U-01", "U-ME", "U-11"],
      proposedAt: "2026-07-10",
      targetAt: "2026-12-25",
      lastActiveAt: "2026-12-03",
      nextFollowUpAt: "2026-12-05",
      contractId: "CT-2026-01",
      contractClause: "补充协议第4.2条 · 外部商品价格合规监测数据源扩展",
      folderPath: "06-事项资料/26-11-16_外部数据采购",
      loggedHours: 42.5,
      summary: "7月集团例会首次提出需引入第三方商品标准库与市场比价数据源；9月因预算冻结暂缓搁置；11月16日采购例会重启立项调研，目前已完成3家服务商初筛，需敲定数据更新频率与预算测算。",
      sources: [
        { id: "SRC-1", kind: "meeting", label: "2026-07-10 月度经营会 @ 14:22", datePrecision: "exact", date: "2026-07-10", refId: "MTG-001", note: "张总首次提出需监控协议供货商报价偏离度" },
        { id: "SRC-2", kind: "leader", label: "刘处长微信语音补充范围", datePrecision: "month", date: "2026-08", note: "要求优先覆盖IT办公耗材与通用电器大类" },
        { id: "SRC-3", kind: "contract", label: "人保e采二期合同 · 第4.2条", datePrecision: "exact", date: "2026-03-15", refId: "CT-2026-01", note: "预留外部比价服务集成接口条款" },
        { id: "SRC-4", kind: "meeting", label: "2026-12-03 外部数据采购专题会", datePrecision: "exact", date: "2026-12-03", refId: "MTG-006", note: "明确补齐2家服务商报价及更新SLA" }
      ],
      subActions: [
        { id: "SA-1", title: "确认外部数据采购类目与调用频次范围", ownerId: "U-01", done: true, due: "2026-11-22" },
        { id: "SA-2", title: "调研商品标准化与价格监控3家服务商方案", ownerId: "U-01", done: true, due: "2026-12-01" },
        { id: "SA-3", title: "整理供应商比选表并核对历史SKU映射可行性（联动数据治理）", ownerId: "U-ME", done: false, due: "2026-12-06" },
        { id: "SA-4", title: "获取最终商务报价及完成采购预算立项测算", ownerId: "U-11", done: false, due: "2026-12-12" }
      ],
      activities: [
        { at: "2026-12-03 16:40", actor: "秦经理", kind: "progress", text: "召开专题会过三家方案，确认补充D服务商实时API报价，关联会议 MTG-006。", hours: 3.0 },
        { at: "2026-11-16 10:15", actor: "秦经理", kind: "resume", text: "状态从 [已搁置] 恢复为 [进行中]：采购处重启比价专项，建立本地专项文件夹 26-11-16_外部数据采购。", hours: 1.5 },
        { at: "2026-09-20 15:00", actor: "秦经理", kind: "pause", text: "状态变更为 [已搁置]：Q3临时预算收紧，领导指示先保双十一促销上线，11月再议。", hours: 0 },
        { at: "2026-08-15 14:20", actor: "李薇", kind: "progress", text: "完成初版需求范围说明书与12类重点品类抽样调研。", hours: 6.0 },
        { at: "2026-07-10 11:00", actor: "秦经理", kind: "create", text: "由7月经营会领导发言建立待确认事项，保留原始出处。", hours: 0 }
      ]
    },
    {
      id: "WI-025",
      title: "消费帮扶助农活动复盘与县域宣传材料",
      type: "专项",
      status: "进行中",
      priority: "P1",
      primaryProjectId: "P-001",
      relatedProjectIds: ["P-008"],
      ownerId: "U-03",
      assigneeIds: ["U-03", "U-ME"],
      proposedAt: "2026-11-18",
      targetAt: "2026-12-10",
      lastActiveAt: "2026-12-03",
      nextFollowUpAt: "2026-12-05",
      contractId: "",
      contractClause: "",
      folderPath: "06-事项资料/2026-12-03_消费帮扶复盘",
      loggedHours: 16.0,
      summary: "跨人保e采与消费帮扶运营专项的复盘分析工作（无合同条款，属运营配合专项），汇总各省分公司采购额及县域商品转化率。",
      sources: [
        { id: "SRC-251", kind: "leader", label: "工会与电商部联合复盘通知", datePrecision: "exact", date: "2026-11-18", note: "12月上旬需向上级呈报复盘材料" }
      ],
      subActions: [
        { id: "SA-251", title: "导出全年助农SKU订单及退换货明细", ownerId: "U-03", done: true, due: "2026-11-28" },
        { id: "SA-252", title: "梳理复盘汇报PPT及县域典型案例", ownerId: "U-ME", done: false, due: "2026-12-08" }
      ],
      activities: [
        { at: "2026-12-03 18:10", actor: "秦经理", kind: "progress", text: "核对省分采购数据口径，补充2小时复盘材料梳理。", hours: 2.0 },
        { at: "2026-11-20 09:30", actor: "周晓敏", kind: "progress", text: "完成基础数据底表清洗并输出初稿。", hours: 5.5 }
      ]
    },
    {
      id: "WI-026",
      title: "商城全量SKU销售情况动态分析模型",
      type: "专项",
      status: "待反馈",
      priority: "P1",
      primaryProjectId: "P-001",
      relatedProjectIds: ["P-017"],
      ownerId: "U-03",
      assigneeIds: ["U-03", "U-09"],
      proposedAt: "2026-10-12",
      targetAt: "2026-12-20",
      lastActiveAt: "2026-11-16",
      nextFollowUpAt: "2026-12-04",
      contractId: "",
      contractClause: "",
      folderPath: "06-事项资料/2026-11-27_商城全量SKU销售分析",
      loggedHours: 22.0,
      summary: "已向甲方刘处长提交第二版动销率与滞销SKU下架规则口径，等待甲方确认滞销周期阈值（90天还是180天）。",
      sources: [
        { id: "SRC-261", kind: "meeting", label: "2026-10-12 运营周例会", datePrecision: "exact", date: "2026-10-12", refId: "MTG-002", note: "提出清理长期零动销商品" }
      ],
      subActions: [
        { id: "SA-261", title: "输出近12个月全量SKU动销分布图", ownerId: "U-03", done: true, due: "2026-11-10" },
        { id: "SA-262", title: "获取甲方关于滞销下架阈值的书面确认", ownerId: "U-09", done: false, due: "2026-12-06" }
      ],
      activities: [
        { at: "2026-11-16 14:00", actor: "周晓敏", kind: "progress", text: "发送第二版分析表给刘处长邮件确认，状态切为 [待反馈]。", hours: 3.0 }
      ]
    },
    {
      id: "WI-027",
      title: "二期初验阶段问题汇总与试运行报告签章",
      type: "需求",
      status: "进行中",
      priority: "P0",
      primaryProjectId: "P-001",
      relatedProjectIds: [],
      ownerId: "U-05",
      assigneeIds: ["U-05", "U-06", "U-11"],
      proposedAt: "2026-11-01",
      targetAt: "2026-12-15",
      lastActiveAt: "2026-12-03",
      nextFollowUpAt: "2026-12-05",
      contractId: "CT-2026-01",
      contractClause: "主合同第7.3条 · 初验里程碑及40%进度款支付条件",
      folderPath: "11-验收与移交",
      loggedHours: 34.0,
      summary: "直接关联主合同第2期40%初验款申请条件！目前已闭环18项试运行问题中的16项，剩余2项待测试复验后即可出具正式签章。",
      sources: [
        { id: "SRC-271", kind: "contract", label: "人保e采二期主合同 · 第7.3条", datePrecision: "exact", date: "2026-03-15", refId: "CT-2026-01", note: "初验付款触发前置条件" },
        { id: "SRC-272", kind: "meeting", label: "2026-12-02 项目验收准备会", datePrecision: "exact", date: "2026-12-02", refId: "MTG-005", note: "明确剩余2个缺陷最晚周五复测通过" }
      ],
      subActions: [
        { id: "SA-271", title: "完成试运行问题清单剩余2个缺陷回归测试", ownerId: "U-05", done: false, due: "2026-12-06" },
        { id: "SA-272", title: "完善《初验申请单》与验收材料包并提交徐菲", ownerId: "U-ME", done: false, due: "2026-12-10" }
      ],
      activities: [
        { at: "2026-12-03 19:00", actor: "秦经理", kind: "progress", text: "核对17类验收文档缺口，补充完成部署手册和测试用例归档。", hours: 2.0 },
        { at: "2026-12-02 15:30", actor: "赵静", kind: "progress", text: "组织验收准备会，确认16/18问题已关闭。", hours: 2.5 }
      ]
    },
    {
      id: "WI-028",
      title: "统一用户中心历史存量账号与组织架构清洗迁移",
      type: "风险",
      status: "已阻塞",
      priority: "P0",
      primaryProjectId: "P-002",
      relatedProjectIds: ["P-001", "P-003"],
      ownerId: "U-02",
      assigneeIds: ["U-02", "U-10", "U-ME"],
      proposedAt: "2026-09-05",
      targetAt: "2026-12-12",
      lastActiveAt: "2026-11-24",
      nextFollowUpAt: "2026-12-04",
      contractId: "CT-2026-02",
      contractClause: "第3.1条 · 存量身份数据平滑迁移",
      folderPath: "06-事项资料",
      loggedHours: 51.0,
      summary: "阻塞卡点：各子公司历史工号存在一人多岗及重号冲突约420条，人资主数据未明确合并规则，导致SSO灰度切流无法按期推进。",
      sources: [
        { id: "SRC-281", kind: "meeting", label: "2026-11-24 迁移专题会", datePrecision: "exact", date: "2026-11-24", refId: "MTG-004", note: "暴露420条冲突账号未裁决" }
      ],
      subActions: [
        { id: "SA-281", title: "导出420条冲突工号清单发人资确认", ownerId: "U-02", done: true, due: "2026-11-26" },
        { id: "SA-282", title: "协调集团张总拍板主账号保留策略", ownerId: "U-ME", done: false, due: "2026-12-05" }
      ],
      activities: [
        { at: "2026-11-24 17:20", actor: "陈志远", kind: "pause", text: "标记 [已阻塞]：没有人资书面规则不敢合并账号，请秦经理协助升级至张总协调。", hours: 4.0 }
      ]
    },
    {
      id: "WI-029",
      title: "协议员工惠采专区需求与积分抵扣机制",
      type: "需求",
      status: "已搁置",
      priority: "P2",
      primaryProjectId: "P-009",
      relatedProjectIds: ["P-001"],
      ownerId: "U-01",
      assigneeIds: ["U-01", "U-04"],
      proposedAt: "2026-07-22",
      targetAt: "",
      lastActiveAt: "2026-10-30",
      nextFollowUpAt: "2026-12-20",
      contractId: "",
      contractClause: "",
      folderPath: "04-项目档案",
      loggedHours: 18.0,
      summary: "7月提出，10月底人事部门反馈福利额度税务口径暂未定，决定搁置至12月下旬统一评估是否重开。",
      sources: [
        { id: "SRC-291", kind: "leader", label: "7月人资联动沟通会", datePrecision: "month", date: "2026-07", note: "设想打通内购福利券" }
      ],
      subActions: [],
      activities: [
        { at: "2026-10-30 11:00", actor: "秦经理", kind: "pause", text: "转入 [已搁置]，设置12月20日例行复核提醒。", hours: 0 }
      ]
    },
    {
      id: "WI-030",
      title: "商城独立微信小程序积分抽奖裂变营销功能",
      type: "需求",
      status: "已终止",
      priority: "P3",
      primaryProjectId: "P-030",
      relatedProjectIds: ["P-001"],
      ownerId: "U-07",
      assigneeIds: ["U-07"],
      proposedAt: "2026-07-10",
      targetAt: "",
      lastActiveAt: "2026-11-12",
      nextFollowUpAt: "",
      contractId: "",
      contractClause: "",
      folderPath: "04-项目档案",
      loggedHours: 9.5,
      terminationReason: "合规与内控评审未通过：企业集采平台不允许C端裂变抽奖营销模式，经11月12日需求评审会正式决定不再实施。",
      terminatedAt: "2026-11-12",
      summary: "7月提出构想，9月再次提起做过原型评估，11月12日最终确认终止。历史调研及否决依据完整归档，不再进入日常待办提醒。",
      sources: [
        { id: "SRC-301", kind: "meeting", label: "2026-07-10 月度经营会", datePrecision: "exact", date: "2026-07-10", refId: "MTG-001", note: "最初讨论提升员工端活跃度想法" },
        { id: "SRC-302", kind: "meeting", label: "2026-11-12 合规评审会", datePrecision: "exact", date: "2026-11-12", refId: "MTG-003", note: "合规部明确一票否决" }
      ],
      subActions: [],
      activities: [
        { at: "2026-11-12 16:30", actor: "秦经理", kind: "terminate", text: "正式终止：合规评审不通过，保留全部原型文件及会议决定原文以备后续查证。", hours: 1.0 },
        { at: "2026-09-12 14:00", actor: "林嘉", kind: "progress", text: "输出低保真原型并提交合规预审。", hours: 6.5 }
      ]
    },
    {
      id: "WI-031",
      title: "供应商履约指标季度自动算分与红黄牌预警",
      type: "需求",
      status: "进行中",
      priority: "P1",
      primaryProjectId: "P-007",
      relatedProjectIds: ["P-001", "P-005"],
      ownerId: "U-07",
      assigneeIds: ["U-07", "U-01", "U-ME"],
      proposedAt: "2026-08-19",
      targetAt: "2026-12-16",
      lastActiveAt: "2026-12-01",
      nextFollowUpAt: "2026-12-06",
      contractId: "",
      contractClause: "",
      folderPath: "08-研发与交付",
      loggedHours: 27.0,
      summary: "结合人保e采退货率、发货时效及审计风控违规次数自动生成供应商考核表。",
      sources: [
        { id: "SRC-311", kind: "file", label: "供应商考核指标V2.3.xlsx", datePrecision: "exact", date: "2026-08-19", note: "采购管理部下发基准权重表" }
      ],
      subActions: [
        { id: "SA-311", title: "完成Q3历史供应商跑分试算对比", ownerId: "U-01", done: true, due: "2026-11-29" },
        { id: "SA-312", title: "确认红牌供应商自动冻结下单开关权限", ownerId: "U-ME", done: false, due: "2026-12-08" }
      ],
      activities: [
        { at: "2026-12-01 17:00", actor: "林嘉", kind: "progress", text: "试算误差已控制在0.5%以内，待秦经理牵头确认自动冻结触发条件。", hours: 3.5 }
      ]
    },
    {
      id: "WI-032",
      title: "达梦数据库信创双机热备压测及慢SQL调优",
      type: "专项",
      status: "进行中",
      priority: "P0",
      primaryProjectId: "P-004",
      relatedProjectIds: ["P-001"],
      ownerId: "U-13",
      assigneeIds: ["U-13", "U-02", "U-05"],
      proposedAt: "2026-09-22",
      targetAt: "2026-12-15",
      lastActiveAt: "2026-12-03",
      nextFollowUpAt: "2026-12-05",
      contractId: "",
      contractClause: "",
      folderPath: "08-研发与交付",
      loggedHours: 38.0,
      summary: "核心交易表在达梦DM8下存在3条复合索引失效问题，已优化2条，剩订单汇总视图需改写。",
      sources: [
        { id: "SRC-321", kind: "file", label: "信创压测报告_20261128.pdf", datePrecision: "exact", date: "2026-11-28", note: "TPS未达标项记录" }
      ],
      subActions: [
        { id: "SA-321", title: "改写订单月度汇总SQL并重跑压测", ownerId: "U-13", done: false, due: "2026-12-07" }
      ],
      activities: [
        { at: "2026-12-03 15:20", actor: "吴磊", kind: "progress", text: "商品查询P99耗时从1.8s降到180ms。", hours: 4.5 }
      ]
    },
    {
      id: "WI-033",
      title: "物资商品标准编码跨系统映射落地（主数据）",
      type: "需求",
      status: "进行中",
      priority: "P1",
      primaryProjectId: "P-003",
      relatedProjectIds: ["P-001"],
      ownerId: "U-ME",
      assigneeIds: ["U-ME", "U-10", "U-01"],
      proposedAt: "2026-09-14",
      targetAt: "2026-12-22",
      lastActiveAt: "2026-12-02",
      nextFollowUpAt: "2026-12-06",
      contractId: "",
      contractClause: "",
      folderPath: "04-项目档案",
      loggedHours: 24.5,
      summary: "我在数据治理平台中亲自承担推进核心：对齐人保e采四级类目与集团标准UNSPSC映射表。",
      sources: [
        { id: "SRC-331", kind: "meeting", label: "2026-09-14 数据标准启动会", datePrecision: "exact", date: "2026-09-14", note: "确定由秦经理统筹两边口径映射" }
      ],
      subActions: [
        { id: "SA-331", title: "完成前2000高频办公类SKU编码核对", ownerId: "U-ME", done: true, due: "2026-11-30" },
        { id: "SA-332", title: "联合郭明完成ETL增量同步脚本联调", ownerId: "U-10", done: false, due: "2026-12-10" }
      ],
      activities: [
        { at: "2026-12-02 18:30", actor: "秦经理", kind: "progress", text: "亲自带队梳理完二级类目映射冲突17条。", hours: 2.5 }
      ]
    },
    {
      id: "WI-034",
      title: "采购围串标风险指标规则库第3批规则研发",
      type: "需求",
      status: "待确认",
      priority: "P2",
      primaryProjectId: "P-005",
      relatedProjectIds: ["P-006"],
      ownerId: "U-03",
      assigneeIds: ["U-03", "U-12", "U-ME"],
      proposedAt: "2026-08-05",
      targetAt: "2026-12-30",
      lastActiveAt: "2026-10-18",
      nextFollowUpAt: "2026-12-05",
      contractId: "",
      contractClause: "",
      folderPath: "04-项目档案",
      loggedHours: 14.0,
      summary: "同IP地址投标、关联企业法人交叉校验规则已出设计稿，待内审部确认误报容忍度。",
      sources: [
        { id: "SRC-341", kind: "file", label: "风险指标规则库_v3.xlsx", datePrecision: "exact", date: "2026-08-05", note: "内审合规部初始规则列表" }
      ],
      subActions: [],
      activities: [
        { at: "2026-10-18 11:00", actor: "周晓敏", kind: "progress", text: "提交误报率统计样本，等内审部拍板阈值。", hours: 2.0 }
      ]
    },
    {
      id: "WI-035",
      title: "离线PDF导出触发DLP防泄密误拦截修复",
      type: "缺陷",
      status: "已阻塞",
      priority: "P0",
      primaryProjectId: "P-014",
      relatedProjectIds: ["P-001", "P-006"],
      ownerId: "U-12",
      assigneeIds: ["U-12", "U-04"],
      proposedAt: "2026-11-28",
      targetAt: "2026-12-11",
      lastActiveAt: "2026-12-01",
      nextFollowUpAt: "2026-12-04",
      contractId: "",
      contractClause: "",
      folderPath: "08-研发与交付",
      loggedHours: 8.0,
      summary: "导致人保e采与易招标用户无法正常导出批量验收PDF报告，急需信息安全部加白名单。",
      sources: [
        { id: "SRC-351", kind: "manual", label: "运维值班群故障工单 #INC-902", datePrecision: "exact", date: "2026-11-28", note: "影响3个项目验收材料打印" }
      ],
      subActions: [],
      activities: [
        { at: "2026-12-01 09:40", actor: "黄涛", kind: "progress", text: "已提交DLP策略变更申请单，等安全主管审批。", hours: 1.5 }
      ]
    },
    {
      id: "WI-036",
      title: "数电票税务直连生产环境灰度上线",
      type: "任务",
      status: "已完成",
      priority: "P1",
      primaryProjectId: "P-012",
      relatedProjectIds: ["P-001"],
      ownerId: "U-06",
      assigneeIds: ["U-06", "U-02"],
      proposedAt: "2026-10-20",
      targetAt: "2026-12-02",
      lastActiveAt: "2026-12-02",
      nextFollowUpAt: "",
      contractId: "",
      contractClause: "",
      folderPath: "08-研发与交付",
      loggedHours: 19.0,
      summary: "已完成50家试点供应商数电票自动开票及红冲全流程验证。",
      sources: [
        { id: "SRC-361", kind: "manual", label: "财务共享中心上线计划", datePrecision: "exact", date: "2026-10-20", note: "12月月结前投产" }
      ],
      subActions: [],
      activities: [
        { at: "2026-12-02 20:00", actor: "孙鹏", kind: "done", text: "灰度验证零异常，标记为 [已完成]。", hours: 3.0 }
      ]
    },
    {
      id: "WI-037",
      title: "11月信创周报与集团月度重点项目简报汇集",
      type: "任务",
      status: "进行中",
      priority: "P1",
      primaryProjectId: "P-004",
      relatedProjectIds: ["P-001", "P-002"],
      ownerId: "U-ME",
      assigneeIds: ["U-ME"],
      proposedAt: "2026-12-01",
      targetAt: "2026-12-06",
      lastActiveAt: "2026-12-03",
      nextFollowUpAt: "2026-12-05",
      contractId: "",
      contractClause: "",
      folderPath: "10-汇报与沟通",
      loggedHours: 4.5,
      summary: "我个人负责汇总每周项目周报、信创周报及人天投入台账，直接从本系统工作记录引用生成。",
      sources: [],
      subActions: [],
      activities: [
        { at: "2026-12-03 20:00", actor: "秦经理", kind: "progress", text: "拉齐各项目本周工时与发版记录。", hours: 1.5 }
      ]
    },
    {
      id: "WI-038",
      title: "历史订单数据向统一对账库全量回溯校验",
      type: "专项",
      status: "待反馈",
      priority: "P1",
      primaryProjectId: "P-010",
      relatedProjectIds: ["P-001"],
      ownerId: "U-10",
      assigneeIds: ["U-10", "U-11"],
      proposedAt: "2026-10-28",
      targetAt: "2026-12-14",
      lastActiveAt: "2026-11-22",
      nextFollowUpAt: "2026-12-05",
      contractId: "",
      contractClause: "",
      folderPath: "08-研发与交付",
      loggedHours: 15.0,
      summary: "已提交历史跨月退单差异表，等待财务部确认差额调账口径。",
      sources: [],
      subActions: [],
      activities: []
    },
    {
      id: "WI-039",
      title: "掌上采购小程序终验全套材料整理签章",
      type: "任务",
      status: "未开始",
      priority: "P1",
      primaryProjectId: "P-030",
      relatedProjectIds: [],
      ownerId: "U-06",
      assigneeIds: ["U-06", "U-05"],
      proposedAt: "2026-12-01",
      targetAt: "2026-12-15",
      lastActiveAt: "2026-12-01",
      nextFollowUpAt: "2026-12-06",
      contractId: "",
      contractClause: "",
      folderPath: "11-验收与移交",
      loggedHours: 2.0,
      summary: "待赵静与孙鹏按17类验收清单补全用户手册与试运行总结报告。",
      sources: [],
      subActions: [],
      activities: []
    }
  ],

  // Meetings with audio timestamps, transcript, @mentions, #item links, and AI candidates
  meetings: [
    {
      id: "MTG-006",
      title: "外部数据采购与价格监控专题会",
      date: "2026-12-03",
      timeRange: "14:00 - 15:25",
      projectId: "P-001",
      relatedProjectIds: ["P-003", "P-022"],
      attendees: ["U-ME", "U-01", "U-03", "U-09", "U-11"],
      audioFile: "2026-12-03_外部数据采购专题会_录音.m4a",
      audioDurationSec: 5100,
      folderPath: "07-会议记录/2026-12-03_外部数据采购专题会",
      transcript: [
        { ts: "08:14", speaker: "刘处长 (甲方)", text: "外部商品价格监控我们不能只接一家静态月报，办公耗材和IT数码价格波动太快，至少要看周更甚至日更接口。" },
        { ts: "19:45", speaker: "李薇", text: "目前初步调研的三家里，A和B有标准SKU匹配，但C家的实时电商比价接口价格最低，不过他们缺乏集团标准编码映射。" },
        { ts: "34:10", speaker: "秦经理", text: "那这样，@李薇 这周五前再补充两家主流比价服务商的实时API报价和SLA清单，重点对齐数据更新频率；@郭明 同步看一下和我们数据治理平台主数据编码能不能打通。" },
        { ts: "48:30", speaker: "徐菲", text: "如果预算超过15万，需要走单一来源或公开比选审批流程，我这边下周需要一份立项预算测算表。" }
      ],
      minutesBlocks: [
        { id: "MB-1", kind: "discussion", ts: "08:14", text: "确认价格监控数据更新频率诉求：办公耗材与通用IT品类需达到周更/准日更水平，更新到已有事项", linkedItemId: "WI-024", mentions: ["U-09"] },
        { id: "MB-2", kind: "decision", ts: "34:10", text: "决议：暂不定标，由 @李薇 补齐D、E两家比价服务商API报价，并同步在 #WI-024 下推进。", linkedItemId: "WI-024", mentions: ["U-01"] },
        { id: "MB-3", kind: "action", ts: "34:10", text: "跨项目协同：验证外部商品标准库与集团数据治理平台UNSPSC主数据映射可行性。", linkedItemId: "WI-033", mentions: ["U-10"], resolved: false },
        { id: "MB-4", kind: "action", ts: "48:30", text: "输出《外部数据采购立项预算测算表》交由 @徐菲 核对采购方式门槛。", linkedItemId: "WI-024", mentions: ["U-11"], resolved: false }
      ],
      aiCandidates: [
        { id: "AIC-1", text: "补齐 D、E 两家实时比价服务商 API 报价与 SLA 对比", ownerId: "U-01", targetItemId: "WI-024", mode: "append_subaction", accepted: false },
        { id: "AIC-2", text: "建立专项《外部数据采购立项预算测算表》（超15万触发公开比选）", ownerId: "U-11", targetItemId: null, mode: "new_item", accepted: false }
      ]
    },
    {
      id: "MTG-005",
      title: "人保e采二期初验准备与遗留缺陷收敛会",
      date: "2026-12-02",
      timeRange: "15:00 - 16:15",
      projectId: "P-001",
      relatedProjectIds: ["P-014"],
      attendees: ["U-ME", "U-04", "U-05", "U-06", "U-11"],
      audioFile: "2026-12-02_二期初验准备会.m4a",
      audioDurationSec: 4500,
      folderPath: "07-会议记录/2026-12-02_初验准备会",
      transcript: [
        { ts: "05:20", speaker: "赵静", text: "18个试运行问题已经闭环16个，剩下2个是批量导出PDF卡顿和审批意见换行错位。" },
        { ts: "21:10", speaker: "孙鹏", text: "PDF卡顿其实是DLP防泄密客户端拦截了浏览器无头打印，@黄涛 已经提了加白申请，卡在安全审批。" }
      ],
      minutesBlocks: [
        { id: "MB-51", kind: "discussion", ts: "05:20", text: "初验问题清单收口至最后2项，更新至", linkedItemId: "WI-027", mentions: ["U-05"] },
        { id: "MB-52", kind: "action", ts: "21:10", text: "催办 @黄涛 加急审批DLP白名单例外，避免影响下周初验演示。", linkedItemId: "WI-035", mentions: ["U-12"], resolved: false },
        { id: "MB-53", kind: "action", ts: "38:00", text: "@赵静 与 @孙鹏 周五前补全用户手册及试运行问题闭环确认单。", linkedItemId: "WI-027", mentions: ["U-05", "U-06"], resolved: false }
      ],
      aiCandidates: []
    },
    {
      id: "MTG-004",
      title: "统一用户中心存量账号冲突治理专题会",
      date: "2026-11-24",
      timeRange: "10:00 - 11:30",
      projectId: "P-002",
      relatedProjectIds: ["P-001", "P-003"],
      attendees: ["U-ME", "U-02", "U-10", "U-12"],
      audioFile: "2026-11-24_账号迁移专题会.m4a",
      audioDurationSec: 5400,
      folderPath: "07-会议记录/2026-11-24_账号迁移专题会",
      transcript: [
        { ts: "12:00", speaker: "陈志远", text: "全集团扫描出420条兼职/调岗重号，自动合并不安全，必须人资部门书面定规则。" }
      ],
      minutesBlocks: [
        { id: "MB-41", kind: "decision", ts: "12:00", text: "暂停自动合并脚本，待 @秦经理 升级沟通 @张总 后再执行。", linkedItemId: "WI-028", mentions: ["U-ME", "U-08"], resolved: false }
      ],
      aiCandidates: []
    },
    {
      id: "MTG-003",
      title: "掌上采购小程序合规与功能边界评审会",
      date: "2026-11-12",
      timeRange: "14:30 - 15:40",
      projectId: "P-030",
      relatedProjectIds: ["P-001"],
      attendees: ["U-ME", "U-07", "U-12"],
      audioFile: "2026-11-12_合规评审会.m4a",
      audioDurationSec: 4200,
      folderPath: "07-会议记录/2026-11-12_合规评审会",
      transcript: [
        { ts: "18:05", speaker: "黄涛", text: "企业内部采购平台不得引入类似C端裂变抽奖机制，存在资金及审计合规风险。" }
      ],
      minutesBlocks: [
        { id: "MB-31", kind: "decision", ts: "18:05", text: "正式否决积分抽奖裂变功能，对 #WI-030 执行终止并保留依据。", linkedItemId: "WI-030", mentions: ["U-12", "U-07"], resolved: true }
      ],
      aiCandidates: []
    },
    {
      id: "MTG-001",
      title: "7月集团信息化项目月度经营调度会",
      date: "2026-07-10",
      timeRange: "09:30 - 11:45",
      projectId: "P-001",
      relatedProjectIds: ["P-030"],
      attendees: ["U-ME", "U-08", "U-09", "U-01"],
      audioFile: "2026-07-10_月度经营会.m4a",
      audioDurationSec: 8100,
      folderPath: "07-会议记录/2026-07-10_月度经营会",
      transcript: [
        { ts: "14:22", speaker: "张总", text: "人保e采后续要重点解决‘商品价格不透明’问题，能不能采买外部标准商品库和比价行情，你们先去摸一下。" }
      ],
      minutesBlocks: [
        { id: "MB-11", kind: "discussion", ts: "14:22", text: "张总提出外部商品价格监控设想，成为 #WI-024 原始起点。", linkedItemId: "WI-024", mentions: ["U-08"], resolved: true }
      ],
      aiCandidates: []
    }
  ],

  // Contracts & Clauses + 4-Zone Staged Payment Milestones (Strict separation of Application Docs vs Payment Vouchers)
  contracts: [
    {
      id: "CT-2026-01",
      code: "PICC-HT-2026-008",
      name: "人保 e采商城二期及智能采购平台开发合同",
      projectId: "P-001",
      counterparty: "人保电子商务有限公司",
      amount: 2480000,
      signedAt: "2026-03-15",
      status: "履约中",
      clauses: [
        { code: "第3.1条", title: "商城核心交易与大宗集采工作台改造", note: "涵盖订单拆单、协议定价与审批流对接" },
        { code: "第4.2条", title: "外部商品价格合规监测数据源扩展", note: "系统须预留第三方外部商品标准库与行情监控接入能力（对应 WI-024）" },
        { code: "第7.3条", title: "系统试运行与初验条件", note: "完成全量测试用例且试运行问题闭环率≥95%（对应 WI-027）" }
      ],
      payments: [
        {
          stage: "第1期 · 合同首付款 (30%)",
          amount: 744000,
          status: "已到账",
          condition: { text: "合同双签盖章生效 & 项目组人员进场启动", linkedItemId: "", met: true },
          applicationDocs: [
            { name: "首付款付款申请函_盖章.pdf", ready: true, fileId: "FL-031" },
            { name: "增值税专用发票(74.4万)_00182.pdf", ready: true, fileId: "FL-032" }
          ],
          paymentRecord: { invoiceDate: "2026-03-22", paidDate: "2026-04-02", paidAmount: 744000, remaining: 0 },
          vouchers: [
            { name: "中国银行电子回单_首付款744000.png", verifiedAt: "2026-04-03", refNo: "BOC-20260402-9912" }
          ]
        },
        {
          stage: "第2期 · 初验里程碑款 (40%)",
          amount: 992000,
          status: "材料准备中",
          condition: { text: "完成软件测试报告并签署《试运行问题闭环确认单》", linkedItemId: "WI-027", met: false },
          applicationDocs: [
            { name: "二期系统初验申请表_草稿.docx", ready: true, fileId: "FL-033" },
            { name: "试运行问题闭环确认单(待甲方签字)", ready: false, fileId: "" },
            { name: "初验工作量及测试报告附件包", ready: true, fileId: "FL-081" }
          ],
          paymentRecord: { invoiceDate: "尚未开票", paidDate: "—", paidAmount: 0, remaining: 992000 },
          vouchers: []
        },
        {
          stage: "第3期 · 终验验收款 (20%)",
          amount: 496000,
          status: "未触发",
          condition: { text: "稳定试运行满3个月 & 17类验收文档全部归档签字", linkedItemId: "", met: false },
          applicationDocs: [
            { name: "项目终验报告（模板待填）", ready: false, fileId: "" },
            { name: "源代码清单及运维移交确认单", ready: false, fileId: "" }
          ],
          paymentRecord: { invoiceDate: "尚未开票", paidDate: "—", paidAmount: 0, remaining: 496000 },
          vouchers: []
        },
        {
          stage: "第4期 · 质保尾款 (10%)",
          amount: 248000,
          status: "未触发",
          condition: { text: "终验满12个月无重大遗留故障", linkedItemId: "", met: false },
          applicationDocs: [
            { name: "质保期满服务评价表", ready: false, fileId: "" }
          ],
          paymentRecord: { invoiceDate: "尚未开票", paidDate: "—", paidAmount: 0, remaining: 248000 },
          vouchers: []
        }
      ]
    },
    {
      id: "CT-2026-02",
      code: "PICC-HT-2026-021",
      name: "集团统一用户中心与SSO改造技术服务合同",
      projectId: "P-002",
      counterparty: "集团信息科技部",
      amount: 1360000,
      signedAt: "2026-04-10",
      status: "履约中",
      clauses: [
        { code: "第3.1条", title: "存量身份数据平滑迁移与冲突治理", note: "对应 WI-028 当前阻塞项" },
        { code: "第5.1条", title: "国密SM2/SM4单点登录协议支持", note: "满足等保三级要求" }
      ],
      payments: [
        {
          stage: "第1期 · 架构设计通过款 (30%)",
          amount: 408000,
          status: "已到账",
          condition: { text: "概要设计与安全评审签字", linkedItemId: "", met: true },
          applicationDocs: [{ name: "架构评审纪要签字扫描件.pdf", ready: true, fileId: "" }],
          paymentRecord: { invoiceDate: "2026-05-10", paidDate: "2026-05-24", paidAmount: 408000, remaining: 0 },
          vouchers: [{ name: "工商银行回单_408000.pdf", verifiedAt: "2026-05-25", refNo: "ICBC-20260524-311" }]
        },
        {
          stage: "第2期 · 灰度割接上线款 (50%)",
          amount: 680000,
          status: "条件阻塞",
          condition: { text: "完成全部存量组织账号清洗及SSO切流", linkedItemId: "WI-028", met: false },
          applicationDocs: [{ name: "切流上线验证报告", ready: false, fileId: "" }],
          paymentRecord: { invoiceDate: "尚未开票", paidDate: "—", paidAmount: 0, remaining: 680000 },
          vouchers: []
        }
      ]
    }
  ],

  // Local Files mapped directly to real disk paths (Zero NAS duplication, multi-object references)
  files: [
    {
      id: "FL-01",
      name: "外部数据服务商比选方案与报价表_v3.xlsx",
      ext: "xlsx",
      size: "428 KB",
      modifiedAt: "2026-12-03 17:10",
      projectId: "P-001",
      folder: "06-事项资料",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\06-事项资料\\26-11-16_外部数据采购\\外部数据服务商比选方案与报价表_v3.xlsx",
      status: "ok",
      linkedItemIds: ["WI-024", "WI-033"],
      linkedMeetingIds: ["MTG-006"],
      acceptanceCode: "",
      previewKind: "table",
      previewData: [
        ["服务商名称", "数据覆盖率", "更新频率", "标准SKU映射", "年费报价(万)", "初步结论"],
        ["数智商品通 (A)", "92%", "T+1 日更", "支持UNSPSC", "18.5", "功能全，超15万需公开比选"],
        ["采翼行情云 (B)", "86%", "周更", "部分需定制", "14.2", "性价比高，待补SLA赔付条款"],
        ["慧眼比价API (C)", "79%", "实时API", "无标准编码", "11.0", "价格最低，需联动数据治理清洗"]
      ]
    },
    {
      id: "FL-02",
      name: "人保e采二期_外部采购专项需求说明书.docx",
      ext: "docx",
      size: "1.12 MB",
      modifiedAt: "2026-11-21 15:40",
      projectId: "P-001",
      folder: "06-事项资料",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\06-事项资料\\26-11-16_外部数据采购\\人保e采二期_外部采购专项需求说明书.docx",
      status: "ok",
      linkedItemIds: ["WI-024"],
      linkedMeetingIds: ["MTG-006"],
      acceptanceCode: "03",
      previewKind: "doc",
      previewText: "1. 建设背景：依据7月集团月度经营会指示及主合同第4.2条约定，为解决协议供货价格偏离度难核查问题，引入第三方比价及商品标准库。\n2. 核心范围：覆盖办公耗材、通用IT设备、劳保用品三大高频类目...\n3. 非功能要求：单次比价API响应 <= 350ms，支持本地缓存兜底。"
    },
    {
      id: "FL-03",
      name: "2026-12-03_外部数据采购专题会_录音.m4a",
      ext: "m4a",
      size: "24.6 MB",
      modifiedAt: "2026-12-03 15:32",
      projectId: "P-001",
      folder: "07-会议记录",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\07-会议记录\\2026-12-03_外部数据采购专题会\\2026-12-03_外部数据采购专题会_录音.m4a",
      status: "ok",
      linkedItemIds: ["WI-024", "WI-033"],
      linkedMeetingIds: ["MTG-006"],
      acceptanceCode: "",
      previewKind: "audio",
      previewText: "本地原生录音文件 · 时长 01:25:00 · 已挂载语音转文字过程稿 (4段关键发言已建立时间锚点)"
    },
    {
      id: "FL-04",
      name: "消费帮扶县域助农复盘数据分析_v2.xlsx",
      ext: "xlsx",
      size: "612 KB",
      modifiedAt: "2026-12-03 18:05",
      projectId: "P-001",
      folder: "06-事项资料",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\06-事项资料\\2026-12-03_消费帮扶复盘\\消费帮扶县域助农复盘数据分析_v2.xlsx",
      status: "ok",
      linkedItemIds: ["WI-025"],
      linkedMeetingIds: [],
      acceptanceCode: "",
      previewKind: "table",
      previewData: [
        ["帮扶县域", "上架SKU", "全年订单额(万)", "复购率", "待改进问题"],
        ["陕西富平助农馆", "84", "312.4", "41.2%", "生鲜冷链包装破损偏高"],
        ["江西兴国茶油馆", "39", "198.7", "36.8%", "旺季库存预警延迟"],
        ["甘肃会宁杂粮馆", "52", "164.0", "29.5%", "缺少组合礼盒SKU"]
      ]
    },
    {
      id: "FL-05",
      name: "人保e采二期_系统章程与立项批复.pdf",
      ext: "pdf",
      size: "3.4 MB",
      modifiedAt: "2026-02-18 10:20",
      projectId: "P-001",
      folder: "04-项目档案",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\04-项目档案\\01-项目章程\\人保e采二期_系统章程与立项批复.pdf",
      status: "ok",
      linkedItemIds: [],
      linkedMeetingIds: [],
      acceptanceCode: "01",
      previewKind: "doc",
      previewText: "【项目档案 · 验收清单第01项】\n项目名称：人保e采商城二期建设项目\n立项编号：PICC-LX-2026-014\n批准人：张总 / 集团信息化委员会"
    },
    {
      id: "FL-06",
      name: "人保e采二期_工作说明书(SOW).docx",
      ext: "docx",
      size: "1.8 MB",
      modifiedAt: "2026-03-10 14:12",
      projectId: "P-001",
      folder: "04-项目档案",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\04-项目档案\\02-工作说明书\\人保e采二期_工作说明书(SOW).docx",
      status: "ok",
      linkedItemIds: [],
      linkedMeetingIds: [],
      acceptanceCode: "02",
      previewKind: "doc",
      previewText: "工作说明书 SOW 签字基线版，与主合同附件一完全一致。"
    },
    {
      id: "FL-07",
      name: "人保e采二期_软件概要设计说明书_v1.4.docx",
      ext: "docx",
      size: "4.2 MB",
      modifiedAt: "2026-05-19 16:00",
      projectId: "P-001",
      folder: "04-项目档案",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\04-项目档案\\04-概要设计说明书\\人保e采二期_软件概要设计说明书_v1.4.docx",
      status: "ok",
      linkedItemIds: [],
      linkedMeetingIds: [],
      acceptanceCode: "04",
      previewKind: "doc",
      previewText: "微服务拆分架构、外部接口网关鉴权设计及达梦数据库表结构设计基线。"
    },
    {
      id: "FL-081",
      name: "二期初验软件测试报告_签字前终稿.pdf",
      ext: "pdf",
      size: "5.8 MB",
      modifiedAt: "2026-12-01 19:22",
      projectId: "P-001",
      folder: "08-研发与交付",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\08-研发与交付\\09-测试报告\\二期初验软件测试报告_签字前终稿.pdf",
      status: "ok",
      linkedItemIds: ["WI-027"],
      linkedMeetingIds: ["MTG-005"],
      acceptanceCode: "09",
      previewKind: "doc",
      previewText: "用例总数：486条 | 通过：484条 | 遗留待回归：2条（PDF防泄密兼容、审批换行）。测试结论：基本满足试运行准入，待2项复验后正式签署。"
    },
    {
      id: "FL-082",
      name: "人保e采二期_测试计划_v2.docx",
      ext: "docx",
      size: "920 KB",
      modifiedAt: "2026-09-10 11:15",
      projectId: "P-001",
      folder: "08-研发与交付",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\08-研发与交付\\07-测试计划\\人保e采二期_测试计划_v2.docx",
      status: "ok",
      linkedItemIds: ["WI-027"],
      linkedMeetingIds: [],
      acceptanceCode: "07",
      previewKind: "doc",
      previewText: "涵盖功能测试、接口压测、国密安全渗透测试及信创浏览器兼容矩阵。"
    },
    {
      id: "FL-083",
      name: "系统安装部署手册_达梦信创版.docx",
      ext: "docx",
      size: "2.1 MB",
      modifiedAt: "2026-11-29 14:40",
      projectId: "P-001",
      folder: "08-研发与交付",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\08-研发与交付\\10-安装部署手册\\系统安装部署手册_达梦信创版.docx",
      status: "ok",
      linkedItemIds: ["WI-032", "WI-027"],
      linkedMeetingIds: [],
      acceptanceCode: "10",
      previewKind: "doc",
      previewText: "含银河麒麟V10 + 东方通TongWeb + 达梦DM8生产环境一键部署脚本说明。"
    },
    {
      id: "FL-084",
      name: "人保e采_2026_W48_项目周报.docx",
      ext: "docx",
      size: "310 KB",
      modifiedAt: "2026-11-29 18:00",
      projectId: "P-001",
      folder: "10-汇报与沟通",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\10-汇报与沟通\\人保e采_2026_W48_项目周报.docx",
      status: "ok",
      linkedItemIds: ["WI-037"],
      linkedMeetingIds: [],
      acceptanceCode: "",
      previewKind: "doc",
      previewText: "上周重点完成初验测试问题收敛及消费帮扶数据拉取。"
    },
    {
      id: "FL-031",
      name: "首付款付款申请函_盖章.pdf",
      ext: "pdf",
      size: "1.4 MB",
      modifiedAt: "2026-03-22 10:00",
      projectId: "P-001",
      folder: "03-合同与付款",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\03-合同与付款\\第1期首付款\\首付款付款申请函_盖章.pdf",
      status: "ok",
      linkedItemIds: [],
      linkedMeetingIds: [],
      acceptanceCode: "",
      previewKind: "doc",
      previewText: "第1期合同首付款（30%，¥744,000）正式请款申请材料。"
    },
    {
      id: "FL-032",
      name: "增值税专用发票(74.4万)_00182.pdf",
      ext: "pdf",
      size: "490 KB",
      modifiedAt: "2026-03-22 14:15",
      projectId: "P-001",
      folder: "03-合同与付款",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\03-合同与付款\\第1期首付款\\增值税专用发票(74.4万)_00182.pdf",
      status: "ok",
      linkedItemIds: [],
      linkedMeetingIds: [],
      acceptanceCode: "",
      previewKind: "doc",
      previewText: "发票号码：00182941 | 含税金额：¥744,000.00 | 状态：已核销到账。"
    },
    {
      id: "FL-033",
      name: "二期系统初验申请表_草稿.docx",
      ext: "docx",
      size: "220 KB",
      modifiedAt: "2026-12-02 16:40",
      projectId: "P-001",
      folder: "03-合同与付款",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\03-合同与付款\\第2期初验款\\二期系统初验申请表_草稿.docx",
      status: "ok",
      linkedItemIds: ["WI-027"],
      linkedMeetingIds: ["MTG-005"],
      acceptanceCode: "",
      previewKind: "doc",
      previewText: "第2期初验里程碑款（40%，¥992,000）申请表单草稿，待补签《试运行问题闭环确认单》。"
    },
    {
      id: "FL-991",
      name: "2026-12-03_微信群领导截图_西南帮扶要求.png",
      ext: "png",
      size: "860 KB",
      modifiedAt: "2026-12-04 09:40",
      projectId: "P-001",
      folder: "99-未归档",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\99-未归档\\2026-12-03_微信群领导截图_西南帮扶要求.png",
      status: "unfiled",
      linkedItemIds: [],
      linkedMeetingIds: [],
      acceptanceCode: "",
      previewKind: "doc",
      previewText: "【99-未归档 · Chokidar 自动感知新文件】\n来源：今日早间刚拖入本地未归档目录。建议归入 [06-事项资料/消费帮扶复盘] 并关联 WI-025。"
    },
    {
      id: "FL-992",
      name: "外部比价服务商D_API技术白皮书_初版.pdf",
      ext: "pdf",
      size: "3.1 MB",
      modifiedAt: "2026-12-03 20:10",
      projectId: "P-001",
      folder: "99-未归档",
      diskPath: "D:\\7_Job\\01_人保e采商城二期\\99-未归档\\外部比价服务商D_API技术白皮书_初版.pdf",
      status: "missing",
      missingHint: "本地检测原路径文件已移动或被外部重命名（疑似改名为 `服务商D_实时比价API说明书_v2.pdf`）",
      candidateNewPath: "D:\\7_Job\\01_人保e采商城二期\\06-事项资料\\26-11-16_外部数据采购\\服务商D_实时比价API说明书_v2.pdf",
      linkedItemIds: ["WI-024"],
      linkedMeetingIds: ["MTG-006"],
      acceptanceCode: "",
      previewKind: "doc",
      previewText: "⚠ 路径失效告警：文件原在 99-未归档，磁盘扫描发现目录中已移走。业务关联 (WI-024 / MTG-006) 仍通过稳定 ResourceID 保留完整，点击修复定位即可恢复打开！"
    }
  ],

  // Daily / Weekly Worklogs (Unified source for Daily, Weekly, Monthly & Man-days: 8h = 1人天)
  worklogs: [
    { id: "WL-01", date: "2026-12-04", projectId: "P-001", itemId: "WI-024", personId: "U-ME", hours: 2.5, note: "梳理三家外部比价服务商差异，准备下午与刘处长二次沟通材料" },
    { id: "WL-02", date: "2026-12-04", projectId: "P-002", itemId: "WI-028", personId: "U-ME", hours: 1.5, note: "起草420条存量账号冲突裁决请示签报给张总" },
    { id: "WL-03", date: "2026-12-04", projectId: "", itemId: "", personId: "U-ME", hours: 1.0, note: "跨项目早会站会协调及收件箱待办分派（日常项目管理工时）" },
    { id: "WL-04", date: "2026-12-03", projectId: "P-001", itemId: "WI-024", personId: "U-ME", hours: 3.0, note: "主持外部数据采购专题会并输出会议行动项" },
    { id: "WL-05", date: "2026-12-03", projectId: "P-001", itemId: "WI-025", personId: "U-ME", hours: 2.0, note: "核对消费帮扶省分采购数据口径及复盘提纲" },
    { id: "WL-06", date: "2026-12-03", projectId: "P-001", itemId: "WI-027", personId: "U-ME", hours: 2.0, note: "盘点17类验收资料清单缺口，补充部署手册归档" },
    { id: "WL-07", date: "2026-12-03", projectId: "P-004", itemId: "WI-037", personId: "U-ME", hours: 1.5, note: "整理信创周报及达梦调优进展" },
    { id: "WL-08", date: "2026-12-02", projectId: "P-003", itemId: "WI-033", personId: "U-ME", hours: 2.5, note: "亲自核对集团主数据二级商品类目映射冲突17条" },
    { id: "WL-09", date: "2026-12-02", projectId: "P-001", itemId: "WI-027", personId: "U-ME", hours: 2.5, note: "参加二期初验准备会，跟踪2个缺陷闭环" },
    { id: "WL-10", date: "2026-12-02", projectId: "P-006", itemId: "", personId: "U-ME", hours: 1.5, note: "易招标年度运维季度结算单审核沟通" },
    { id: "WL-11", date: "2026-12-01", projectId: "P-007", itemId: "WI-031", personId: "U-ME", hours: 3.0, note: "评审供应商红黄牌算分阈值规则" },
    { id: "WL-12", date: "2026-12-01", projectId: "P-001", itemId: "WI-024", personId: "U-01", hours: 6.0, note: "整理三家外部数据服务商对比矩阵表" },
    { id: "WL-13", date: "2026-12-03", projectId: "P-004", itemId: "WI-032", personId: "U-13", hours: 4.5, note: "达梦DM8复合索引与慢SQL调优" },
    { id: "WL-14", date: "2026-12-03", projectId: "P-002", itemId: "WI-028", personId: "U-02", hours: 5.0, note: "核查SSO灰度切流冲突账号明细表" }
  ],

  reportSnapshots: [
    {
      id: "RPT-W48",
      period: "2026-W48 (11/23 - 11/29)",
      title: "跨项目周报快照 · 2026第48周",
      frozenAt: "2026-11-29 18:30",
      totalHours: 41.5,
      summary: "上周累计投入 5.19 人天：重点推进人保e采初验测试收敛、消费帮扶数据拉取及统一用户中心冲突账号导出。遗留风险：420条账号规则需张总拍板。"
    }
  ]
};
