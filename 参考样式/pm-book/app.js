(function () {
  "use strict";

  const STORAGE_KEY = "pmbook_workspace_state_v1";
  const TODAY = window.PMBOOK_TODAY || "2026-12-04";

  // --------------------------------------------------------------------------
  // State Initialization & Persistence
  // --------------------------------------------------------------------------
  function cloneSeed() {
    return JSON.parse(JSON.stringify(window.PMBOOK_SEED));
  }

  function createInitialUIState() {
    return {
      theme: "light",
      railCollapsed: false,
      aiOpen: false,
      cliOpen: false,
      inspectorWidth: 480,
      cockpitViewMode: "matrix", // matrix | cards
      cockpitOnlyAlert: false,
      projectsRoleFilter: "全部",
      projectsHealthFilter: "全部",
      projectsSearch: "",
      itemsStatusFilter: "active", // active | stale | confirm | paused | terminated | done | all
      itemsTypeFilter: "全部",
      itemsSearch: "",
      selectedMeetingId: "MTG-006",
      meetingTranscriptOpen: true,
      meetingAudioPlaying: false,
      meetingAudioPos: 19,
      selectedFileFolder: "06-事项资料",
      selectedFileId: "FL-01",
      filesViewMode: "opus", // opus | acceptance
      selectedContractId: "CT-2026-01",
      worklogDateFilter: TODAY,
      aiMessages: [
        {
          role: "assistant",
          html: "我是 <strong>PM Book 项目记忆助手</strong>（仅作为辅助整理与历史追溯，不擅自改状态或编造工时）。你可以直接向我提问跨项目历史脉络，或一键盘点缺口。"
        }
      ],
      cliLines: [
        "PM Book Local Core CLI v1.0 (Unified Operations · Shared SQLite Engine)",
        "输入 `help` 查看可用命令，或点击下方快捷指令测试 GUI/CLI 同源数据。"
      ],
      tabs: [
        { id: "TAB-1", title: "指挥中心", route: "cockpit", projectId: null, inspector: null },
        { id: "TAB-2", title: "人保e采 · 事项", route: "items", projectId: "P-001", inspector: { type: "item", id: "WI-024", subTab: "overview" } },
        { id: "TAB-3", title: "本地资料映射", route: "files", projectId: "P-001", inspector: null }
      ],
      activeTabId: "TAB-1"
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.data && parsed.ui) {
          return parsed;
        }
      }
    } catch (e) {
      // ignore corrupted localStorage
    }
    return { data: cloneSeed(), ui: createInitialUIState() };
  }

  let state = loadState();

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // ignore quota errors
    }
  }

  // --------------------------------------------------------------------------
  // Helpers & Domain Computations
  // --------------------------------------------------------------------------
  function esc(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function daysBetween(dateA, dateB) {
    if (!dateA || !dateB) return 0;
    const a = new Date(dateA.length === 7 ? dateA + "-01" : dateA);
    const b = new Date(dateB.length === 7 ? dateB + "-01" : dateB);
    if (isNaN(a) || isNaN(b)) return 0;
    return Math.max(0, Math.round((b - a) / 86400000));
  }

  function getProject(id) {
    return state.data.projects.find((p) => p.id === id) || null;
  }

  function getPerson(id) {
    return state.data.people.find((p) => p.id === id) || null;
  }

  function getItem(id) {
    return state.data.workItems.find((w) => w.id === id) || null;
  }

  function getContract(id) {
    return state.data.contracts.find((c) => c.id === id) || null;
  }

  function getStatusMeta(statusKey) {
    return window.PMBOOK_STATUSES.find((s) => s.key === statusKey) || { key: statusKey, tone: "slate", desc: "" };
  }

  function getActiveTab() {
    let t = state.ui.tabs.find((x) => x.id === state.ui.activeTabId);
    if (!t && state.ui.tabs.length) {
      t = state.ui.tabs[0];
      state.ui.activeTabId = t.id;
    }
    return t;
  }

  function itemMatchesProject(item, projectId) {
    if (!projectId) return true;
    return item.primaryProjectId === projectId || (item.relatedProjectIds || []).includes(projectId);
  }

  function isActiveItem(item) {
    return item.status !== "已完成" && item.status !== "已终止";
  }

  function getStaleDays(item) {
    return daysBetween(item.lastActiveAt || item.proposedAt, TODAY);
  }

  function getAgeDays(item) {
    return daysBetween(item.proposedAt, TODAY);
  }

  function isAttentionItem(item) {
    if (!isActiveItem(item)) return false;
    const stale = getStaleDays(item);
    const followDue = item.nextFollowUpAt && item.nextFollowUpAt <= TODAY;
    return item.status === "已阻塞" || item.status === "待反馈" || followDue || stale >= 14;
  }

  function getUnresolvedMeetingActions(projectId) {
    const out = [];
    for (const m of state.data.meetings) {
      if (projectId && m.projectId !== projectId && !(m.relatedProjectIds || []).includes(projectId)) continue;
      for (const blk of m.minutesBlocks) {
        if (blk.kind === "action" && !blk.resolved) {
          out.push({ meeting: m, block: blk });
        }
      }
    }
    return out;
  }

  function getPersonStats(personId) {
    const projects = state.data.projects.filter((p) => (p.members || []).some((m) => m.personId === personId));
    const items = state.data.workItems.filter(
      (w) => isActiveItem(w) && (w.ownerId === personId || (w.assigneeIds || []).includes(personId))
    );
    const waitingItems = items.filter((w) => w.status === "待反馈" || w.status === "已阻塞");
    const hours = state.data.worklogs
      .filter((wl) => wl.personId === personId)
      .reduce((acc, wl) => acc + wl.hours, 0);
    return { projects, items, waitingItems, hours };
  }

  function toast(message) {
    const stack = document.getElementById("toastStack");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3000);
  }

  // Render inline @mentions and #WI-xxx links inside rich text
  function renderRichText(text) {
    let safe = esc(text);
    safe = safe.replace(/@([^\s，。；、:：)）]+)/g, (m, name) => {
      const person = state.data.people.find((p) => p.name.startsWith(name));
      if (!person) return `<span class="mention-tag">${m}</span>`;
      return `<span class="mention-tag" data-inspect-person="${person.id}">${m}</span>`;
    });
    safe = safe.replace(/#(WI-\d+)/g, (m, id) => {
      return `<span class="item-ref-tag" data-inspect-item="${id}">${m}</span>`;
    });
    return safe;
  }

  function healthTone(h) {
    if (h === "风险") return "danger";
    if (h === "关注") return "warn";
    return "ok";
  }

  // --------------------------------------------------------------------------
  // Tab & Navigation Mutations
  // --------------------------------------------------------------------------
  function setRoute(route, projectId) {
    const tab = getActiveTab();
    const wideRoutes = new Set(["files", "meetings", "contracts", "worklogs", "projects", "inbox"]);
    if (tab.route !== route && wideRoutes.has(route)) {
      tab.inspector = null;
    }
    tab.route = route;
    if (projectId !== undefined) tab.projectId = projectId;
    tab.title = buildTabTitle(tab);
    saveState();
    renderAll();
  }

  function buildTabTitle(tab) {
    const names = {
      cockpit: "指挥中心",
      projects: "项目矩阵",
      inbox: "收件箱",
      items: "事项台账",
      meetings: "会议纪要",
      people: "人员池",
      files: "资料映射",
      contracts: "合同付款",
      worklogs: "工作工时"
    };
    const base = names[tab.route] || "工作区";
    if (tab.projectId) {
      const p = getProject(tab.projectId);
      if (p) {
        const short = p.name.length > 7 ? p.name.slice(0, 7) + "…" : p.name;
        return `${short} · ${base}`;
      }
    }
    return base;
  }

  function openNewTab(route = "cockpit", projectId = null, inspector = null) {
    const id = "TAB-" + Date.now().toString(36).slice(-5);
    const tab = { id, title: "", route, projectId, inspector };
    tab.title = buildTabTitle(tab);
    state.ui.tabs.push(tab);
    state.ui.activeTabId = id;
    saveState();
    renderAll();
  }

  function inspectEntity(type, id, subTab = "overview") {
    const tab = getActiveTab();
    tab.inspector = { type, id, subTab };
    saveState();
    renderInspector();
  }

  function closeInspector() {
    const tab = getActiveTab();
    tab.inspector = null;
    saveState();
    renderInspector();
  }

  // --------------------------------------------------------------------------
  // Shell Renderers: Titlebar Tabs, Rail, Scope, Badges
  // --------------------------------------------------------------------------
  function renderShell() {
    document.documentElement.setAttribute("data-theme", state.ui.theme);
    document.getElementById("themeIconSun").classList.toggle("hidden", state.ui.theme === "dark");
    document.getElementById("themeIconMoon").classList.toggle("hidden", state.ui.theme === "light");

    const rail = document.getElementById("navRail");
    rail.classList.toggle("collapsed", !!state.ui.railCollapsed);
    document.getElementById("btnCollapseRail").textContent = state.ui.railCollapsed ? "展开" : "收起侧栏";

    document.getElementById("btnToggleAi").classList.toggle("active", !!state.ui.aiOpen);
    document.getElementById("btnToggleCli").classList.toggle("active", !!state.ui.cliOpen);
    document.getElementById("aiDrawer").classList.toggle("hidden", !state.ui.aiOpen);
    document.getElementById("cliDrawer").classList.toggle("hidden", !state.ui.cliOpen);

    const tab = getActiveTab();

    // Render Tab Strip
    const tabStrip = document.getElementById("tabStrip");
    tabStrip.innerHTML = state.ui.tabs
      .map((t) => {
        const p = t.projectId ? getProject(t.projectId) : null;
        const dotColor = p ? p.color : "var(--accent)";
        const active = t.id === tab.id ? "active" : "";
        return `
          <div class="workspace-tab ${active}" data-switch-tab="${t.id}" role="tab" aria-selected="${t.id === tab.id}">
            <span class="tab-proj-dot" style="background:${dotColor}"></span>
            <span class="tab-title" title="${esc(t.title)}">${esc(t.title)}</span>
            ${state.ui.tabs.length > 1 ? `<button class="tab-close" data-close-tab="${t.id}" title="关闭标签">×</button>` : ""}
          </div>
        `;
      })
      .join("");

    // Render Scope Card
    const proj = tab.projectId ? getProject(tab.projectId) : null;
    const scopeDot = document.getElementById("scopeDot");
    const scopeText = document.getElementById("scopeText");
    const scopeSub = document.getElementById("scopeSubline");
    if (proj) {
      scopeDot.style.background = proj.color;
      scopeText.textContent = proj.name;
      const openCnt = state.data.workItems.filter((w) => itemMatchesProject(w, proj.id) && isActiveItem(w)).length;
      scopeSub.textContent = `${proj.myRole} · ${proj.phase} · 活跃 ${openCnt} 项`;
    } else {
      scopeDot.style.background = "var(--accent)";
      scopeText.textContent = `全部项目 (${state.data.projects.length})`;
      const leadCnt = state.data.projects.filter((p) => p.myRole === "项目经理" || p.myRole === "项目负责人").length;
      const attCnt = state.data.workItems.filter(isAttentionItem).length;
      scopeSub.textContent = `我主责 ${leadCnt} · 参与 ${state.data.projects.length - leadCnt} · 待关注 ${attCnt}`;
    }

    // Active nav button
    document.querySelectorAll("#navMenu .nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.route === tab.route);
    });

    // Dynamic Badges
    const scopedItems = state.data.workItems.filter((w) => itemMatchesProject(w, tab.projectId));
    document.getElementById("badgeAttention").textContent = state.data.workItems.filter(isAttentionItem).length;
    document.getElementById("badgeProjects").textContent = state.data.projects.length;
    document.getElementById("badgeInbox").textContent = state.data.inbox.length;
    document.getElementById("badgeItems").textContent = scopedItems.filter(isActiveItem).length;
    document.getElementById("badgeMeetingLeftovers").textContent = getUnresolvedMeetingActions(tab.projectId).length;
    document.getElementById("badgePeople").textContent = state.data.people.length;
    const fileIssues = state.data.files.filter((f) => f.status === "missing" || f.status === "unfiled").length;
    document.getElementById("badgeFileIssues").textContent = fileIssues;

    // Pinned 4 projects (keeps sidebar lean even with 32 projects)
    const pinned = state.data.projects.filter((p) => p.pinned);
    document.getElementById("pinnedProjectsList").innerHTML = pinned
      .map((p) => {
        const active = tab.projectId === p.id ? "active" : "";
        return `
          <button class="pinned-proj-btn ${active}" data-focus-project="${p.id}" title="${esc(p.name)} (${esc(p.myRole)})">
            <span class="tab-proj-dot" style="background:${p.color}"></span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${esc(p.name)}</span>
            <span class="pinned-proj-role">${esc(p.myRole.slice(0, 2))}</span>
          </button>
        `;
      })
      .join("");
  }

  // --------------------------------------------------------------------------
  // View 1: Global Command Cockpit (指挥中心 — 32+ Projects Without Overload)
  // --------------------------------------------------------------------------
  function renderCockpit() {
    const tab = getActiveTab();
    const scopedProj = tab.projectId ? getProject(tab.projectId) : null;
    const allProjs = scopedProj ? [scopedProj] : state.data.projects;

    const leadCount = state.data.projects.filter((p) => p.myRole === "项目经理" || p.myRole === "项目负责人").length;
    const activeItems = state.data.workItems.filter((w) => itemMatchesProject(w, tab.projectId) && isActiveItem(w));
    const attentionList = state.data.workItems
      .filter((w) => itemMatchesProject(w, tab.projectId) && isAttentionItem(w))
      .sort((a, b) => getStaleDays(b) - getStaleDays(a));
    const meetingLeftovers = getUnresolvedMeetingActions(tab.projectId);

    const myWeekHours = state.data.worklogs
      .filter((wl) => wl.personId === "U-ME" && (!tab.projectId || wl.projectId === tab.projectId))
      .reduce((s, x) => s + x.hours, 0);
    const teamWeekHours = state.data.worklogs
      .filter((wl) => !tab.projectId || wl.projectId === tab.projectId)
      .reduce((s, x) => s + x.hours, 0);

    // Filtered projects for cockpit matrix
    let visibleProjs = allProjs;
    if (state.ui.cockpitOnlyAlert) {
      visibleProjs = visibleProjs.filter((p) => p.health !== "正常");
    }

    const roleOrder = ["项目经理", "项目负责人", "主管", "项目参与者", "技术顾问"];

    let portfolioHtml = "";
    if (state.ui.cockpitViewMode === "cards") {
      portfolioHtml = `
        <div class="panel-body padded">
          <div class="project-card-grid">
            ${visibleProjs
              .slice(0, 12)
              .map((p) => {
                const pItems = state.data.workItems.filter((w) => itemMatchesProject(w, p.id) && isActiveItem(w));
                const pStale = pItems.filter(isAttentionItem).length;
                return `
                  <div class="proj-card" data-open-project-items="${p.id}">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                      <span style="font-weight:650;font-size:13px;display:flex;align-items:center;gap:6px">
                        <span class="tab-proj-dot" style="background:${p.color}"></span>${esc(p.name)}
                      </span>
                      <span class="pill ${healthTone(p.health)}">${esc(p.health)}</span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-muted)">
                      <span class="pill slate pill-square">${esc(p.myRole)}</span>
                      <span>${esc(p.phase)}</span>
                    </div>
                    <div class="progress-mini">
                      <div class="progress-track" style="flex:1"><div class="progress-fill ${healthTone(p.health)}" style="width:${p.progress}%"></div></div>
                      <span class="tabular" style="font-size:11px;font-weight:600">${p.progress}%</span>
                    </div>
                    <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted)">
                      <span>活跃 ${pItems.length} 项 · 预警 <strong style="color:${pStale ? "var(--warn)" : "inherit"}">${pStale}</strong></span>
                      <span class="tabular">${p.usedDays}/${p.budgetDays}人天</span>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
          ${visibleProjs.length > 12 ? `<div style="margin-top:10px;text-align:center"><button class="btn-secondary" data-nav="projects">查看全部 ${visibleProjs.length} 个项目矩阵 →</button></div>` : ""}
        </div>
      `;
    } else {
      // High-density Role-Grouped Matrix Table (ideal for 20-50 projects!)
      let rowsHtml = "";
      roleOrder.forEach((role) => {
        const grp = visibleProjs.filter((p) => p.myRole === role);
        if (!grp.length) return;
        rowsHtml += `<tr class="group-row"><td colspan="7">我的角色：${esc(role)}（${grp.length} 个项目）</td></tr>`;
        grp.slice(0, 6).forEach((p) => {
          const pItems = state.data.workItems.filter((w) => itemMatchesProject(w, p.id) && isActiveItem(w));
          const pAttn = pItems.filter(isAttentionItem).length;
          const mLeft = getUnresolvedMeetingActions(p.id).length;
          rowsHtml += `
            <tr data-open-project-items="${p.id}">
              <td>
                <div style="display:flex;align-items:center;gap:7px">
                  <span class="tab-proj-dot" style="background:${p.color}"></span>
                  <div>
                    <div style="font-weight:600">${esc(p.name)}</div>
                    <div style="font-size:11px;color:var(--text-muted)">${esc(p.client)} · ${esc(p.phase)}</div>
                  </div>
                </div>
              </td>
              <td><span class="pill ${healthTone(p.health)}">${esc(p.health)}</span></td>
              <td>
                <div class="progress-mini">
                  <div class="progress-track"><div class="progress-fill ${healthTone(p.health)}" style="width:${p.progress}%"></div></div>
                  <span class="tabular" style="font-size:11.5px">${p.progress}%</span>
                </div>
              </td>
              <td class="tabular">${pItems.length}</td>
              <td class="tabular">${pAttn ? `<span class="pill warn">${pAttn}</span>` : "0"}</td>
              <td class="tabular">${mLeft ? `<span class="pill accent">${mLeft}</span>` : "0"}</td>
              <td style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;color:var(--text-secondary)" title="${esc(p.nextMilestone)}">${esc(p.nextMilestone)}</td>
            </tr>
          `;
        });
      });

      portfolioHtml = `
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>项目与当前阶段</th>
                <th>健康度</th>
                <th>进度</th>
                <th>活跃事项</th>
                <th>需介入</th>
                <th>会遗留</th>
                <th>下一里程碑</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div style="padding:8px 12px;background:var(--bg-surface-2);border-top:1px solid var(--border-hairline);display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:var(--text-muted)">
          <span>高密度视角默认按角色折叠展示重点项目，避免50个项目铺满屏幕。</span>
          <button class="text-btn" data-nav="projects">打开完整 ${state.data.projects.length} 项目矩阵 →</button>
        </div>
      `;
    }

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">${scopedProj ? esc(scopedProj.name) + " · 聚焦工作台" : "多项目全局指挥中心"}</h1>
            <span class="pill accent">${TODAY} · 第49周</span>
          </div>
          <p class="view-subtitle">站在管理者与执行者双视角掌控全局：哪些项目要介入、谁卡在哪里、哪场会议留了坑、本周人天怎么投。</p>
        </div>
        <div class="view-toolbar">
          <button class="btn-secondary" id="btnCockpitQuickCapture">⚡ 随手记一条 (⌃Space)</button>
          <button class="btn-primary" data-nav="worklogs">+ 记今日工时 (${myWeekHours.toFixed(1)}h)</button>
        </div>
      </div>

      <section class="signal-strip">
        <div class="signal-card" data-nav="projects">
          <div class="signal-top"><span>在管项目全景</span><span class="pill accent">多角色</span></div>
          <div class="signal-val">${state.data.projects.length} <span style="font-size:12px;font-weight:500;color:var(--text-muted)">个项目</span></div>
          <div class="signal-sub"><span>主责/负责 ${leadCount}</span> · <span>参与/顾问 ${state.data.projects.length - leadCount}</span></div>
        </div>
        <div class="signal-card" data-nav="items">
          <div class="signal-top"><span>长期事项与关注雷达</span><span class="pill warn">${attentionList.length} 项待介入</span></div>
          <div class="signal-val">${activeItems.length} <span style="font-size:12px;font-weight:500;color:var(--text-muted)">活跃事项</span></div>
          <div class="signal-sub"><span>跨月留存最久 147 天</span> · <span>收件箱 ${state.data.inbox.length} 待梳</span></div>
        </div>
        <div class="signal-card" data-nav="meetings">
          <div class="signal-top"><span>会议遗留未闭环</span><span class="pill danger">待跟踪</span></div>
          <div class="signal-val">${meetingLeftovers.length} <span style="font-size:12px;font-weight:500;color:var(--text-muted)">条行动</span></div>
          <div class="signal-sub"><span>来自 ${state.data.meetings.length} 场已录纪要会议</span></div>
        </div>
        <div class="signal-card" data-nav="worklogs">
          <div class="signal-top"><span>本周已记录投入</span><span class="pill ok">8h = 1人天</span></div>
          <div class="signal-val">${(teamWeekHours / 8).toFixed(1)} <span style="font-size:12px;font-weight:500;color:var(--text-muted)">人天</span></div>
          <div class="signal-sub"><span>本人 ${myWeekHours.toFixed(1)}h (${(myWeekHours / 8).toFixed(2)}人天)</span></div>
        </div>
      </section>

      <div class="cockpit-grid">
        <div>
          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>项目全景矩阵</span>
                <span class="pill slate">${visibleProjs.length}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px">
                <button class="seg-btn ${state.ui.cockpitOnlyAlert ? "active" : ""}" id="btnToggleCockpitAlert" style="border:1px solid var(--border-hairline)">仅看风险/关注</button>
                <div class="seg-group">
                  <button class="seg-btn ${state.ui.cockpitViewMode === "matrix" ? "active" : ""}" data-cockpit-mode="matrix">矩阵表</button>
                  <button class="seg-btn ${state.ui.cockpitViewMode === "cards" ? "active" : ""}" data-cockpit-mode="cards">卡片</button>
                </div>
              </div>
            </div>
            ${portfolioHtml}
          </div>

          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>跨项目会议遗留行动项</span>
                <span class="pill warn">${meetingLeftovers.length}</span>
              </div>
              <button class="text-btn" data-nav="meetings">进入会议中心 →</button>
            </div>
            <div class="panel-body">
              ${
                meetingLeftovers.length
                  ? meetingLeftovers
                      .map(({ meeting, block }) => {
                        const p = getProject(meeting.projectId);
                        const elapsed = daysBetween(meeting.date, TODAY);
                        return `
                          <div class="radar-item" data-open-meeting="${meeting.id}">
                            <div style="min-width:0;flex:1">
                              <div style="font-size:12.5px;font-weight:500">${renderRichText(block.text)}</div>
                              <div class="radar-meta">
                                <span class="pill slate pill-square">${esc(p ? p.name : "")}</span>
                                <span>出自：${esc(meeting.title)} (${meeting.date})</span>
                                <span style="color:${elapsed >= 7 ? "var(--warn)" : "var(--text-muted)"}">已过 ${elapsed} 天</span>
                              </div>
                            </div>
                            <button class="btn-secondary" style="height:24px;font-size:11px;flex-shrink:0" data-resolve-block="${meeting.id}::${block.id}">✓ 已落实</button>
                          </div>
                        `;
                      })
                      .join("")
                  : `<div style="padding:18px;text-align:center;color:var(--text-muted)">当前范围内会议行动项均已闭环</div>`
              }
            </div>
          </div>
        </div>

        <div>
          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>注意力雷达 · 长期事项与停滞提醒</span>
                <span class="pill warn">${attentionList.length}</span>
              </div>
              <button class="text-btn" data-nav="items">全部台账 →</button>
            </div>
            <div class="panel-body">
              ${attentionList
                .slice(0, 7)
                .map((w) => {
                  const p = getProject(w.primaryProjectId);
                  const owner = getPerson(w.ownerId);
                  const stale = getStaleDays(w);
                  const age = getAgeDays(w);
                  const sm = getStatusMeta(w.status);
                  return `
                    <div class="radar-item" data-inspect-item="${w.id}">
                      <div style="min-width:0;flex:1">
                        <div style="display:flex;align-items:center;gap:6px">
                          <span class="mono" style="font-size:11px;color:var(--text-muted)">${w.id}</span>
                          <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(w.title)}</span>
                        </div>
                        <div class="radar-meta">
                          <span class="pill ${sm.tone}">${w.status}</span>
                          <span>${esc(p ? p.name : "")}</span>
                          <span>@ ${esc(owner ? owner.name.split(" ")[0] : "待定")}</span>
                          <span>存续 ${age}天</span>
                          <span style="color:${stale >= 14 ? "var(--danger)" : "var(--warn)"};font-weight:600">${stale}天未推进</span>
                        </div>
                      </div>
                      <button class="btn-ghost" style="height:24px;font-size:11px;flex-shrink:0" data-quick-bump="${w.id}" title="快速追加今日跟进">+ 推进</button>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-head">
              <div class="panel-title">
                <span>共享人员池 · 跨项目投入脉冲</span>
              </div>
              <button class="text-btn" data-nav="people">全部 ${state.data.people.length} 人 →</button>
            </div>
            <div class="panel-body">
              ${state.data.people
                .filter((p) => !p.external)
                .slice(0, 6)
                .map((person) => {
                  const st = getPersonStats(person.id);
                  return `
                    <div class="radar-item" data-inspect-person="${person.id}">
                      <div style="flex:1;min-width:0">
                        <div style="display:flex;align-items:center;justify-content:space-between">
                          <span style="font-weight:600">${esc(person.name)} <span style="font-weight:400;font-size:11px;color:var(--text-muted)">· ${esc(person.title)}</span></span>
                          <span class="mono tabular" style="font-size:11.5px;font-weight:600">${st.hours.toFixed(1)}h</span>
                        </div>
                        <div class="radar-meta">
                          <span>跨 <strong>${st.projects.length}</strong> 个项目</span>
                          <span>负责/参与 <strong>${st.items.length}</strong> 项</span>
                          ${st.waitingItems.length ? `<span style="color:var(--warn)">卡点/待反馈 ${st.waitingItems.length}</span>` : ""}
                        </div>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // View 2: Full 32-Project Matrix (项目矩阵)
  // --------------------------------------------------------------------------
  function renderProjects() {
    const roles = ["全部", "项目经理", "项目负责人", "主管", "项目参与者", "技术顾问"];
    const healths = ["全部", "风险", "关注", "正常"];
    const q = state.ui.projectsSearch.trim().toLowerCase();

    const filtered = state.data.projects.filter((p) => {
      if (state.ui.projectsRoleFilter !== "全部" && p.myRole !== state.ui.projectsRoleFilter) return false;
      if (state.ui.projectsHealthFilter !== "全部" && p.health !== state.ui.projectsHealthFilter) return false;
      if (q && !(p.name + p.client + p.code + p.phase).toLowerCase().includes(q)) return false;
      return true;
    });

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">全部项目矩阵</h1>
            <span class="pill accent">${filtered.length} / ${state.data.projects.length}</span>
          </div>
          <p class="view-subtitle">支持按“我在项目中的不同身份（经理/主管/实际参与者/顾问）”与健康度快速切片，点击进入项目工作上下文。</p>
        </div>
        <div class="view-toolbar">
          <input type="text" id="projSearchInput" class="mini-input" style="width:210px" placeholder="搜索项目名 / 编号 / 甲方..." value="${esc(state.ui.projectsSearch)}" />
          <select id="projHealthSelect" class="mini-select">
            ${healths.map((h) => `<option value="${h}" ${state.ui.projectsHealthFilter === h ? "selected" : ""}>健康度：${h}</option>`).join("")}
          </select>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:8px;flex-wrap:wrap">
        <div class="seg-group">
          ${roles
            .map(
              (r) => `<button class="seg-btn ${state.ui.projectsRoleFilter === r ? "active" : ""}" data-proj-role="${r}">${r}</button>`
            )
            .join("")}
        </div>
        <span style="font-size:11.5px;color:var(--text-muted)">💡 提示：点击任意项目行切换聚焦上下文，或点右侧按钮在独立标签页中打开（方便同时对比多个项目）</span>
      </div>

      <div class="panel-card">
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>项目名称 / 编号</th>
                <th>我在其中的角色</th>
                <th>当前阶段</th>
                <th>健康度</th>
                <th>进度</th>
                <th>活跃事项</th>
                <th>人天投入 (已用/预算)</th>
                <th>本地映射根目录</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map((p) => {
                  const pItems = state.data.workItems.filter((w) => itemMatchesProject(w, p.id) && isActiveItem(w)).length;
                  return `
                    <tr data-open-project-items="${p.id}">
                      <td>
                        <div style="display:flex;align-items:center;gap:7px">
                          <span class="tab-proj-dot" style="background:${p.color}"></span>
                          <div>
                            <div style="font-weight:600">${esc(p.name)} ${p.pinned ? `<span title="已固定到左侧常用">★</span>` : ""}</div>
                            <div class="mono" style="font-size:10.5px;color:var(--text-muted)">${esc(p.code)} · ${esc(p.client)}</div>
                          </div>
                        </div>
                      </td>
                      <td><span class="pill slate pill-square">${esc(p.myRole)}</span></td>
                      <td style="font-size:12px">${esc(p.phase)}</td>
                      <td><span class="pill ${healthTone(p.health)}">${esc(p.health)}</span></td>
                      <td>
                        <div class="progress-mini">
                          <div class="progress-track"><div class="progress-fill ${healthTone(p.health)}" style="width:${p.progress}%"></div></div>
                          <span class="tabular" style="font-size:11.5px">${p.progress}%</span>
                        </div>
                      </td>
                      <td class="tabular">${pItems}</td>
                      <td class="tabular">${p.usedDays} / ${p.budgetDays} 天</td>
                      <td class="mono" style="font-size:11px;color:var(--text-muted);max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(p.rootPath)}">${esc(p.rootPath)}</td>
                      <td style="white-space:nowrap" onclick="event.stopPropagation()">
                        <button class="btn-secondary" style="height:24px;font-size:11px" data-open-project-tab="${p.id}">新标签打开</button>
                      </td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // View 3: Information Inbox (随手记收件箱 — 先记录事实，再结构化)
  // --------------------------------------------------------------------------
  function renderInbox() {
    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">信息收件箱 · 待梳理信号</h1>
            <span class="pill accent">${state.data.inbox.length} 条待整理</span>
          </div>
          <p class="view-subtitle">领导随口提的想法、群聊截图、临时灵感先全部扔进这里，不强迫当场填表；梳理时再决定建为新事项、并入已有事项，或搁置。</p>
        </div>
        <div class="view-toolbar">
          <button class="btn-primary" id="btnInboxCapture">+ 随手记一条 (⌃Space)</button>
        </div>
      </div>

      <div class="panel-card">
        <div class="inline-add-bar">
          <span>⚡</span>
          <input type="text" id="inlineInboxInput" class="inline-add-input" placeholder="直接输入一句话灵感、领导要求或待跟进原话（支持 @姓名 #项目），按 Enter 立即入箱..." />
          <span class="kbd-hint"><kbd>Enter</kbd> 保存</span>
        </div>
        <div class="panel-body">
          ${
            state.data.inbox.length
              ? state.data.inbox
                  .map((sig) => {
                    const p = getProject(sig.suggestedProjectId);
                    return `
                      <div class="radar-item" style="cursor:default;padding:13px 15px">
                        <div style="flex:1;min-width:0">
                          <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;font-size:11.5px;color:var(--text-muted)">
                            <span class="mono">${sig.id}</span>
                            <span class="pill slate pill-square">${esc(sig.sourceChannel)}</span>
                            <span>${esc(sig.capturedAt)}</span>
                            ${p ? `<span class="pill accent">归属建议：${esc(p.name)}</span>` : ""}
                          </div>
                          <div style="font-size:13.5px;line-height:1.55;margin-bottom:7px">${renderRichText(sig.content)}</div>
                          <div style="font-size:11.5px;color:var(--violet);background:var(--violet-soft);padding:5px 9px;border-radius:var(--radius-sm);display:inline-flex;align-items:center;gap:6px">
                            <span>✦ ${esc(sig.aiHint)}</span>
                          </div>
                        </div>
                        <div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0">
                          <button class="btn-primary" style="height:26px;font-size:11.5px" data-triage-new="${sig.id}">转为新事项</button>
                          <button class="btn-secondary" style="height:26px;font-size:11.5px" data-triage-merge="${sig.id}">并入已有事项</button>
                          <button class="btn-ghost" style="height:24px;font-size:11px" data-triage-drop="${sig.id}">忽略归档</button>
                        </div>
                      </div>
                    `;
                  })
                  .join("")
              : `<div style="padding:36px;text-align:center;color:var(--text-muted)">收件箱已清空，所有原始信息均已结构化入账。</div>`
          }
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // View 4: Work Items Ledger (事项台账 — RAIL + 1-line inline create + multi-project)
  // --------------------------------------------------------------------------
  function renderItems() {
    const tab = getActiveTab();
    const scopedProj = tab.projectId ? getProject(tab.projectId) : null;
    const q = state.ui.itemsSearch.trim().toLowerCase();

    const scopedAll = state.data.workItems.filter((w) => itemMatchesProject(w, tab.projectId));

    const filtered = scopedAll.filter((w) => {
      const f = state.ui.itemsStatusFilter;
      if (f === "active" && !isActiveItem(w)) return false;
      if (f === "stale" && !(isActiveItem(w) && getStaleDays(w) >= 14)) return false;
      if (f === "confirm" && w.status !== "待确认" && w.status !== "待梳理") return false;
      if (f === "paused" && w.status !== "已搁置") return false;
      if (f === "terminated" && w.status !== "已终止") return false;
      if (f === "done" && w.status !== "已完成") return false;

      if (state.ui.itemsTypeFilter !== "全部" && w.type !== state.ui.itemsTypeFilter) return false;
      if (q && !(w.id + w.title + w.summary).toLowerCase().includes(q)) return false;
      return true;
    });

    const selectedItemId = tab.inspector && tab.inspector.type === "item" ? tab.inspector.id : null;

    const filterTabs = [
      { key: "active", label: `进行与活跃 (${scopedAll.filter(isActiveItem).length})` },
      { key: "stale", label: `超14天未动 (${scopedAll.filter((w) => isActiveItem(w) && getStaleDays(w) >= 14).length})` },
      { key: "confirm", label: `待确认 (${scopedAll.filter((w) => w.status === "待确认" || w.status === "待梳理").length})` },
      { key: "paused", label: `已搁置 (${scopedAll.filter((w) => w.status === "已搁置").length})` },
      { key: "terminated", label: `已终止 (${scopedAll.filter((w) => w.status === "已终止").length})` },
      { key: "done", label: `已完成 (${scopedAll.filter((w) => w.status === "已完成").length})` },
      { key: "all", label: `全部 (${scopedAll.length})` }
    ];

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">${scopedProj ? esc(scopedProj.name) + " · 事项台账" : "跨项目滚动事项台账 (RAIL)"}</h1>
            ${scopedProj ? `<button class="text-btn" id="btnShowAllProjectsItems">切回全部项目</button>` : ""}
          </div>
          <p class="view-subtitle">一个事项可跨月持续推进、关联多项目及具体合同条款；列表支持内联切换状态，输入标题按回车即建，不弹20个必填框。</p>
        </div>
        <div class="view-toolbar">
          <input type="text" id="itemsSearchInput" class="mini-input" style="width:200px" placeholder="搜索编号 / 标题 / 摘要..." value="${esc(state.ui.itemsSearch)}" />
          <select id="itemsTypeSelect" class="mini-select">
            ${["全部", "专项", "需求", "问题", "风险", "缺陷", "任务"].map((t) => `<option value="${t}" ${state.ui.itemsTypeFilter === t ? "selected" : ""}>类型：${t}</option>`).join("")}
          </select>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;flex-wrap:wrap">
        <div class="seg-group">
          ${filterTabs
            .map((ft) => `<button class="seg-btn ${state.ui.itemsStatusFilter === ft.key ? "active" : ""}" data-item-filter="${ft.key}">${ft.label}</button>`)
            .join("")}
        </div>
      </div>

      <div class="panel-card">
        <div class="inline-add-bar">
          <span class="pill accent pill-square">+ 一句话快建</span>
          <input type="text" id="inlineNewItemInput" class="inline-add-input" placeholder="在当前上下文（${scopedProj ? esc(scopedProj.name) : "默认：人保 e采商城二期"}）直接输入事项标题，按 Enter 立即创建…" />
          <span style="font-size:11px;color:var(--text-muted)">自动继承项目 · 默认待确认</span>
        </div>

        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th style="width:76px">编号</th>
                <th>事项名称与跨项目关联</th>
                <th>类型</th>
                <th>状态 (可内联切换)</th>
                <th>主责人</th>
                <th>提出 / 存续</th>
                <th>停滞天数</th>
                <th>下次跟进</th>
                <th>工时</th>
              </tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map((w) => {
                        const pp = getProject(w.primaryProjectId);
                        const owner = getPerson(w.ownerId);
                        const sm = getStatusMeta(w.status);
                        const age = getAgeDays(w);
                        const stale = getStaleDays(w);
                        const isRelOnly = tab.projectId && w.primaryProjectId !== tab.projectId;
                        return `
                          <tr class="${selectedItemId === w.id ? "selected" : ""}" data-inspect-item="${w.id}">
                            <td class="mono" style="font-size:11.5px;color:var(--text-muted);white-space:nowrap">${w.id}</td>
                            <td>
                              <div style="font-weight:600;margin-bottom:2px">${esc(w.title)}</div>
                              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:11px;color:var(--text-muted)">
                                <span class="pill slate pill-square">${esc(pp ? pp.name : "")}</span>
                                ${isRelOnly ? `<span class="pill violet pill-square">关联引入</span>` : ""}
                                ${(w.relatedProjectIds || []).length ? `<span>+关联 ${w.relatedProjectIds.length} 项目</span>` : ""}
                                ${w.contractClause ? `<span class="pill ok pill-square">合同条款</span>` : ""}
                                ${w.sources.length ? `<span>依据×${w.sources.length}</span>` : ""}
                              </div>
                            </td>
                            <td><span class="pill slate pill-square">${esc(w.type)}</span></td>
                            <td onclick="event.stopPropagation()">
                              <select class="inline-status-select pill ${sm.tone}" data-inline-status="${w.id}">
                                ${window.PMBOOK_STATUSES.map((s) => `<option value="${s.key}" ${s.key === w.status ? "selected" : ""}>${s.key}</option>`).join("")}
                              </select>
                            </td>
                            <td style="font-size:12px;white-space:nowrap">${esc(owner ? owner.name.split(" ")[0] : "—")}</td>
                            <td class="tabular" style="font-size:11.5px;white-space:nowrap">
                              <div>${w.proposedAt}</div>
                              <div style="color:var(--text-muted)">已存续 ${age} 天</div>
                            </td>
                            <td class="tabular" style="font-size:12px;white-space:nowrap">
                              ${
                                isActiveItem(w)
                                  ? `<span style="color:${stale >= 14 ? "var(--danger)" : stale >= 5 ? "var(--warn)" : "var(--text-muted)"};font-weight:${stale >= 14 ? "650" : "400"}">${stale} 天</span>`
                                  : `<span style="color:var(--text-faint)">—</span>`
                              }
                            </td>
                            <td class="tabular" style="font-size:11.5px;white-space:nowrap;color:${w.nextFollowUpAt && w.nextFollowUpAt <= TODAY && isActiveItem(w) ? "var(--danger)" : "var(--text-secondary)"}">
                              ${w.nextFollowUpAt || "—"}
                            </td>
                            <td class="mono tabular" style="font-size:11.5px;white-space:nowrap">${(w.loggedHours || 0).toFixed(1)}h</td>
                          </tr>
                        `;
                      })
                      .join("")
                  : `<tr><td colspan="9" style="text-align:center;padding:28px;color:var(--text-muted)">当前筛选条件下暂无事项</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // View 5: Meetings & Audio + Transcript + Action Extraction (会议与纪要)
  // --------------------------------------------------------------------------
  function renderMeetings() {
    const tab = getActiveTab();
    const list = state.data.meetings.filter(
      (m) => !tab.projectId || m.projectId === tab.projectId || (m.relatedProjectIds || []).includes(tab.projectId)
    );
    let current = list.find((m) => m.id === state.ui.selectedMeetingId) || list[0];
    if (current) state.ui.selectedMeetingId = current.id;

    const waveHeights = [6, 12, 9, 17, 14, 7, 19, 15, 11, 18, 20, 12, 8, 16, 13, 19, 10, 14, 17, 9, 12, 16, 11, 8, 15, 18, 13, 10, 14, 7];

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">会议中心 · 录音、纪要与事项双向打通</h1>
          </div>
          <p class="view-subtitle">会议中的每句话可直接关联已有事项（自动沉淀进该事项的历史）或转为新事项，@人员仅建立责任关系而不自动骚扰。</p>
        </div>
        <div class="view-toolbar">
          <button class="btn-primary" id="btnNewMeeting">+ 记录新会议纪要</button>
        </div>
      </div>

      <div class="meeting-layout">
        <div class="meeting-list-card">
          <div class="panel-head">
            <span class="panel-title">会议列表 (${list.length})</span>
          </div>
          ${list
            .map((m) => {
              const p = getProject(m.projectId);
              const unresolved = m.minutesBlocks.filter((b) => b.kind === "action" && !b.resolved).length;
              return `
                <div class="meeting-list-item ${current && current.id === m.id ? "active" : ""}" data-select-meeting="${m.id}">
                  <div style="font-weight:600;font-size:12.5px;margin-bottom:3px">${esc(m.title)}</div>
                  <div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--text-muted)">
                    <span>${m.date} · ${esc(p ? p.name : "")}</span>
                    ${unresolved ? `<span class="pill warn">遗留 ${unresolved}</span>` : `<span class="pill ok">已清</span>`}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>

        ${
          current
            ? `
          <div style="display:flex;flex-direction:column;gap:12px">
            <div class="panel-card" style="margin-bottom:0">
              <div class="panel-head">
                <div>
                  <div style="font-size:15px;font-weight:680">${esc(current.title)}</div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px">
                    ${current.date} ${current.timeRange} · 主项目：<strong>${esc((getProject(current.projectId) || {}).name || "")}</strong> · 目录：<code>${esc(current.folderPath)}</code>
                  </div>
                </div>
                <div style="display:flex;gap:6px">
                  <button class="btn-secondary" id="btnToggleTranscript">${state.ui.meetingTranscriptOpen ? "隐藏过程稿" : "查看录音过程稿"}</button>
                  <button class="btn-primary" id="btnAiExtractMeeting">✦ AI 提取行动项</button>
                </div>
              </div>

              <div class="panel-body padded" style="display:flex;flex-direction:column;gap:12px">
                <!-- Audio Bar -->
                <div class="audio-bar">
                  <button class="btn-secondary" style="height:26px" id="btnPlayAudio">${state.ui.meetingAudioPlaying ? "⏸ 暂停" : "▶ 播放录音"}</button>
                  <span class="mono" style="font-size:11.5px">${esc(current.audioFile)}</span>
                  <div class="waveform-bars">
                    ${waveHeights
                      .map(
                        (h, idx) =>
                          `<div class="wave-bar ${idx <= state.ui.meetingAudioPos ? "played" : ""}" data-wave-idx="${idx}" style="height:${h}px"></div>`
                      )
                      .join("")}
                  </div>
                  <span class="mono tabular" style="font-size:11px;color:var(--text-muted)">${Math.floor((state.ui.meetingAudioPos / 30) * 85)}:00 / 85:00</span>
                </div>

                <!-- Attendees -->
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px">
                  <span style="color:var(--text-muted)">参会与提及人员：</span>
                  ${current.attendees
                    .map((uid) => {
                      const u = getPerson(uid);
                      return u ? `<span class="mention-tag" data-inspect-person="${u.id}">@${esc(u.name.split(" ")[0])}</span>` : "";
                    })
                    .join("")}
                </div>

                ${
                  state.ui.meetingTranscriptOpen && current.transcript.length
                    ? `
                  <div class="section-block" style="background:var(--bg-surface-2)">
                    <div class="section-block-title">
                      <span>🎙 会议录音原始转录过程稿（点击时间戳可定位播放）</span>
                      <span style="font-weight:400;color:var(--text-muted)">本地保留原始音频与逐字稿</span>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px">
                      ${current.transcript
                        .map(
                          (tr, i) => `
                        <div style="display:flex;gap:8px;font-size:12px">
                          <button class="text-btn mono" data-jump-ts="${(i + 1) * 6}" style="flex-shrink:0">[${tr.ts}]</button>
                          <div><strong>${esc(tr.speaker)}：</strong>${renderRichText(tr.text)}</div>
                        </div>
                      `
                        )
                        .join("")}
                    </div>
                  </div>
                `
                    : ""
                }

                <!-- AI Candidates if any -->
                ${
                  current.aiCandidates && current.aiCandidates.length
                    ? `
                  <div class="section-block" style="border-color:rgba(124,58,237,0.3);background:var(--violet-soft)">
                    <div class="section-block-title" style="color:var(--violet)">
                      <span>✦ AI 从过程稿识别的候选行动项（需人工确认后才入账）</span>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:7px">
                      ${current.aiCandidates
                        .map((cand) => {
                          const owner = getPerson(cand.ownerId);
                          return `
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--bg-surface);padding:7px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-hairline)">
                              <div style="font-size:12px">
                                <div>${esc(cand.text)}</div>
                                <div style="font-size:11px;color:var(--text-muted)">建议责任人：@${esc(owner ? owner.name.split(" ")[0] : "待定")} · ${cand.targetItemId ? "建议追加到 #" + cand.targetItemId : "建议建为新事项"}</div>
                              </div>
                              ${
                                cand.accepted
                                  ? `<span class="pill ok">已确认入账</span>`
                                  : `<button class="btn-primary" style="height:24px;font-size:11px" data-accept-candidate="${current.id}::${cand.id}">确认入账</button>`
                              }
                            </div>
                          `;
                        })
                        .join("")}
                    </div>
                  </div>
                `
                    : ""
                }

                <!-- Online Minutes Blocks -->
                <div>
                  <div class="section-block-title">
                    <span>📝 结构化会议纪要与行动项（双向链接至事项台账）</span>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:7px">
                    ${current.minutesBlocks
                      .map((blk) => {
                        const kindLabel = blk.kind === "decision" ? "决议" : blk.kind === "action" ? "行动项" : "讨论";
                        const kindTone = blk.kind === "decision" ? "violet" : blk.kind === "action" ? (blk.resolved ? "ok" : "warn") : "slate";
                        return `
                          <div class="source-row" style="padding:9px 11px;align-items:flex-start">
                            <div style="flex:1">
                              <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
                                <span class="pill ${kindTone} pill-square">${kindLabel}</span>
                                <span class="mono" style="font-size:11px;color:var(--text-muted)">@${blk.ts}</span>
                                ${blk.linkedItemId ? `<span class="item-ref-tag" data-inspect-item="${blk.linkedItemId}">🔗 关联事项 ${blk.linkedItemId}</span>` : ""}
                              </div>
                              <div style="font-size:12.5px">${renderRichText(blk.text)}</div>
                            </div>
                            <div style="display:flex;gap:5px;flex-shrink:0">
                              ${
                                blk.kind === "action"
                                  ? `<button class="btn-secondary" style="height:24px;font-size:11px" data-resolve-block="${current.id}::${blk.id}">${blk.resolved ? "已闭环" : "标为已落实"}</button>`
                                  : ""
                              }
                              ${
                                !blk.linkedItemId
                                  ? `<button class="btn-primary" style="height:24px;font-size:11px" data-block-to-item="${current.id}::${blk.id}">转为事项</button>`
                                  : ""
                              }
                            </div>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                </div>

                <!-- Quick Add Minute Block -->
                <div class="progress-composer">
                  <textarea id="meetingBlockInput" placeholder="直接追加一条纪要或行动项（支持 @姓名 和 #WI-024，例如：请 @王昊 下周确认商城检索接口联调 #WI-024）..."></textarea>
                  <div style="display:flex;justify-content:space-between;align-items:center">
                    <div style="display:flex;gap:6px;align-items:center">
                      <select id="meetingBlockKind" class="mini-select">
                        <option value="action">行动项 (Action)</option>
                        <option value="decision">会议决议 (Decision)</option>
                        <option value="discussion">讨论记录 (Note)</option>
                      </select>
                      <select id="meetingBlockLinkItem" class="mini-select">
                        <option value="">不关联已有事项</option>
                        ${state.data.workItems.slice(0, 12).map((w) => `<option value="${w.id}">${w.id} · ${esc(w.title.slice(0, 16))}</option>`).join("")}
                      </select>
                    </div>
                    <button class="btn-primary" id="btnAddMeetingBlock">追加并同步到关联事项</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        `
            : ""
        }
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // View 6: Shared Global Person Pool (共享人员池 — 跨项目一人一档)
  // --------------------------------------------------------------------------
  function renderPeople() {
    const selectedPid = getActiveTab().inspector?.type === "person" ? getActiveTab().inspector.id : null;
    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">全局共享人员资源池</h1>
            <span class="pill accent">${state.data.people.length} 人（跨 32 个项目共用）</span>
          </div>
          <p class="view-subtitle">人员池全局共用、不等同于登录账号；一个人同时支撑多个项目时，点开即看他在各项目的分工、在手事项与工时投入。</p>
        </div>
        <div class="view-toolbar">
          <button class="btn-primary" id="btnAddPerson">+ 手动维护新人员</button>
        </div>
      </div>

      <div class="panel-card">
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>姓名与岗位</th>
                <th>所属部门 / 属性</th>
                <th>参与项目数及角色摘要</th>
                <th>活跃事项</th>
                <th>卡点/待反馈</th>
                <th>已记录工时</th>
              </tr>
            </thead>
            <tbody>
              ${state.data.people
                .map((person) => {
                  const st = getPersonStats(person.id);
                  const projBadges = st.projects
                    .slice(0, 3)
                    .map((p) => {
                      const mem = p.members.find((m) => m.personId === person.id);
                      return `<span class="pill slate pill-square">${esc(p.name.slice(0, 6))} (${esc(mem ? mem.role : "")})</span>`;
                    })
                    .join(" ");
                  return `
                    <tr class="${selectedPid === person.id ? "selected" : ""}" data-inspect-person="${person.id}">
                      <td>
                        <div style="font-weight:650">${esc(person.name)}</div>
                        <div style="font-size:11px;color:var(--text-muted)">${esc(person.title)}</div>
                      </td>
                      <td>
                        <span>${esc(person.dept)}</span>
                        ${person.external ? `<span class="pill violet pill-square" style="margin-left:4px">甲方/外部</span>` : ""}
                      </td>
                      <td>
                        <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
                          <strong class="tabular">${st.projects.length} 个</strong>
                          ${projBadges}
                        </div>
                      </td>
                      <td class="tabular">${st.items.length} 项</td>
                      <td class="tabular">${st.waitingItems.length ? `<span class="pill warn">${st.waitingItems.length}</span>` : "0"}</td>
                      <td class="mono tabular">${st.hours.toFixed(1)}h <span style="color:var(--text-muted);font-size:10.5px">(${(st.hours / 8).toFixed(1)}天)</span></td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // View 7: Directory Opus-Style Local Disk Mapper & 17-Item Acceptance Matrix
  // --------------------------------------------------------------------------
  function renderFiles() {
    const tab = getActiveTab();
    const projectId = tab.projectId || "P-001";
    const proj = getProject(projectId) || state.data.projects[0];
    const projFiles = state.data.files.filter((f) => f.projectId === proj.id);
    const folderFiles = projFiles.filter((f) => f.folder === state.ui.selectedFileFolder);
    const selectedFile = projFiles.find((f) => f.id === state.ui.selectedFileId) || folderFiles[0] || projFiles[0];
    if (selectedFile) state.ui.selectedFileId = selectedFile.id;

    let bodyHtml = "";
    if (state.ui.filesViewMode === "acceptance") {
      // 17-class Acceptance Checklist mapped to real files across folders
      bodyHtml = `
        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">📋 软件项目 17 类标准验收材料映射矩阵（直接引用磁盘文件，无需重复复制）</div>
            <span style="font-size:11.5px;color:var(--text-muted)">第01-05项落[项目档案] · 第06-12项落[研发与交付] · 第13-17项落[验收与移交]</span>
          </div>
          <div class="dense-table-wrap">
            <table class="dense-table">
              <thead>
                <tr>
                  <th>编号</th>
                  <th>验收材料名称</th>
                  <th>规范归属目录</th>
                  <th>是否必备</th>
                  <th>映射本地真实文件</th>
                  <th>就绪状态</th>
                </tr>
              </thead>
              <tbody>
                ${window.PMBOOK_ACCEPTANCE_CHECKLIST.map((ac) => {
                  const matched = projFiles.find((f) => f.acceptanceCode === ac.code);
                  return `
                    <tr>
                      <td class="mono">${ac.code}</td>
                      <td style="font-weight:600">${esc(ac.name)}</td>
                      <td><span class="pill slate pill-square">${esc(ac.folder)}</span></td>
                      <td>${ac.required ? `<span class="pill accent">必备</span>` : `<span style="color:var(--text-muted)">按需</span>`}</td>
                      <td>
                        ${
                          matched
                            ? `<button class="text-btn mono" data-jump-file="${matched.id}">${esc(matched.name)}</button>`
                            : `<span style="color:var(--text-faint)">暂未关联本地文件</span>`
                        }
                      </td>
                      <td>${matched ? `<span class="pill ok">已就绪</span>` : `<span class="pill ${ac.required ? "warn" : "slate"}">${ac.required ? "缺口待补" : "可裁剪"}</span>`}</td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="opus-layout">
          <!-- Left Pane: 13 Lifecycle Directories -->
          <div class="opus-pane">
            <div class="opus-pane-head">
              <span>生命周期目录 (13段)</span>
              <span class="mono" style="font-size:10.5px;color:var(--text-muted)">本地根目录</span>
            </div>
            <div class="opus-pane-scroll">
              <div style="font-size:10.5px;color:var(--text-muted);padding:3px 6px 7px;word-break:break-all" class="mono">${esc(proj.rootPath)}</div>
              ${window.PMBOOK_LIFECYCLE_FOLDERS.map((folder) => {
                const cnt = projFiles.filter((f) => f.folder === folder).length;
                const hasIssue = projFiles.some((f) => f.folder === folder && (f.status === "missing" || f.status === "unfiled"));
                return `
                  <button class="folder-node ${state.ui.selectedFileFolder === folder ? "active" : ""}" data-select-folder="${folder}">
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📁 ${esc(folder)}</span>
                    <span class="nav-badge ${hasIssue ? "danger" : ""}">${cnt}</span>
                  </button>
                `;
              }).join("")}
            </div>
          </div>

          <!-- Middle Pane: File List + Drag-Drop Simulator -->
          <div class="opus-pane">
            <div class="opus-pane-head">
              <span>${esc(state.ui.selectedFileFolder)} (${folderFiles.length} 个文件)</span>
              <div style="display:flex;gap:5px">
                <button class="btn-secondary" style="height:23px;font-size:11px" id="btnCreateItemFolder">+ 为事项建文件夹</button>
                <button class="btn-primary" style="height:23px;font-size:11px" id="btnSimFileDrop">+ 模拟拖入本地文件</button>
              </div>
            </div>
            <div class="drop-zone-banner" id="fileDropZone">
              <span>📎 从资源管理器拖入文件到此，仅建立引用不复制原件（物理文件仍留原地）</span>
              <span class="mono" style="font-size:10.5px">Chokidar 监听中</span>
            </div>
            <div class="opus-pane-scroll" style="padding:0">
              <table class="dense-table">
                <thead>
                  <tr>
                    <th>文件名</th>
                    <th>业务关联引用 (多处共用一份)</th>
                    <th>大小 / 更新</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    folderFiles.length
                      ? folderFiles
                          .map((f) => {
                            const itemLinks = (f.linkedItemIds || [])
                              .map((id) => `<span class="item-ref-tag" data-inspect-item="${id}">${id}</span>`)
                              .join(" ");
                            const mtgLinks = (f.linkedMeetingIds || [])
                              .map((id) => `<span class="pill violet pill-square">${id}</span>`)
                              .join(" ");
                            return `
                              <tr class="${selectedFile && selectedFile.id === f.id ? "selected" : ""}" data-select-file="${f.id}">
                                <td>
                                  <div style="font-weight:600;display:flex;align-items:center;gap:6px">
                                    <span>${f.ext === "xlsx" ? "📊" : f.ext === "m4a" ? "🎙" : f.ext === "png" ? "🖼" : "📄"}</span>
                                    <span>${esc(f.name)}</span>
                                  </div>
                                  ${f.status === "missing" ? `<div style="font-size:11px;color:var(--danger);margin-top:2px">⚠ 本地原路径已变更/失联</div>` : ""}
                                  ${f.status === "unfiled" ? `<div style="font-size:11px;color:var(--warn);margin-top:2px">● 新感知未归档文件</div>` : ""}
                                </td>
                                <td>
                                  <div style="display:flex;gap:4px;flex-wrap:wrap">
                                    ${itemLinks || ""}
                                    ${mtgLinks || ""}
                                    ${f.acceptanceCode ? `<span class="pill ok pill-square">验收#${f.acceptanceCode}</span>` : ""}
                                    ${!itemLinks && !mtgLinks && !f.acceptanceCode ? `<span style="color:var(--text-faint);font-size:11px">暂无业务绑定</span>` : ""}
                                  </div>
                                </td>
                                <td class="tabular" style="font-size:11px;color:var(--text-muted)">
                                  <div>${esc(f.size)}</div>
                                  <div>${esc(f.modifiedAt.slice(5))}</div>
                                </td>
                              </tr>
                            `;
                          })
                          .join("")
                      : `<tr><td colspan="3" style="text-align:center;padding:30px;color:var(--text-muted)">当前目录按需留空（拒绝无效空文件夹堆积）</td></tr>`
                  }
                </tbody>
              </table>
            </div>
          </div>

          <!-- Right Pane: QuickLook Instant Preview + Link Repair -->
          <div class="opus-pane">
            <div class="opus-pane-head">
              <span>QuickLook 预览与关系面板</span>
              ${selectedFile ? `<button class="text-btn" id="btnSimOpenOS">用本地 WPS/系统打开 ↗</button>` : ""}
            </div>
            <div class="opus-pane-scroll" style="padding:12px">
              ${
                selectedFile
                  ? `
                <div style="display:flex;flex-direction:column;gap:11px">
                  <div>
                    <div style="font-weight:650;font-size:13.5px;word-break:break-all">${esc(selectedFile.name)}</div>
                    <div class="mono" style="font-size:10.5px;color:var(--text-muted);margin-top:4px;word-break:break-all">${esc(selectedFile.diskPath)}</div>
                  </div>

                  ${
                    selectedFile.status === "missing"
                      ? `
                    <div style="padding:10px;border-radius:var(--radius-sm);background:var(--danger-soft);border:1px solid rgba(220,38,38,0.25);font-size:12px">
                      <div style="font-weight:650;color:var(--danger);margin-bottom:4px">⚠ 本地路径已变更（关联关系仍完好）</div>
                      <div style="margin-bottom:8px">${esc(selectedFile.missingHint)}</div>
                      <button class="btn-primary" style="width:100%" data-repair-file="${selectedFile.id}">智能定位修复至新路径</button>
                    </div>
                  `
                      : ""
                  }

                  ${
                    selectedFile.status === "unfiled"
                      ? `
                    <div style="padding:10px;border-radius:var(--radius-sm);background:var(--warn-soft);border:1px solid rgba(217,119,6,0.25);font-size:12px">
                      <div style="font-weight:650;color:var(--warn);margin-bottom:4px">📥 待归档本地新文件</div>
                      <div style="margin-bottom:8px">一键移入正式生命周期目录并绑定对应事项：</div>
                      <button class="btn-primary" style="width:100%" data-file-archive="${selectedFile.id}">归档至 06-事项资料 并关联 WI-025</button>
                    </div>
                  `
                      : ""
                  }

                  <div class="section-block">
                    <div class="section-block-title"><span>内容快速预览</span></div>
                    ${
                      selectedFile.previewKind === "table" && selectedFile.previewData
                        ? `
                      <div class="dense-table-wrap">
                        <table class="dense-table" style="font-size:11px">
                          <thead><tr>${selectedFile.previewData[0].map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
                          <tbody>
                            ${selectedFile.previewData
                              .slice(1)
                              .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
                              .join("")}
                          </tbody>
                        </table>
                      </div>
                    `
                        : `<div style="font-size:12px;white-space:pre-wrap;line-height:1.55;color:var(--text-secondary)">${esc(selectedFile.previewText)}</div>`
                    }
                  </div>

                  <div class="section-block">
                    <div class="section-block-title">
                      <span>绑定到业务对象</span>
                      <button class="text-btn" data-bind-file-item="${selectedFile.id}">+ 关联事项</button>
                    </div>
                    <div style="display:flex;gap:5px;flex-wrap:wrap">
                      ${(selectedFile.linkedItemIds || []).map((id) => `<span class="item-ref-tag" data-inspect-item="${id}">${id}</span>`).join("") || `<span style="color:var(--text-muted);font-size:11.5px">未绑定事项</span>`}
                    </div>
                  </div>
                </div>
              `
                  : `<div style="color:var(--text-muted);text-align:center;margin-top:40px">选择左侧文件查看预览与关联</div>`
              }
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">${esc(proj.name)} · 本地文件映射 (Directory Opus 风格)</h1>
          </div>
          <p class="view-subtitle">物理文件留在本地磁盘原处（不做NAS对象存储）；同一文件可同时被事项、会议、合同与17类验收清单引用。</p>
        </div>
        <div class="view-toolbar">
          <div class="seg-group">
            <button class="seg-btn ${state.ui.filesViewMode === "opus" ? "active" : ""}" data-files-mode="opus">三栏目录与预览</button>
            <button class="seg-btn ${state.ui.filesViewMode === "acceptance" ? "active" : ""}" data-files-mode="acceptance">17类验收材料矩阵</button>
          </div>
        </div>
      </div>
      ${bodyHtml}
    `;
  }

  // --------------------------------------------------------------------------
  // View 8: Contracts, Clauses & 4-Zone Staged Payments (合同与分期付款)
  // --------------------------------------------------------------------------
  function renderContracts() {
    const tab = getActiveTab();
    const list = state.data.contracts.filter((c) => !tab.projectId || c.projectId === tab.projectId);
    const current = list.find((c) => c.id === state.ui.selectedContractId) || list[0] || state.data.contracts[0];
    if (current) state.ui.selectedContractId = current.id;

    const paidTotal = current.payments.reduce((s, p) => s + p.paymentRecord.paidAmount, 0);
    const pct = Math.round((paidTotal / current.amount) * 100);

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">合同条款与分期付款证据</h1>
            <select id="contractSelect" class="mini-select">
              ${state.data.contracts.map((c) => `<option value="${c.id}" ${c.id === current.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
            </select>
          </div>
          <p class="view-subtitle">严格隔离“触发条件”“申请付款提交材料”“实际收付款流水”与“银行到账凭证”，避免请款单和回单混为一谈。</p>
        </div>
      </div>

      <section class="signal-strip">
        <div class="signal-card">
          <div class="signal-top"><span>合同编号 / 甲方</span><span class="pill accent">${esc(current.status)}</span></div>
          <div class="signal-val" style="font-size:15px">${esc(current.code)}</div>
          <div class="signal-sub">${esc(current.counterparty)} · 签约 ${current.signedAt}</div>
        </div>
        <div class="signal-card">
          <div class="signal-top"><span>合同总金额</span></div>
          <div class="signal-val">¥${(current.amount / 10000).toFixed(2)} <span style="font-size:12px;font-weight:500">万元</span></div>
          <div class="signal-sub">共 ${current.payments.length} 期付款节点</div>
        </div>
        <div class="signal-card">
          <div class="signal-top"><span>累计实际到账</span><span class="pill ok">${pct}%</span></div>
          <div class="signal-val" style="color:var(--ok)">¥${(paidTotal / 10000).toFixed(2)} <span style="font-size:12px;font-weight:500">万元</span></div>
          <div class="signal-sub">已核对银行电子回单</div>
        </div>
        <div class="signal-card">
          <div class="signal-top"><span>未收余额</span></div>
          <div class="signal-val">¥${((current.amount - paidTotal) / 10000).toFixed(2)} <span style="font-size:12px;font-weight:500">万元</span></div>
          <div class="signal-sub">待后续里程碑触发</div>
        </div>
      </section>

      <!-- Clauses -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">📑 合同关键履约条款（事项可按需精准挂靠到具体条款）</div>
        </div>
        <div class="panel-body padded" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px">
          ${current.clauses
            .map((cl) => {
              const linked = state.data.workItems.filter((w) => w.contractId === current.id && w.contractClause.includes(cl.code));
              return `
                <div class="section-block" style="margin:0">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                    <span class="pill accent pill-square">${esc(cl.code)}</span>
                    <span style="font-size:11px;color:var(--text-muted)">关联事项 ${linked.length}</span>
                  </div>
                  <div style="font-weight:600;margin-bottom:3px">${esc(cl.title)}</div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:6px">${esc(cl.note)}</div>
                  <div style="display:flex;gap:5px;flex-wrap:wrap">
                    ${linked.map((w) => `<span class="item-ref-tag" data-inspect-item="${w.id}">${w.id} · ${esc(w.title.slice(0, 12))}</span>`).join("")}
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>

      <!-- 4-Zone Staged Payments -->
      ${current.payments
        .map((pay, idx) => {
          const tone = pay.status === "已到账" ? "ok" : pay.status === "条件阻塞" ? "danger" : pay.status === "材料准备中" ? "warn" : "slate";
          return `
            <div class="payment-stage-card">
              <div class="payment-stage-head">
                <div style="display:flex;align-items:center;gap:9px">
                  <strong>${esc(pay.stage)}</strong>
                  <span class="pill ${tone}">${esc(pay.status)}</span>
                </div>
                <div class="mono tabular" style="font-weight:650">本期金额：¥${pay.amount.toLocaleString()}</div>
              </div>
              <div class="payment-4zone">
                <div class="payment-zone">
                  <div class="zone-title">① 本期付款触发条件</div>
                  <div style="margin-bottom:6px">${esc(pay.condition.text)}</div>
                  <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                    <span class="pill ${pay.condition.met ? "ok" : "warn"}">${pay.condition.met ? "✓ 条件已满足" : "● 等待条件达成"}</span>
                    ${pay.condition.linkedItemId ? `<span class="item-ref-tag" data-inspect-item="${pay.condition.linkedItemId}">${pay.condition.linkedItemId}</span>` : ""}
                  </div>
                </div>

                <div class="payment-zone">
                  <div class="zone-title">② 申请付款需提交材料</div>
                  <div style="display:flex;flex-direction:column;gap:5px">
                    ${pay.applicationDocs
                      .map(
                        (doc, dIdx) => `
                      <label style="display:flex;align-items:flex-start;gap:6px;cursor:pointer">
                        <input type="checkbox" ${doc.ready ? "checked" : ""} data-toggle-paydoc="${current.id}::${idx}::${dIdx}" />
                        <span style="color:${doc.ready ? "var(--text-primary)" : "var(--text-muted)"}">${esc(doc.name)}</span>
                      </label>
                    `
                      )
                      .join("")}
                  </div>
                </div>

                <div class="payment-zone">
                  <div class="zone-title">③ 实际开票与收付款流水</div>
                  <div style="display:flex;flex-direction:column;gap:4px;font-size:12px">
                    <div>开票时间：<span class="tabular">${esc(pay.paymentRecord.invoiceDate)}</span></div>
                    <div>到账时间：<span class="tabular">${esc(pay.paymentRecord.paidDate)}</span></div>
                    <div>实收金额：<strong class="tabular" style="color:var(--ok)">¥${pay.paymentRecord.paidAmount.toLocaleString()}</strong></div>
                    <div>本期未收：<span class="tabular">¥${pay.paymentRecord.remaining.toLocaleString()}</span></div>
                  </div>
                </div>

                <div class="payment-zone">
                  <div class="zone-title">④ 银行回单 / 到账凭证</div>
                  ${
                    pay.vouchers.length
                      ? pay.vouchers
                          .map(
                            (v) => `
                          <div style="padding:6px 8px;border-radius:var(--radius-sm);background:var(--ok-soft);font-size:11.5px;margin-bottom:5px">
                            <div style="font-weight:600;color:var(--ok)">🧾 ${esc(v.name)}</div>
                            <div class="mono" style="font-size:10.5px;color:var(--text-secondary)">流水号：${esc(v.refNo)} · 核验 ${v.verifiedAt}</div>
                          </div>
                        `
                          )
                          .join("")
                      : `<div style="color:var(--text-muted);font-size:11.5px;margin-bottom:8px">尚未产生银行到账凭证</div>
                         <button class="btn-secondary" style="height:25px;font-size:11px" data-record-voucher="${current.id}::${idx}">+ 登记到账与回单</button>`
                  }
                </div>
              </div>
            </div>
          `;
        })
        .join("")}
    `;
  }

  // --------------------------------------------------------------------------
  // View 9: Unified Worklogs, Man-Days & Report Snapshots (工作与工时)
  // --------------------------------------------------------------------------
  function renderWorklogs() {
    const tab = getActiveTab();
    const logs = state.data.worklogs.filter((wl) => !tab.projectId || wl.projectId === tab.projectId);
    const todayMyHours = state.data.worklogs
      .filter((wl) => wl.personId === "U-ME" && wl.date === TODAY)
      .reduce((s, x) => s + x.hours, 0);
    const weekMyHours = state.data.worklogs
      .filter((wl) => wl.personId === "U-ME")
      .reduce((s, x) => s + x.hours, 0);

    // Project hours breakdown
    const byProject = {};
    logs.forEach((wl) => {
      const key = wl.projectId || "COMMON";
      byProject[key] = (byProject[key] || 0) + wl.hours;
    });

    return `
      <div class="view-header">
        <div>
          <div class="view-title-row">
            <h1 class="view-title">统一工作记录、工时人天与周报快照</h1>
            <span class="pill ok">今日本人 ${todayMyHours.toFixed(1)}h (${(todayMyHours / 8).toFixed(2)}人天)</span>
          </div>
          <p class="view-subtitle">日报、周报、月报与项目人天共用同一份工作记录；支持无具体事项的日常管理工时，正式周报提交后可冻结快照防篡改。</p>
        </div>
        <div class="view-toolbar">
          <button class="btn-secondary" id="btnPreviewWeeklyReport">📄 生成本周报草稿 (带出处)</button>
          <button class="btn-primary" id="btnFreezeSnapshot">🔒 冻结本周报快照</button>
        </div>
      </div>

      <!-- Quick Worklog Composer -->
      <div class="panel-card">
        <div class="panel-head"><div class="panel-title">⏱ 快速登记今日工作与工时（填一条自动同步日报、人天与事项进展）</div></div>
        <div class="panel-body padded" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <select id="wlProjSelect" class="mini-select" style="width:175px">
            <option value="">日常跨项目协调 (无归属项目)</option>
            ${state.data.projects.slice(0, 10).map((p) => `<option value="${p.id}" ${tab.projectId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
          </select>
          <select id="wlItemSelect" class="mini-select" style="width:205px">
            <option value="">日常管理工作 (不绑具体事项)</option>
            ${state.data.workItems.filter(isActiveItem).map((w) => `<option value="${w.id}">${w.id} · ${esc(w.title.slice(0, 15))}</option>`).join("")}
          </select>
          <input type="number" id="wlHoursInput" class="mini-input tabular" style="width:76px" step="0.5" min="0.5" max="16" value="2.0" />
          <span style="font-size:12px;color:var(--text-muted)">小时</span>
          <input type="text" id="wlNoteInput" class="mini-input" style="flex:1;min-width:220px" placeholder="做了什么具体推进？..." />
          <button class="btn-primary" id="btnAddWorklog">记入工时</button>
        </div>
      </div>

      <div class="cockpit-grid">
        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">工作流水明细 (${logs.length} 条)</div>
            <span class="mono tabular" style="font-size:11.5px">本周本人累计 ${weekMyHours.toFixed(1)}h · ${(weekMyHours / 8).toFixed(2)} 人天</span>
          </div>
          <div class="dense-table-wrap">
            <table class="dense-table">
              <thead>
                <tr>
                  <th>日期</th>
                  <th>执行人</th>
                  <th>归属项目 / 事项</th>
                  <th>工作内容说明</th>
                  <th>投入工时</th>
                </tr>
              </thead>
              <tbody>
                ${logs
                  .map((wl) => {
                    const p = wl.projectId ? getProject(wl.projectId) : null;
                    const person = getPerson(wl.personId);
                    return `
                      <tr>
                        <td class="mono tabular" style="font-size:11.5px;white-space:nowrap">${wl.date}</td>
                        <td style="white-space:nowrap">${esc(person ? person.name.split(" ")[0] : "")}</td>
                        <td>
                          ${p ? `<span class="pill slate pill-square">${esc(p.name)}</span>` : `<span class="pill accent pill-square">跨项目日常管理</span>`}
                          ${wl.itemId ? `<span class="item-ref-tag" data-inspect-item="${wl.itemId}">${wl.itemId}</span>` : ""}
                        </td>
                        <td>${esc(wl.note)}</td>
                        <td class="mono tabular" style="font-weight:650;white-space:nowrap">${wl.hours.toFixed(1)}h</td>
                      </tr>
                    `;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <div class="panel-card">
            <div class="panel-head"><div class="panel-title">各项目人天投入汇总（按实际记录聚合）</div></div>
            <div class="panel-body padded" style="display:flex;flex-direction:column;gap:9px">
              ${Object.entries(byProject)
                .sort((a, b) => b[1] - a[1])
                .map(([pid, hrs]) => {
                  const p = pid === "COMMON" ? null : getProject(pid);
                  const pct = Math.min(100, Math.round((hrs / 30) * 100));
                  return `
                    <div>
                      <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px">
                        <span style="font-weight:550">${p ? esc(p.name) : "日常项目管理与协同"}</span>
                        <span class="mono tabular">${hrs.toFixed(1)}h (${(hrs / 8).toFixed(2)} 人天)</span>
                      </div>
                      <div class="progress-track" style="width:100%"><div class="progress-fill" style="width:${pct}%;background:${p ? p.color : "var(--accent)"}"></div></div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-head"><div class="panel-title">🔒 已冻结历史周报快照 (${state.data.reportSnapshots.length})</div></div>
            <div class="panel-body padded" style="display:flex;flex-direction:column;gap:8px">
              ${state.data.reportSnapshots
                .map(
                  (r) => `
                <div class="section-block" style="margin:0">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                    <strong style="font-size:12.5px">${esc(r.title)}</strong>
                    <span class="pill ok">已冻结</span>
                  </div>
                  <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px">快照时间：${r.frozenAt} · 统计工时 ${r.totalHours}h</div>
                  <div style="font-size:12px;color:var(--text-secondary)">${esc(r.summary)}</div>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // Right Contextual Inspector (Item / Person)
  // --------------------------------------------------------------------------
  function renderInspector() {
    const tab = getActiveTab();
    const pane = document.getElementById("inspectorPane");
    const resizer = document.getElementById("inspectorResizer");
    const insp = tab.inspector;

    if (!insp) {
      pane.classList.add("hidden");
      resizer.classList.add("hidden");
      return;
    }

    pane.classList.remove("hidden");
    resizer.classList.remove("hidden");
    pane.style.width = (state.ui.inspectorWidth || 480) + "px";

    if (insp.type === "item") {
      const w = getItem(insp.id);
      if (!w) {
        closeInspector();
        return;
      }
      const pp = getProject(w.primaryProjectId);
      const owner = getPerson(w.ownerId);
      const sm = getStatusMeta(w.status);
      const age = getAgeDays(w);
      const stale = getStaleDays(w);
      const linkedMeetings = state.data.meetings.filter((m) => m.minutesBlocks.some((b) => b.linkedItemId === w.id));
      const linkedFiles = state.data.files.filter((f) => (f.linkedItemIds || []).includes(w.id));
      const itemLogs = state.data.worklogs.filter((wl) => wl.itemId === w.id);

      const subTab = insp.subTab || "overview";

      let bodyHtml = "";
      if (subTab === "overview") {
        bodyHtml = `
          ${
            w.status === "已终止"
              ? `
            <div style="padding:10px 12px;border-radius:var(--radius-md);background:var(--danger-soft);border:1px solid rgba(220,38,38,0.25);font-size:12px">
              <div style="font-weight:650;color:var(--danger);margin-bottom:3px">⛔ 已终止归档（终止于 ${esc(w.terminatedAt || TODAY)}）</div>
              <div>原因：${esc(w.terminationReason || "明确不再开展")}</div>
            </div>
          `
              : ""
          }

          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-label">提出时间 / 已存续</span>
              <span class="kv-val tabular">${w.proposedAt} · <strong>${age} 天</strong></span>
            </div>
            <div class="kv-item">
              <span class="kv-label">最近推进 / 未动天数</span>
              <span class="kv-val tabular">${w.lastActiveAt} · <strong style="color:${stale >= 14 && isActiveItem(w) ? "var(--danger)" : "inherit"}">${stale} 天</strong></span>
            </div>
            <div class="kv-item">
              <span class="kv-label">计划完成时间 (可空)</span>
              <span class="kv-val tabular">${w.targetAt || "暂未设定"}</span>
            </div>
            <div class="kv-item">
              <span class="kv-label">下次跟进提醒日期</span>
              <span class="kv-val"><input type="date" id="inspFollowDate" class="mini-input" style="height:24px;font-size:11.5px" value="${w.nextFollowUpAt || ""}" /></span>
            </div>
          </div>

          <div class="section-block">
            <div class="section-block-title">
              <span>归属与跨项目关联</span>
              <button class="text-btn" id="btnToggleLinkProject">+ 关联其他项目</button>
            </div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
              <span class="pill accent pill-square">主项目：${esc(pp ? pp.name : "")}</span>
              ${(w.relatedProjectIds || [])
                .map((pid) => {
                  const rp = getProject(pid);
                  return rp ? `<span class="pill violet pill-square">关联：${esc(rp.name)} <button style="border:none;background:none;padding:0 0 0 3px;color:inherit" data-unlink-relproj="${w.id}::${pid}">×</button></span>` : "";
                })
                .join("")}
            </div>
            <div id="linkRelProjBar" class="hidden" style="margin-top:8px;display:flex;gap:6px">
              <select id="selRelProj" class="mini-select" style="flex:1">
                ${state.data.projects.filter((p) => p.id !== w.primaryProjectId && !(w.relatedProjectIds || []).includes(p.id)).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}
              </select>
              <button class="btn-primary" style="height:26px;font-size:11px" id="btnConfirmRelProj">确认关联</button>
            </div>
          </div>

          <!-- Optional Contract Link -->
          <div class="section-block">
            <div class="section-block-title">
              <span>合同条款依据 (按需关联，非强制)</span>
              <button class="text-btn" id="btnEditClause">${w.contractClause ? "调整条款" : "+ 关联合同条款"}</button>
            </div>
            <div style="font-size:12px;color:${w.contractClause ? "var(--text-primary)" : "var(--text-muted)"}">
              ${w.contractClause ? `📄 ${esc(w.contractClause)}` : "无合同挂靠（属客户优化 / 专项调研 / 内部需求）"}
            </div>
          </div>

          <!-- Sub-actions -->
          <div class="section-block">
            <div class="section-block-title">
              <span>具体执行行动项 (${w.subActions.filter((a) => a.done).length}/${w.subActions.length})</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:7px">
              ${
                w.subActions.length
                  ? w.subActions
                      .map((sa) => {
                        const saOwner = getPerson(sa.ownerId);
                        return `
                          <label style="display:flex;align-items:flex-start;gap:7px;font-size:12px;cursor:pointer">
                            <input type="checkbox" ${sa.done ? "checked" : ""} data-toggle-sa="${w.id}::${sa.id}" />
                            <span style="flex:1;text-decoration:${sa.done ? "line-through" : "none"};color:${sa.done ? "var(--text-muted)" : "var(--text-primary)"}">${esc(sa.title)}</span>
                            <span style="font-size:11px;color:var(--text-muted)">@${esc(saOwner ? saOwner.name.split(" ")[0] : "")}</span>
                          </label>
                        `;
                      })
                      .join("")
                  : `<div style="font-size:11.5px;color:var(--text-muted)">暂无拆分执行任务</div>`
              }
            </div>
            <div style="display:flex;gap:6px">
              <input type="text" id="newSubActionInput" class="mini-input" style="flex:1;height:25px" placeholder="回车添加一个具体执行任务..." />
            </div>
          </div>

          <!-- Quick Progress + Optional Hours Composer -->
          <div class="progress-composer">
            <textarea id="inspProgressText" placeholder="记录最新推进情况、会议结论或卡点说明（支持 @姓名）..."></textarea>
            <div style="display:flex;justify-content:space-between;align-items:center">
              <div style="display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--text-muted)">
                <span>同步记工时:</span>
                <input type="number" id="inspProgressHours" class="mini-input tabular" style="width:58px;height:24px" value="0" min="0" max="16" step="0.5" />
                <span>h</span>
              </div>
              <button class="btn-primary" style="height:26px;font-size:11.5px" id="btnPostProgress">追加推进记录 (⌘Enter)</button>
            </div>
          </div>

          <!-- Immutable Timeline -->
          <div class="section-block">
            <div class="section-block-title"><span>不可覆盖的全过程历史时间轴 (${w.activities.length})</span></div>
            <div class="timeline-list">
              ${w.activities
                .map(
                  (act) => `
                <div class="timeline-entry ${act.kind}">
                  <div class="timeline-head">
                    <span class="mono">${esc(act.at)}</span>
                    <strong>${esc(act.actor)}</strong>
                    ${act.hours ? `<span class="pill ok">+${act.hours}h</span>` : ""}
                  </div>
                  <div style="margin-top:2px">${esc(act.text)}</div>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        `;
      } else if (subTab === "sources") {
        bodyHtml = `
          <div class="section-block">
            <div class="section-block-title">
              <span>结构化来源列表 (${w.sources.length} 条 · 支持月度模糊日期)</span>
              <button class="text-btn" id="btnAddSource">+ 追加来源</button>
            </div>
            <div class="source-chip-list">
              ${
                w.sources.length
                  ? w.sources
                      .map(
                        (s) => `
                    <div class="source-row" style="flex-direction:column;align-items:flex-start;gap:3px">
                      <div style="display:flex;width:100%;justify-content:space-between">
                        <strong>${esc(s.label)}</strong>
                        <span class="pill slate pill-square">${s.datePrecision === "month" ? "月度精度: " + s.date : s.date}</span>
                      </div>
                      <div style="color:var(--text-secondary)">${esc(s.note)}</div>
                    </div>
                  `
                      )
                      .join("")
                  : `<div style="color:var(--text-muted);font-size:12px">暂无外部来源记录</div>`
              }
            </div>
          </div>
        `;
      } else if (subTab === "meetings") {
        bodyHtml = `
          <div class="section-block">
            <div class="section-block-title"><span>历史讨论过本事项的会议 (${linkedMeetings.length} 场)</span></div>
            ${
              linkedMeetings.length
                ? linkedMeetings
                    .map(
                      (m) => `
                    <div class="source-row" style="flex-direction:column;align-items:flex-start;gap:5px;margin-bottom:7px;cursor:pointer" data-open-meeting="${m.id}">
                      <div style="display:flex;width:100%;justify-content:space-between">
                        <strong>${esc(m.title)}</strong>
                        <span class="mono">${m.date}</span>
                      </div>
                      ${m.minutesBlocks
                        .filter((b) => b.linkedItemId === w.id)
                        .map((b) => `<div style="font-size:12px;color:var(--text-secondary)">[@${b.ts}] ${esc(b.text)}</div>`)
                        .join("")}
                    </div>
                  `
                    )
                    .join("")
                : `<div style="color:var(--text-muted);font-size:12px">暂未关联到会议纪要片段</div>`
            }
          </div>
        `;
      } else if (subTab === "files") {
        bodyHtml = `
          <div class="section-block">
            <div class="section-block-title">
              <span>已关联本地资料 (${linkedFiles.length} 份 · 原件不复制)</span>
              <button class="text-btn" data-nav-files="${w.primaryProjectId}">去资料库管理 →</button>
            </div>
            <div class="source-chip-list">
              ${
                linkedFiles.length
                  ? linkedFiles
                      .map(
                        (f) => `
                    <div class="source-row" style="cursor:pointer" data-jump-file="${f.id}">
                      <div style="min-width:0">
                        <div style="font-weight:600">${esc(f.name)}</div>
                        <div class="mono" style="font-size:10.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.diskPath)}</div>
                      </div>
                      <span class="pill ${f.status === "missing" ? "danger" : "ok"}">${f.status === "missing" ? "路径失效" : f.size}</span>
                    </div>
                  `
                      )
                      .join("")
                  : `<div style="color:var(--text-muted);font-size:12px">尚未绑定本地文件或事项目录</div>`
              }
            </div>
          </div>
        `;
      } else if (subTab === "hours") {
        bodyHtml = `
          <div class="section-block">
            <div class="section-block-title"><span>本事项工时流水 (总计 ${(w.loggedHours || 0).toFixed(1)}h / ${((w.loggedHours || 0) / 8).toFixed(2)}人天)</span></div>
            <div class="source-chip-list">
              ${
                itemLogs.length
                  ? itemLogs
                      .map((wl) => {
                        const p = getPerson(wl.personId);
                        return `
                          <div class="source-row">
                            <div>
                              <strong>${wl.date}</strong> · ${esc(p ? p.name.split(" ")[0] : "")}：${esc(wl.note)}
                            </div>
                            <span class="mono pill ok">${wl.hours.toFixed(1)}h</span>
                          </div>
                        `;
                      })
                      .join("")
                  : `<div style="color:var(--text-muted);font-size:12px">本周暂无新增工时明细（可在全貌页追加进展时顺带登记工时）</div>`
              }
            </div>
          </div>
        `;
      }

      pane.innerHTML = `
        <div class="inspector-head">
          <div class="inspector-top-row">
            <div style="display:flex;align-items:center;gap:6px">
              <span class="mono" style="font-size:11.5px;color:var(--text-muted)">${w.id}</span>
              <select class="inline-status-select pill ${sm.tone}" data-inline-status="${w.id}">
                ${window.PMBOOK_STATUSES.map((s) => `<option value="${s.key}" ${s.key === w.status ? "selected" : ""}>${s.key}</option>`).join("")}
              </select>
              <span class="pill slate pill-square">${esc(w.type)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:4px">
              <span style="font-size:11px;color:var(--text-muted)">主责：${esc(owner ? owner.name.split(" ")[0] : "待定")}</span>
              <button class="icon-btn" id="btnCloseInspector" title="关闭详情面板">✕</button>
            </div>
          </div>
          <h2 class="inspector-title">${esc(w.title)}</h2>
          <div style="font-size:12px;color:var(--text-secondary)">${esc(w.summary)}</div>
        </div>
        <div class="inspector-tabs">
          <button class="insp-tab ${subTab === "overview" ? "active" : ""}" data-insp-sub="overview">全貌与推进</button>
          <button class="insp-tab ${subTab === "sources" ? "active" : ""}" data-insp-sub="sources">来源(${w.sources.length})</button>
          <button class="insp-tab ${subTab === "meetings" ? "active" : ""}" data-insp-sub="meetings">会议(${linkedMeetings.length})</button>
          <button class="insp-tab ${subTab === "files" ? "active" : ""}" data-insp-sub="files">文件(${linkedFiles.length})</button>
          <button class="insp-tab ${subTab === "hours" ? "active" : ""}" data-insp-sub="hours">工时(${(w.loggedHours || 0).toFixed(0)}h)</button>
        </div>
        <div class="inspector-body">${bodyHtml}</div>
      `;
    } else if (insp.type === "person") {
      const person = getPerson(insp.id);
      if (!person) {
        closeInspector();
        return;
      }
      const st = getPersonStats(person.id);
      pane.innerHTML = `
        <div class="inspector-head">
          <div class="inspector-top-row">
            <span class="pill accent pill-square">人员档案 · 全局共用</span>
            <button class="icon-btn" id="btnCloseInspector">✕</button>
          </div>
          <h2 class="inspector-title">${esc(person.name)}</h2>
          <div style="font-size:12px;color:var(--text-muted)">${esc(person.title)} · ${esc(person.dept)} · ${esc(person.phone)}</div>
        </div>
        <div class="inspector-body">
          <div class="kv-grid">
            <div class="kv-item"><span class="kv-label">参与项目数</span><span class="kv-val">${st.projects.length} 个项目</span></div>
            <div class="kv-item"><span class="kv-label">活跃负责/参与事项</span><span class="kv-val">${st.items.length} 项</span></div>
            <div class="kv-item"><span class="kv-label">已记录工时</span><span class="kv-val tabular">${st.hours.toFixed(1)}h (${(st.hours / 8).toFixed(2)}人天)</span></div>
            <div class="kv-item"><span class="kv-label">专长标签</span><span class="kv-val">${esc(person.tags.join(" / "))}</span></div>
          </div>

          <div class="section-block">
            <div class="section-block-title"><span>跨项目参与关系与职责</span></div>
            <div class="source-chip-list">
              ${st.projects
                .map((p) => {
                  const mem = p.members.find((m) => m.personId === person.id);
                  return `
                    <div class="source-row" style="cursor:pointer" data-open-project-items="${p.id}">
                      <span><strong>${esc(p.name)}</strong></span>
                      <span class="pill slate pill-square">${esc(mem ? mem.role : "")}</span>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>

          <div class="section-block">
            <div class="section-block-title"><span>当前名下活跃事项 (${st.items.length})</span></div>
            <div class="source-chip-list">
              ${st.items
                .map((w) => {
                  const sm = getStatusMeta(w.status);
                  return `
                    <div class="source-row" style="cursor:pointer" data-inspect-item="${w.id}">
                      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${w.id} · ${esc(w.title)}</span>
                      <span class="pill ${sm.tone}">${w.status}</span>
                    </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        </div>
      `;
    }
  }

  // --------------------------------------------------------------------------
  // AI Project Memory & CLI Console Drawers
  // --------------------------------------------------------------------------
  function renderAiDrawer() {
    const el = document.getElementById("aiDrawer");
    if (!state.ui.aiOpen) return;

    el.innerHTML = `
      <div class="panel-head">
        <div class="panel-title" style="color:var(--violet)">✦ AI 项目记忆与历史追溯助手</div>
        <button class="icon-btn" id="btnCloseAi">✕</button>
      </div>
      <div style="padding:8px 12px;border-bottom:1px solid var(--border-hairline);display:flex;gap:5px;flex-wrap:wrap;background:var(--bg-surface)">
        <button class="btn-secondary" style="height:24px;font-size:11px" data-ai-prompt="7月至今有哪些还没闭环或已终止的历史想法？">查7月至今历史脉络</button>
        <button class="btn-secondary" style="height:24px;font-size:11px" data-ai-prompt="外部数据采购讨论过几次？卡在哪？">追溯外部数据采购</button>
        <button class="btn-secondary" style="height:24px;font-size:11px" data-ai-prompt="盘点人保e采17类验收材料还缺什么？">盘点验收材料缺口</button>
      </div>
      <div class="ai-messages" id="aiMessages">
        ${state.ui.aiMessages.map((m) => `<div class="ai-bubble ${m.role}">${m.html}</div>`).join("")}
      </div>
      <div style="padding:10px 12px;border-top:1px solid var(--border-hairline);background:var(--bg-surface);display:flex;gap:6px">
        <input type="text" id="aiInput" class="mini-input" style="flex:1" placeholder="提问任意项目、会议决策、领导要求或缺口..." />
        <button class="btn-primary" id="btnSendAi">询问</button>
      </div>
    `;
    const box = document.getElementById("aiMessages");
    box.scrollTop = box.scrollHeight;
  }

  function runAiQuery(query) {
    state.ui.aiMessages.push({ role: "user", html: esc(query) });
    const q = query.toLowerCase();
    let answerHtml = "";

    if (q.includes("7月") || q.includes("历史") || q.includes("终止")) {
      const julyItems = state.data.workItems.filter((w) => w.proposedAt && w.proposedAt.startsWith("2026-07"));
      answerHtml = `
        <div>基于本地 SQLite 与历史会议纪要，共检索到 <strong>${julyItems.length} 项</strong> 7月提出并跨越至今的长期事项：</div>
        <ul style="margin:6px 0;padding-left:18px;display:flex;flex-direction:column;gap:5px">
          ${julyItems
            .map(
              (w) => `
            <li>
              <span class="item-ref-tag" data-inspect-item="${w.id}">${w.id}</span>
              <strong>${esc(w.title)}</strong>（当前：<span class="pill ${getStatusMeta(w.status).tone}">${w.status}</span>）
              <div style="font-size:11.5px;color:var(--text-secondary)">${esc(w.terminationReason || w.summary.slice(0, 56) + "...")}</div>
            </li>
          `
            )
            .join("")}
        </ul>
      `;
    } else if (q.includes("外部数据") || q.includes("采购")) {
      const w = getItem("WI-024");
      answerHtml = `
        <div><span class="item-ref-tag" data-inspect-item="WI-024">WI-024 外部数据采购</span> 跨越 <strong>${getAgeDays(w)} 天</strong>，关键节点追溯：</div>
        <div style="margin-top:6px;font-size:12px">
          1. <strong>07-10</strong> 首次由张总在 <span class="mention-tag" data-open-meeting="MTG-001">7月月度经营会</span> 提出；<br/>
          2. <strong>09-20</strong> 因Q3预算收紧转入「已搁置」；<br/>
          3. <strong>11-16</strong> 采购例会重启并建立本地目录 <code>26-11-16_外部数据采购</code>；<br/>
          4. <strong>12-03</strong> 专题会结论：A家超15万触发公开比选、C家缺标准编码（已联动 <span class="item-ref-tag" data-inspect-item="WI-033">WI-033</span>），待 @李薇 补两家报价。
        </div>
      `;
    } else if (q.includes("验收") || q.includes("缺口")) {
      const projFiles = state.data.files.filter((f) => f.projectId === "P-001");
      const missing = window.PMBOOK_ACCEPTANCE_CHECKLIST.filter(
        (ac) => ac.required && !projFiles.some((f) => f.acceptanceCode === ac.code)
      );
      answerHtml = `
        <div>已核对 <strong>人保 e采商城二期</strong> 17 类必备验收清单：</div>
        <div style="margin:6px 0;font-size:12px">当前已映射本地文件 <strong>${17 - missing.length}</strong> 项，尚缺必备项 <strong>${missing.length}</strong> 项（含源代码清单、测试用例、试运行问题汇总、试运行总结、终验报告等）。</div>
        <button class="btn-secondary" style="height:24px;font-size:11px" data-open-acceptance="P-001">打开 17 类验收映射矩阵查看 →</button>
      `;
    } else {
      const stale = state.data.workItems.filter((w) => isActiveItem(w) && getStaleDays(w) >= 14);
      answerHtml = `
        <div>已为您全局扫描（共 ${state.data.projects.length} 个项目、${state.data.workItems.length} 项事项）：</div>
        <div style="margin-top:5px">目前有 <strong>${stale.length} 个长期事项超过14天未推进</strong>，以及 <strong>${getUnresolvedMeetingActions().length} 条会议遗留行动项</strong>。其中最高优先级阻塞项为 <span class="item-ref-tag" data-inspect-item="WI-028">WI-028 存量账号迁移</span> 与 <span class="item-ref-tag" data-inspect-item="WI-035">WI-035 DLP导出拦截</span>。</div>
      `;
    }

    state.ui.aiMessages.push({ role: "assistant", html: answerHtml });
    saveState();
    renderAiDrawer();
  }

  function renderCliDrawer() {
    const el = document.getElementById("cliDrawer");
    if (!state.ui.cliOpen) return;
    el.innerHTML = `
      <div class="cli-head">
        <div style="display:flex;align-items:center;gap:10px">
          <span><strong>pmbook-cli</strong> (与当前 GUI 共享同一本地核心用例与状态)</span>
          <button class="text-btn" style="color:#93c5fd" data-run-cli="pmbook items stale --days 14">items stale</button>
          <button class="text-btn" style="color:#93c5fd" data-run-cli="pmbook resources audit --project P-001">resources audit</button>
          <button class="text-btn" style="color:#93c5fd" data-run-cli="pmbook people workload">people workload</button>
          <button class="text-btn" style="color:#93c5fd" data-run-cli="pmbook reports preview --week 2026-W49">reports preview</button>
        </div>
        <button class="text-btn" style="color:#94a3b8" id="btnCloseCli">隐藏 ✕</button>
      </div>
      <div class="cli-output" id="cliOutput">${state.ui.cliLines.map(esc).join("\n")}</div>
      <div class="cli-input-row">
        <span style="color:#38bdf8">pmbook&gt;</span>
        <input type="text" id="cliCmdInput" placeholder="输入命令如: pmbook items stale --days 14 或 help" />
      </div>
    `;
    const out = document.getElementById("cliOutput");
    out.scrollTop = out.scrollHeight;
  }

  function executeCli(cmd) {
    const raw = cmd.trim();
    if (!raw) return;
    state.ui.cliLines.push(`$ ${raw}`);
    const lower = raw.toLowerCase();

    if (lower === "help") {
      state.ui.cliLines.push(
        "Available unified core commands:\n" +
          "  pmbook items stale --days 14          查询长期未推进事项\n" +
          "  pmbook resources audit --project P-001 盘点项目未归档及失效链接文件\n" +
          "  pmbook people workload                 跨项目共享人员工时与负担汇总\n" +
          "  pmbook reports preview --week 2026-W49 从真实工时/推进记录生成周报 JSON\n" +
          "  clear                                  清空终端"
      );
    } else if (lower === "clear") {
      state.ui.cliLines = [];
    } else if (lower.includes("items stale")) {
      const list = state.data.workItems
        .filter((w) => isActiveItem(w) && getStaleDays(w) >= 14)
        .map((w) => ({ id: w.id, title: w.title, status: w.status, staleDays: getStaleDays(w), ageDays: getAgeDays(w) }));
      state.ui.cliLines.push(JSON.stringify({ ok: true, count: list.length, items: list }, null, 2));
    } else if (lower.includes("resources audit")) {
      const issues = state.data.files
        .filter((f) => f.status === "missing" || f.status === "unfiled")
        .map((f) => ({ id: f.id, name: f.name, status: f.status, folder: f.folder }));
      state.ui.cliLines.push(JSON.stringify({ ok: true, project: "P-001", totalFiles: state.data.files.length, needsAttention: issues }, null, 2));
    } else if (lower.includes("people workload")) {
      const rows = state.data.people
        .filter((p) => !p.external)
        .slice(0, 6)
        .map((p) => {
          const st = getPersonStats(p.id);
          return { id: p.id, name: p.name, projects: st.projects.length, activeItems: st.items.length, hours: st.hours };
        });
      state.ui.cliLines.push(JSON.stringify({ ok: true, people: rows }, null, 2));
    } else if (lower.includes("reports preview")) {
      const total = state.data.worklogs.filter((w) => w.personId === "U-ME").reduce((s, x) => s + x.hours, 0);
      state.ui.cliLines.push(
        JSON.stringify(
          {
            ok: true,
            period: "2026-W49",
            myHours: total,
            manDays: Number((total / 8).toFixed(2)),
            highlightedItems: ["WI-024", "WI-025", "WI-027", "WI-033"]
          },
          null,
          2
        )
      );
    } else {
      state.ui.cliLines.push(`Unknown command: "${raw}". Type "help" for available commands.`);
    }

    saveState();
    renderCliDrawer();
  }

  // --------------------------------------------------------------------------
  // Modals: Quick Capture, Command Palette, Action Modal
  // --------------------------------------------------------------------------
  function openQuickCapture() {
    const modal = document.getElementById("quickCaptureModal");
    modal.classList.remove("hidden");
    const sel = document.getElementById("qcProjectSelect");
    const tab = getActiveTab();
    sel.innerHTML =
      `<option value="">暂不指定项目 (自动识别)</option>` +
      state.data.projects.map((p) => `<option value="${p.id}" ${tab.projectId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    const input = document.getElementById("qcInput");
    input.value = "";
    updateQcDetected("");
    setTimeout(() => input.focus(), 30);
  }

  function updateQcDetected(text) {
    const box = document.getElementById("qcDetected");
    const pills = [];
    const mentions = text.match(/@([^\s，。；#]+)/g) || [];
    const hashes = text.match(/#([^\s，。；@]+)/g) || [];
    mentions.forEach((m) => pills.push(`<span class="pill accent">识别人员 ${esc(m)}</span>`));
    hashes.forEach((h) => pills.push(`<span class="pill ok">识别项目 ${esc(h)}</span>`));
    box.innerHTML = pills.join("");
  }

  function submitQuickCapture(forceItem) {
    const text = document.getElementById("qcInput").value.trim();
    if (!text) return;
    const projSel = document.getElementById("qcProjectSelect").value;
    const typeSel = document.getElementById("qcTypeSelect").value;

    // Detect #project keyword
    let detectedProjId = projSel;
    if (!detectedProjId) {
      const m = text.match(/#([^\s，。；]+)/);
      if (m) {
        const hit = state.data.projects.find((p) => p.name.includes(m[1]));
        if (hit) detectedProjId = hit.id;
      }
    }

    if (!forceItem && typeSel === "signal") {
      const id = "SIG-" + String(state.data.inbox.length + 11);
      state.data.inbox.unshift({
        id,
        content: text,
        capturedAt: TODAY + " " + new Date().toTimeString().slice(0, 5),
        sourceChannel: "全局快捷键速记",
        suggestedProjectId: detectedProjId || "P-001",
        mentions: [],
        aiHint: "新记录待梳理：可一键转为正式事项或合并到已有事项"
      });
      toast("已存入信息收件箱 (" + id + ")");
    } else {
      const nextNum = 40 + state.data.workItems.length;
      const newId = "WI-0" + nextNum;
      const pid = detectedProjId || "P-001";
      state.data.workItems.unshift({
        id: newId,
        title: text.replace(/#[^\s]+/g, "").trim().slice(0, 48),
        type: typeSel === "signal" ? "专项" : typeSel,
        status: "待确认",
        priority: "P1",
        primaryProjectId: pid,
        relatedProjectIds: [],
        ownerId: "U-ME",
        assigneeIds: ["U-ME"],
        proposedAt: TODAY,
        targetAt: "",
        lastActiveAt: TODAY,
        nextFollowUpAt: TODAY,
        contractId: "",
        contractClause: "",
        folderPath: "99-未归档",
        loggedHours: 0,
        summary: text,
        sources: [{ id: "SRC-" + Date.now(), kind: "manual", label: "全局快捷录入", datePrecision: "exact", date: TODAY, note: text }],
        subActions: [],
        activities: [{ at: TODAY + " 刚刚", actor: "秦经理", kind: "create", text: "通过快捷面板一句创建事项", hours: 0 }]
      });
      toast("已直接创建事项 " + newId);
    }

    document.getElementById("quickCaptureModal").classList.add("hidden");
    saveState();
    renderAll();
  }

  function openCommandPalette(initialQuery = "") {
    const modal = document.getElementById("commandPaletteModal");
    modal.classList.remove("hidden");
    const input = document.getElementById("cmdSearchInput");
    input.value = initialQuery;
    renderCmdResults(initialQuery);
    setTimeout(() => input.focus(), 20);
  }

  function renderCmdResults(query) {
    const q = query.trim().toLowerCase();
    const box = document.getElementById("cmdResults");
    const rows = [];

    // Option to reset scope to all projects
    rows.push({
      badge: "视角",
      tone: "accent",
      title: "回到全部项目全局视角 (32 个项目)",
      meta: "指挥中心",
      action: "cmd-global"
    });

    state.data.projects
      .filter((p) => !q || (p.name + p.code + p.myRole + p.client).toLowerCase().includes(q))
      .slice(0, 10)
      .forEach((p) => {
        rows.push({
          badge: "项目",
          tone: "slate",
          title: `${p.name} (${p.myRole})`,
          meta: `${p.code} · ${p.phase}`,
          action: "cmd-proj:" + p.id
        });
      });

    state.data.workItems
      .filter((w) => !q || (w.id + w.title).toLowerCase().includes(q))
      .slice(0, 6)
      .forEach((w) => {
        rows.push({
          badge: w.id,
          tone: getStatusMeta(w.status).tone,
          title: w.title,
          meta: w.status,
          action: "cmd-item:" + w.id
        });
      });

    state.data.people
      .filter((u) => !q || (u.name + u.title + u.dept).toLowerCase().includes(q))
      .slice(0, 4)
      .forEach((u) => {
        rows.push({
          badge: "人员",
          tone: "violet",
          title: u.name,
          meta: u.title,
          action: "cmd-person:" + u.id
        });
      });

    box.innerHTML = rows
      .map(
        (r) => `
        <div class="cmd-row" data-cmd-action="${esc(r.action)}">
          <div style="display:flex;align-items:center;gap:8px;min-width:0">
            <span class="pill ${r.tone} pill-square">${esc(r.badge)}</span>
            <span style="font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.title)}</span>
          </div>
          <span style="font-size:11px;color:var(--text-muted);flex-shrink:0">${esc(r.meta)}</span>
        </div>
      `
      )
      .join("");
  }

  function showActionModal(html) {
    document.getElementById("actionModalContent").innerHTML = html;
    document.getElementById("actionModal").classList.remove("hidden");
  }
  function closeActionModal() {
    document.getElementById("actionModal").classList.add("hidden");
  }

  // --------------------------------------------------------------------------
  // Main Render Cycle
  // --------------------------------------------------------------------------
  function renderAll() {
    renderShell();
    const tab = getActiveTab();
    const canvas = document.getElementById("mainCanvas");
    const routes = {
      cockpit: renderCockpit,
      projects: renderProjects,
      inbox: renderInbox,
      items: renderItems,
      meetings: renderMeetings,
      people: renderPeople,
      files: renderFiles,
      contracts: renderContracts,
      worklogs: renderWorklogs
    };
    const fn = routes[tab.route] || renderCockpit;
    canvas.innerHTML = fn();
    renderInspector();
    renderAiDrawer();
    renderCliDrawer();
  }

  // --------------------------------------------------------------------------
  // Unified Event Delegation & Keyboard Shortcuts
  // --------------------------------------------------------------------------
  document.addEventListener("click", (e) => {
    const t = e.target;

    // Tab switching & closing
    const closeTabBtn = t.closest("[data-close-tab]");
    if (closeTabBtn) {
      e.stopPropagation();
      const id = closeTabBtn.dataset.closeTab;
      state.ui.tabs = state.ui.tabs.filter((x) => x.id !== id);
      if (state.ui.activeTabId === id && state.ui.tabs.length) {
        state.ui.activeTabId = state.ui.tabs[0].id;
      }
      saveState();
      renderAll();
      return;
    }

    const switchTabEl = t.closest("[data-switch-tab]");
    if (switchTabEl) {
      state.ui.activeTabId = switchTabEl.dataset.switchTab;
      saveState();
      renderAll();
      return;
    }

    if (t.closest("#btnNewTab")) {
      openNewTab("cockpit", null, null);
      return;
    }

    // Top bar tools
    if (t.closest("#btnOpenCmd") || t.closest("#btnProjectSwitcher")) {
      openCommandPalette();
      return;
    }
    if (t.closest("#btnQuickCapture") || t.closest("#btnCockpitQuickCapture") || t.closest("#btnInboxCapture")) {
      openQuickCapture();
      return;
    }
    if (t.closest("#btnToggleAi") || t.closest("#btnCloseAi")) {
      state.ui.aiOpen = !state.ui.aiOpen;
      saveState();
      renderShell();
      renderAiDrawer();
      return;
    }
    if (t.closest("#btnToggleCli") || t.closest("#btnCloseCli")) {
      state.ui.cliOpen = !state.ui.cliOpen;
      saveState();
      renderShell();
      renderCliDrawer();
      return;
    }
    if (t.closest("#btnToggleTheme")) {
      state.ui.theme = state.ui.theme === "light" ? "dark" : "light";
      saveState();
      renderShell();
      return;
    }
    if (t.closest("#btnCollapseRail")) {
      state.ui.railCollapsed = !state.ui.railCollapsed;
      saveState();
      renderShell();
      return;
    }
    if (t.closest("#btnResetScope") || t.closest("#btnShowAllProjectsItems")) {
      const tab = getActiveTab();
      tab.projectId = null;
      tab.title = buildTabTitle(tab);
      saveState();
      renderAll();
      return;
    }
    if (t.closest("#btnResetDemo")) {
      localStorage.removeItem(STORAGE_KEY);
      state = { data: cloneSeed(), ui: createInitialUIState() };
      saveState();
      renderAll();
      toast("已恢复初始演示数据");
      return;
    }

    // Left rail navigation
    const navBtn = t.closest("#navMenu .nav-item");
    if (navBtn) {
      setRoute(navBtn.dataset.route);
      return;
    }
    const navLink = t.closest("[data-nav]");
    if (navLink) {
      setRoute(navLink.dataset.nav);
      return;
    }
    const focusProjBtn = t.closest("[data-focus-project]");
    if (focusProjBtn) {
      const tab = getActiveTab();
      tab.projectId = focusProjBtn.dataset.focusProject;
      tab.title = buildTabTitle(tab);
      saveState();
      renderAll();
      return;
    }

    // Open project items or open in new tab
    const openProjTab = t.closest("[data-open-project-tab]");
    if (openProjTab) {
      openNewTab("items", openProjTab.dataset.openProjectTab, null);
      return;
    }
    const openProjItems = t.closest("[data-open-project-items]");
    if (openProjItems) {
      setRoute("items", openProjItems.dataset.openProjectItems);
      return;
    }

    // Inspect entities
    const inspItemEl = t.closest("[data-inspect-item]");
    if (inspItemEl && !t.closest("select")) {
      inspectEntity("item", inspItemEl.dataset.inspectItem, "overview");
      return;
    }
    const inspPersonEl = t.closest("[data-inspect-person]");
    if (inspPersonEl) {
      inspectEntity("person", inspPersonEl.dataset.inspectPerson);
      return;
    }
    if (t.closest("#btnCloseInspector")) {
      closeInspector();
      return;
    }
    const inspSubBtn = t.closest("[data-insp-sub]");
    if (inspSubBtn) {
      const tab = getActiveTab();
      if (tab.inspector) {
        tab.inspector.subTab = inspSubBtn.dataset.inspSub;
        saveState();
        renderInspector();
      }
      return;
    }

    // Cockpit toggles
    const cockpitMode = t.closest("[data-cockpit-mode]");
    if (cockpitMode) {
      state.ui.cockpitViewMode = cockpitMode.dataset.cockpitMode;
      saveState();
      renderAll();
      return;
    }
    if (t.closest("#btnToggleCockpitAlert")) {
      state.ui.cockpitOnlyAlert = !state.ui.cockpitOnlyAlert;
      saveState();
      renderAll();
      return;
    }

    // Quick bump progress from Cockpit Radar
    const bumpBtn = t.closest("[data-quick-bump]");
    if (bumpBtn) {
      e.stopPropagation();
      const id = bumpBtn.dataset.quickBump;
      const w = getItem(id);
      if (w) {
        w.lastActiveAt = TODAY;
        w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "progress", text: "工作台快速跟进确认一次", hours: 0 });
        saveState();
        renderAll();
        toast("已刷新 " + id + " 最近跟进时间");
      }
      return;
    }

    // Projects filter
    const projRoleBtn = t.closest("[data-proj-role]");
    if (projRoleBtn) {
      state.ui.projectsRoleFilter = projRoleBtn.dataset.projRole;
      saveState();
      renderAll();
      return;
    }

    // Items filter
    const itemFilterBtn = t.closest("[data-item-filter]");
    if (itemFilterBtn) {
      state.ui.itemsStatusFilter = itemFilterBtn.dataset.itemFilter;
      saveState();
      renderAll();
      return;
    }

    // Inbox Triage Actions
    const triageNew = t.closest("[data-triage-new]");
    if (triageNew) {
      const sid = triageNew.dataset.triageNew;
      const sig = state.data.inbox.find((x) => x.id === sid);
      if (sig) {
        const newId = "WI-0" + (40 + state.data.workItems.length);
        state.data.workItems.unshift({
          id: newId,
          title: sig.content.replace(/[@#][^\s]+/g, "").trim().slice(0, 44),
          type: "专项",
          status: "待确认",
          priority: "P1",
          primaryProjectId: sig.suggestedProjectId || "P-001",
          relatedProjectIds: [],
          ownerId: sig.mentions[0] || "U-ME",
          assigneeIds: sig.mentions.length ? sig.mentions : ["U-ME"],
          proposedAt: TODAY,
          targetAt: "",
          lastActiveAt: TODAY,
          nextFollowUpAt: TODAY,
          contractId: "",
          contractClause: "",
          folderPath: "99-未归档",
          loggedHours: 0,
          summary: sig.content,
          sources: [{ id: "SRC-" + sig.id, kind: "manual", label: sig.sourceChannel + " (" + sig.capturedAt + ")", datePrecision: "exact", date: TODAY, note: sig.content }],
          subActions: [],
          activities: [{ at: TODAY + " 刚刚", actor: "秦经理", kind: "create", text: "从收件箱信号 " + sig.id + " 转化为正式事项", hours: 0 }]
        });
        state.data.inbox = state.data.inbox.filter((x) => x.id !== sid);
        saveState();
        renderAll();
        inspectEntity("item", newId);
        toast("已转为正式事项 " + newId);
      }
      return;
    }
    const triageMerge = t.closest("[data-triage-merge]");
    if (triageMerge) {
      const sid = triageMerge.dataset.triageMerge;
      const sig = state.data.inbox.find((x) => x.id === sid);
      if (sig) {
        showActionModal(`
          <h3 style="margin:0 0 8px">将原始信息并入已有事项</h3>
          <p style="font-size:12px;color:var(--text-secondary);margin-bottom:10px">${esc(sig.content)}</p>
          <select id="mergeTargetSelect" class="mini-select" style="width:100%;margin-bottom:12px">
            ${state.data.workItems.filter(isActiveItem).map((w) => `<option value="${w.id}">${w.id} · ${esc(w.title)}</option>`).join("")}
          </select>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn-ghost" id="btnCancelModal">取消</button>
            <button class="btn-primary" data-confirm-merge="${sid}">确认追加到历史与来源</button>
          </div>
        `);
      }
      return;
    }
    const confirmMerge = t.closest("[data-confirm-merge]");
    if (confirmMerge) {
      const sid = confirmMerge.dataset.confirmMerge;
      const wid = document.getElementById("mergeTargetSelect").value;
      const sig = state.data.inbox.find((x) => x.id === sid);
      const w = getItem(wid);
      if (sig && w) {
        w.lastActiveAt = TODAY;
        w.sources.push({ id: "SRC-" + sig.id, kind: "manual", label: sig.sourceChannel, datePrecision: "exact", date: TODAY, note: sig.content });
        w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "progress", text: "并入收件箱补充信息：" + sig.content, hours: 0 });
        state.data.inbox = state.data.inbox.filter((x) => x.id !== sid);
        closeActionModal();
        saveState();
        renderAll();
        inspectEntity("item", w.id);
        toast("已将信息追加至 " + w.id);
      }
      return;
    }
    const triageDrop = t.closest("[data-triage-drop]");
    if (triageDrop) {
      state.data.inbox = state.data.inbox.filter((x) => x.id !== triageDrop.dataset.triageDrop);
      saveState();
      renderAll();
      toast("已清理该条收件箱记录");
      return;
    }

    // Inspector actions: link related project, post progress, edit clause, add source
    if (t.closest("#btnToggleLinkProject")) {
      document.getElementById("linkRelProjBar").classList.toggle("hidden");
      return;
    }
    if (t.closest("#btnConfirmRelProj")) {
      const w = getItem(getActiveTab().inspector.id);
      const pid = document.getElementById("selRelProj").value;
      if (w && pid) {
        w.relatedProjectIds = Array.from(new Set([...(w.relatedProjectIds || []), pid]));
        w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "progress", text: "关联跨项目：" + (getProject(pid) || {}).name, hours: 0 });
        saveState();
        renderAll();
        toast("已建立跨项目关联");
      }
      return;
    }
    const unlinkRel = t.closest("[data-unlink-relproj]");
    if (unlinkRel) {
      const [wid, pid] = unlinkRel.dataset.unlinkRelproj.split("::");
      const w = getItem(wid);
      if (w) {
        w.relatedProjectIds = (w.relatedProjectIds || []).filter((x) => x !== pid);
        saveState();
        renderAll();
      }
      return;
    }
    if (t.closest("#btnPostProgress")) {
      postInspectorProgress();
      return;
    }
    if (t.closest("#btnEditClause")) {
      const w = getItem(getActiveTab().inspector.id);
      if (w) {
        showActionModal(`
          <h3 style="margin:0 0 8px">关联合同与具体条款 (可选)</h3>
          <input id="clauseInput" class="mini-input" style="width:100%;margin-bottom:12px" value="${esc(w.contractClause || "")}" placeholder="例如：主合同第4.2条 · 外部价格数据源扩展" />
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn-ghost" id="btnCancelModal">取消</button>
            <button class="btn-primary" id="btnSaveClause">保存关联</button>
          </div>
        `);
      }
      return;
    }
    if (t.closest("#btnSaveClause")) {
      const w = getItem(getActiveTab().inspector.id);
      if (w) {
        w.contractClause = document.getElementById("clauseInput").value.trim();
        w.contractId = w.contractClause ? "CT-2026-01" : "";
        closeActionModal();
        saveState();
        renderAll();
        toast("已更新合同条款关联");
      }
      return;
    }
    if (t.closest("#btnAddSource")) {
      const w = getItem(getActiveTab().inspector.id);
      if (w) {
        showActionModal(`
          <h3 style="margin:0 0 8px">追加事项来源依据</h3>
          <input id="srcLabelInput" class="mini-input" style="width:100%;margin-bottom:8px" placeholder="来源描述，如：张总9月月会口头指示" />
          <input id="srcDateInput" class="mini-input" style="width:100%;margin-bottom:8px" placeholder="日期 (支持 YYYY-MM 月度精度或 YYYY-MM-DD)" value="${TODAY}" />
          <textarea id="srcNoteInput" class="mini-input" style="width:100%;height:60px;padding:6px;margin-bottom:12px" placeholder="关键原话或定位备注..."></textarea>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn-ghost" id="btnCancelModal">取消</button>
            <button class="btn-primary" id="btnSaveSource">保存来源</button>
          </div>
        `);
      }
      return;
    }
    if (t.closest("#btnSaveSource")) {
      const w = getItem(getActiveTab().inspector.id);
      const label = document.getElementById("srcLabelInput").value.trim();
      const dt = document.getElementById("srcDateInput").value.trim() || TODAY;
      const note = document.getElementById("srcNoteInput").value.trim();
      if (w && label) {
        w.sources.push({ id: "SRC-" + Date.now(), kind: "manual", label, datePrecision: dt.length === 7 ? "month" : "exact", date: dt, note });
        closeActionModal();
        saveState();
        renderInspector();
        toast("已追加结构化来源");
      }
      return;
    }

    // Meeting interactions
    const selMeeting = t.closest("[data-select-meeting]");
    if (selMeeting) {
      state.ui.selectedMeetingId = selMeeting.dataset.selectMeeting;
      saveState();
      renderAll();
      return;
    }
    const openMeeting = t.closest("[data-open-meeting]");
    if (openMeeting && !t.closest("button")) {
      state.ui.selectedMeetingId = openMeeting.dataset.openMeeting;
      setRoute("meetings");
      return;
    }
    if (t.closest("#btnToggleTranscript")) {
      state.ui.meetingTranscriptOpen = !state.ui.meetingTranscriptOpen;
      saveState();
      renderAll();
      return;
    }
    if (t.closest("#btnPlayAudio")) {
      state.ui.meetingAudioPlaying = !state.ui.meetingAudioPlaying;
      renderAll();
      return;
    }
    const waveBar = t.closest("[data-wave-idx]");
    if (waveBar) {
      state.ui.meetingAudioPos = Number(waveBar.dataset.waveIdx);
      renderAll();
      return;
    }
    const jumpTs = t.closest("[data-jump-ts]");
    if (jumpTs) {
      state.ui.meetingAudioPos = Math.min(29, Number(jumpTs.dataset.jumpTs));
      state.ui.meetingAudioPlaying = true;
      renderAll();
      toast("录音已跳转至对应时间戳位置");
      return;
    }
    if (t.closest("#btnAiExtractMeeting")) {
      const m = state.data.meetings.find((x) => x.id === state.ui.selectedMeetingId);
      if (m && (!m.aiCandidates || !m.aiCandidates.length)) {
        m.aiCandidates = [
          { id: "AIC-" + Date.now(), text: "跟踪本次会议纪要确认的遗留阻塞项并反馈甲方", ownerId: "U-ME", targetItemId: m.minutesBlocks[0]?.linkedItemId || null, mode: "append", accepted: false }
        ];
      }
      saveState();
      renderAll();
      toast("AI 已扫描过程稿，请人工核对候选行动项");
      return;
    }
    const acceptCand = t.closest("[data-accept-candidate]");
    if (acceptCand) {
      const [mid, cid] = acceptCand.dataset.acceptCandidate.split("::");
      const m = state.data.meetings.find((x) => x.id === mid);
      const cand = m && m.aiCandidates.find((c) => c.id === cid);
      if (cand) {
        cand.accepted = true;
        if (cand.targetItemId && getItem(cand.targetItemId)) {
          const w = getItem(cand.targetItemId);
          w.subActions.push({ id: "SA-" + Date.now(), title: cand.text, ownerId: cand.ownerId, done: false, due: "2026-12-10" });
          w.lastActiveAt = TODAY;
        } else {
          const newId = "WI-0" + (40 + state.data.workItems.length);
          state.data.workItems.unshift({
            id: newId,
            title: cand.text,
            type: "专项",
            status: "未开始",
            priority: "P1",
            primaryProjectId: m.projectId,
            relatedProjectIds: [],
            ownerId: cand.ownerId,
            assigneeIds: [cand.ownerId],
            proposedAt: m.date,
            targetAt: "2026-12-15",
            lastActiveAt: TODAY,
            nextFollowUpAt: "2026-12-06",
            contractId: "",
            contractClause: "",
            folderPath: m.folderPath,
            loggedHours: 0,
            summary: "由会议 " + m.title + " AI提取并经人工确认创建。",
            sources: [{ id: "SRC-" + Date.now(), kind: "meeting", label: m.date + " " + m.title, datePrecision: "exact", date: m.date, refId: m.id, note: cand.text }],
            subActions: [],
            activities: [{ at: TODAY + " 刚刚", actor: "秦经理", kind: "create", text: "确认会议 AI 候选行动项并建项", hours: 0 }]
          });
        }
        saveState();
        renderAll();
        toast("已确认入账并建立来源双向关联");
      }
      return;
    }
    const resolveBlk = t.closest("[data-resolve-block]");
    if (resolveBlk) {
      e.stopPropagation();
      const [mid, bid] = resolveBlk.dataset.resolveBlock.split("::");
      const m = state.data.meetings.find((x) => x.id === mid);
      const blk = m && m.minutesBlocks.find((b) => b.id === bid);
      if (blk) {
        blk.resolved = !blk.resolved;
        saveState();
        renderAll();
        toast(blk.resolved ? "会议遗留行动已标记落实" : "已恢复为待跟进");
      }
      return;
    }
    if (t.closest("#btnAddMeetingBlock")) {
      const txt = document.getElementById("meetingBlockInput").value.trim();
      const kind = document.getElementById("meetingBlockKind").value;
      const linkItemId = document.getElementById("meetingBlockLinkItem").value;
      const m = state.data.meetings.find((x) => x.id === state.ui.selectedMeetingId);
      if (m && txt) {
        m.minutesBlocks.push({
          id: "MB-" + Date.now(),
          kind,
          ts: "52:10",
          text: txt,
          linkedItemId: linkItemId || "",
          mentions: [],
          resolved: false
        });
        if (linkItemId && getItem(linkItemId)) {
          const w = getItem(linkItemId);
          w.lastActiveAt = TODAY;
          w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "progress", text: "会议纪要关联推进 (" + m.title + ")：" + txt, hours: 0 });
        }
        saveState();
        renderAll();
        toast(linkItemId ? "已追加纪要并同步写入 " + linkItemId : "已追加会议纪要段落");
      }
      return;
    }
    const blkToItem = t.closest("[data-block-to-item]");
    if (blkToItem) {
      const [mid, bid] = blkToItem.dataset.blockToItem.split("::");
      const m = state.data.meetings.find((x) => x.id === mid);
      const blk = m && m.minutesBlocks.find((b) => b.id === bid);
      if (m && blk) {
        const newId = "WI-0" + (40 + state.data.workItems.length);
        state.data.workItems.unshift({
          id: newId,
          title: blk.text.replace(/[@#][^\s]+/g, "").trim().slice(0, 44),
          type: "行动项",
          status: "未开始",
          priority: "P1",
          primaryProjectId: m.projectId,
          relatedProjectIds: [],
          ownerId: "U-ME",
          assigneeIds: ["U-ME"],
          proposedAt: m.date,
          targetAt: "",
          lastActiveAt: TODAY,
          nextFollowUpAt: TODAY,
          contractId: "",
          contractClause: "",
          folderPath: m.folderPath,
          loggedHours: 0,
          summary: blk.text,
          sources: [{ id: "SRC-" + Date.now(), kind: "meeting", label: m.date + " " + m.title + " @" + blk.ts, datePrecision: "exact", date: m.date, refId: m.id, note: blk.text }],
          subActions: [],
          activities: [{ at: TODAY + " 刚刚", actor: "秦经理", kind: "create", text: "从会议纪要原文直接转为事项", hours: 0 }]
        });
        blk.linkedItemId = newId;
        saveState();
        renderAll();
        inspectEntity("item", newId);
        toast("已转为事项 " + newId + " 并保留会议原位溯源");
      }
      return;
    }

    // Files Mapper interactions
    const selFolder = t.closest("[data-select-folder]");
    if (selFolder) {
      state.ui.selectedFileFolder = selFolder.dataset.selectFolder;
      state.ui.filesViewMode = "opus";
      saveState();
      renderAll();
      return;
    }
    const selFile = t.closest("[data-select-file]");
    if (selFile && !t.closest("[data-inspect-item]")) {
      state.ui.selectedFileId = selFile.dataset.selectFile;
      saveState();
      renderAll();
      return;
    }
    const jumpFile = t.closest("[data-jump-file]");
    if (jumpFile) {
      const f = state.data.files.find((x) => x.id === jumpFile.dataset.jumpFile);
      if (f) {
        state.ui.selectedFileFolder = f.folder;
        state.ui.selectedFileId = f.id;
        state.ui.filesViewMode = "opus";
        setRoute("files", f.projectId);
      }
      return;
    }
    const filesMode = t.closest("[data-files-mode]");
    if (filesMode) {
      state.ui.filesViewMode = filesMode.dataset.filesMode;
      saveState();
      renderAll();
      return;
    }
    const openAcc = t.closest("[data-open-acceptance]");
    if (openAcc) {
      state.ui.filesViewMode = "acceptance";
      setRoute("files", openAcc.dataset.openAcceptance);
      return;
    }
    if (t.closest("#btnSimFileDrop")) {
      const tab = getActiveTab();
      const pid = tab.projectId || "P-001";
      const proj = getProject(pid);
      const newFid = "FL-" + Date.now().toString().slice(-4);
      const fname = `甲方补充沟通纪要与报价单_${TODAY.slice(5)}.xlsx`;
      state.data.files.unshift({
        id: newFid,
        name: fname,
        ext: "xlsx",
        size: "340 KB",
        modifiedAt: TODAY + " 10:15",
        projectId: pid,
        folder: state.ui.selectedFileFolder,
        diskPath: `${proj.rootPath}\\${state.ui.selectedFileFolder}\\${fname}`,
        status: state.ui.selectedFileFolder === "99-未归档" ? "unfiled" : "ok",
        linkedItemIds: ["WI-024"],
        linkedMeetingIds: [],
        acceptanceCode: "",
        previewKind: "doc",
        previewText: "已通过 Electron 原生拖拽建立本地路径引用（物理文件保留在原磁盘目录，未复制进应用仓库）。"
      });
      state.ui.selectedFileId = newFid;
      saveState();
      renderAll();
      toast("已建立本地文件引用并绑定事项 WI-024");
      return;
    }
    if (t.closest("#btnCreateItemFolder")) {
      toast("已在本地目录 06-事项资料 下按需创建专项子文件夹");
      return;
    }
    if (t.closest("#btnSimOpenOS")) {
      toast("正在调用系统默认应用 (WPS / Excel) 打开本地原文件…");
      return;
    }
    const repairFile = t.closest("[data-repair-file]");
    if (repairFile) {
      const f = state.data.files.find((x) => x.id === repairFile.dataset.repairFile);
      if (f) {
        f.diskPath = f.candidateNewPath || f.diskPath;
        f.name = "服务商D_实时比价API说明书_v2.pdf";
        f.folder = "06-事项资料";
        f.status = "ok";
        state.ui.selectedFileFolder = "06-事项资料";
        saveState();
        renderAll();
        toast("路径已智能修复！WI-024 与 MTG-006 引用全程未断链");
      }
      return;
    }
    const archiveFile = t.closest("[data-file-archive]");
    if (archiveFile) {
      const f = state.data.files.find((x) => x.id === archiveFile.dataset.fileArchive);
      if (f) {
        f.folder = "06-事项资料";
        f.status = "ok";
        f.linkedItemIds = Array.from(new Set([...(f.linkedItemIds || []), "WI-025"]));
        state.ui.selectedFileFolder = "06-事项资料";
        saveState();
        renderAll();
        toast("已归档到 06-事项资料 并关联 WI-025");
      }
      return;
    }
    if (t.closest("[data-nav-files]")) {
      setRoute("files", t.closest("[data-nav-files]").dataset.navFiles);
      return;
    }
    const bindFileItem = t.closest("[data-bind-file-item]");
    if (bindFileItem) {
      const fid = bindFileItem.dataset.bindFileItem;
      const f = state.data.files.find((x) => x.id === fid);
      if (f) {
        showActionModal(`
          <h3 style="margin:0 0 8px">将本地文件绑定到事项</h3>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">${esc(f.name)}（仅建立引用，物理文件不复制）</p>
          <select id="bindFileItemSel" class="mini-select" style="width:100%;margin-bottom:12px">
            ${state.data.workItems.map((w) => `<option value="${w.id}">${w.id} · ${esc(w.title)}</option>`).join("")}
          </select>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn-ghost" id="btnCancelModal">取消</button>
            <button class="btn-primary" data-confirm-bind-file="${fid}">确认绑定</button>
          </div>
        `);
      }
      return;
    }
    const confirmBindFile = t.closest("[data-confirm-bind-file]");
    if (confirmBindFile) {
      const fid = confirmBindFile.dataset.confirmBindFile;
      const wid = document.getElementById("bindFileItemSel").value;
      const f = state.data.files.find((x) => x.id === fid);
      if (f && wid) {
        f.linkedItemIds = Array.from(new Set([...(f.linkedItemIds || []), wid]));
        closeActionModal();
        saveState();
        renderAll();
        toast("已建立文件与事项 " + wid + " 的多向引用");
      }
      return;
    }

    // Contracts: register voucher
    const regVoucher = t.closest("[data-record-voucher]");
    if (regVoucher) {
      const [cid, idx] = regVoucher.dataset.recordVoucher.split("::");
      const c = getContract(cid);
      const pay = c && c.payments[Number(idx)];
      if (pay) {
        pay.status = "已到账";
        pay.condition.met = true;
        pay.paymentRecord.invoiceDate = TODAY;
        pay.paymentRecord.paidDate = TODAY;
        pay.paymentRecord.paidAmount = pay.amount;
        pay.paymentRecord.remaining = 0;
        pay.vouchers.push({ name: `电子回单_${pay.amount}.pdf`, verifiedAt: TODAY, refNo: "BANK-" + Date.now().toString().slice(-6) });
        saveState();
        renderAll();
        toast("已登记收款流水并单独保存财务回单凭证");
      }
      return;
    }

    // Worklogs & Reports
    if (t.closest("#btnAddWorklog")) {
      const pid = document.getElementById("wlProjSelect").value;
      const wid = document.getElementById("wlItemSelect").value;
      const hrs = Number(document.getElementById("wlHoursInput").value) || 1;
      const note = document.getElementById("wlNoteInput").value.trim() || "开展项目日常工作与跟进";
      state.data.worklogs.unshift({
        id: "WL-" + Date.now().toString().slice(-4),
        date: TODAY,
        projectId: pid,
        itemId: wid,
        personId: "U-ME",
        hours: hrs,
        note
      });
      if (wid && getItem(wid)) {
        const w = getItem(wid);
        w.loggedHours = (w.loggedHours || 0) + hrs;
        w.lastActiveAt = TODAY;
        w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "progress", text: note, hours: hrs });
      }
      saveState();
      renderAll();
      toast(`已记入 ${hrs}h 工时` + (wid ? `并同步更新 ${wid} 进展` : ""));
      return;
    }
    if (t.closest("#btnPreviewWeeklyReport")) {
      const myLogs = state.data.worklogs.filter((wl) => wl.personId === "U-ME");
      const total = myLogs.reduce((s, x) => s + x.hours, 0);
      const md =
        `# 2026-W49 跨项目工作周报草稿（自动由工作流水汇总）\n` +
        `合计投入：${total.toFixed(1)} 小时（${(total / 8).toFixed(2)} 人天）\n\n` +
        myLogs.map((wl) => `- [${wl.date}] (${(getProject(wl.projectId) || {}).name || "日常统筹"} / ${wl.hours}h) ${wl.note}${wl.itemId ? " [" + wl.itemId + "]" : ""}`).join("\n");
      showActionModal(`
        <h3 style="margin:0 0 8px">周报草稿预览 (带真实事项与工时溯源)</h3>
        <pre style="background:var(--bg-code);padding:10px;border-radius:var(--radius-sm);font-size:11.5px;white-space:pre-wrap;max-height:320px;overflow:auto">${esc(md)}</pre>
        <div style="display:flex;justify-content:flex-end;margin-top:10px">
          <button class="btn-primary" id="btnCancelModal">关闭</button>
        </div>
      `);
      return;
    }
    if (t.closest("#btnFreezeSnapshot")) {
      const total = state.data.worklogs.filter((wl) => wl.personId === "U-ME").reduce((s, x) => s + x.hours, 0);
      state.data.reportSnapshots.unshift({
        id: "RPT-" + Date.now().toString().slice(-4),
        period: "2026-W49 (11/30 - 12/06)",
        title: "跨项目周报快照 · 2026第49周",
        frozenAt: TODAY + " " + new Date().toTimeString().slice(0, 5),
        totalHours: total,
        summary: `本周累计投入 ${total.toFixed(1)}h (${(total / 8).toFixed(2)} 人天)，历史记录已冻结保护，后续改动工时不影响本期归档报告。`
      });
      saveState();
      renderAll();
      toast("已冻结保存 W49 周报历史快照");
      return;
    }

    // AI & CLI triggers
    const aiPromptBtn = t.closest("[data-ai-prompt]");
    if (aiPromptBtn) {
      runAiQuery(aiPromptBtn.dataset.aiPrompt);
      return;
    }
    if (t.closest("#btnSendAi")) {
      const inp = document.getElementById("aiInput");
      if (inp.value.trim()) {
        runAiQuery(inp.value.trim());
      }
      return;
    }
    const cliRunBtn = t.closest("[data-run-cli]");
    if (cliRunBtn) {
      executeCli(cliRunBtn.dataset.runCli);
      return;
    }

    // Modals & Command Palette Actions
    if (t.closest("#btnQcCancel") || t.id === "quickCaptureModal") {
      document.getElementById("quickCaptureModal").classList.add("hidden");
      return;
    }
    if (t.closest("#btnQcSubmit")) {
      submitQuickCapture(false);
      return;
    }
    if (t.id === "commandPaletteModal") {
      document.getElementById("commandPaletteModal").classList.add("hidden");
      return;
    }
    const cmdRow = t.closest("[data-cmd-action]");
    if (cmdRow) {
      const act = cmdRow.dataset.cmdAction;
      document.getElementById("commandPaletteModal").classList.add("hidden");
      if (act === "cmd-global") {
        setRoute("cockpit", null);
      } else if (act.startsWith("cmd-proj:")) {
        setRoute("items", act.slice(9));
      } else if (act.startsWith("cmd-item:")) {
        inspectEntity("item", act.slice(9));
      } else if (act.startsWith("cmd-person:")) {
        inspectEntity("person", act.slice(11));
      }
      return;
    }
    if (t.closest("#btnCancelModal") || t.id === "actionModal") {
      closeActionModal();
      return;
    }

    // Confirm Termination modal submit
    const confirmTerm = t.closest("[data-confirm-terminate]");
    if (confirmTerm) {
      const wid = confirmTerm.dataset.confirmTerminate;
      const reason = document.getElementById("termReasonInput").value.trim() || "明确不再开展，保留全部历史依据归档";
      const w = getItem(wid);
      if (w) {
        w.status = "已终止";
        w.terminatedAt = TODAY;
        w.terminationReason = reason;
        w.nextFollowUpAt = "";
        w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "terminate", text: "状态变更为 [已终止]：" + reason, hours: 0 });
        closeActionModal();
        saveState();
        renderAll();
        toast("已终止事项 " + wid + "，保留完整历史且移出待跟进队列");
      }
      return;
    }

    // New Meeting quick creation
    if (t.closest("#btnNewMeeting")) {
      const tab = getActiveTab();
      const pid = tab.projectId || "P-001";
      const mid = "MTG-0" + (10 + state.data.meetings.length);
      state.data.meetings.unshift({
        id: mid,
        title: "新专项沟通协调会 (" + TODAY + ")",
        date: TODAY,
        timeRange: "16:00 - 17:00",
        projectId: pid,
        relatedProjectIds: [],
        attendees: ["U-ME", "U-01"],
        audioFile: TODAY + "_现场录音.m4a",
        audioDurationSec: 1800,
        folderPath: "07-会议记录/" + TODAY + "_沟通协调会",
        transcript: [{ ts: "02:10", speaker: "秦经理", text: "本次会议直接在线上写纪要并同步关联事项。" }],
        minutesBlocks: [],
        aiCandidates: []
      });
      state.ui.selectedMeetingId = mid;
      saveState();
      renderAll();
      toast("已新建会议纪要 " + mid);
      return;
    }

    // New Person quick creation
    if (t.closest("#btnAddPerson")) {
      showActionModal(`
        <h3 style="margin:0 0 8px">手动维护共享人员档案</h3>
        <input id="newPersonName" class="mini-input" style="width:100%;margin-bottom:8px" placeholder="姓名，如：刘强" />
        <input id="newPersonTitle" class="mini-input" style="width:100%;margin-bottom:8px" placeholder="岗位职责，如：高级测试工程师" />
        <input id="newPersonDept" class="mini-input" style="width:100%;margin-bottom:12px" placeholder="所属部门，如：质量保障部" />
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button class="btn-ghost" id="btnCancelModal">取消</button>
          <button class="btn-primary" id="btnSavePerson">存入共享人员池</button>
        </div>
      `);
      return;
    }
    if (t.closest("#btnSavePerson")) {
      const name = document.getElementById("newPersonName").value.trim();
      if (name) {
        const uid = "U-" + (20 + state.data.people.length);
        state.data.people.push({
          id: uid,
          name,
          title: document.getElementById("newPersonTitle").value.trim() || "项目成员",
          dept: document.getElementById("newPersonDept").value.trim() || "研发交付部",
          phone: "138-0000-0000",
          capacityHours: 40,
          tags: ["新维护"]
        });
        closeActionModal();
        saveState();
        renderAll();
        toast("已加入全局共享人员池：" + name);
      }
      return;
    }
  });

  function postInspectorProgress() {
    const tab = getActiveTab();
    if (!tab.inspector || tab.inspector.type !== "item") return;
    const w = getItem(tab.inspector.id);
    const txtEl = document.getElementById("inspProgressText");
    const hrsEl = document.getElementById("inspProgressHours");
    const txt = txtEl ? txtEl.value.trim() : "";
    const hrs = hrsEl ? Number(hrsEl.value) || 0 : 0;
    if (!w || (!txt && hrs <= 0)) return;

    const note = txt || "推进工作并登记工时";
    w.lastActiveAt = TODAY;
    w.loggedHours = (w.loggedHours || 0) + hrs;
    w.activities.unshift({ at: TODAY + " 刚刚", actor: "秦经理", kind: "progress", text: note, hours: hrs });
    if (hrs > 0) {
      state.data.worklogs.unshift({
        id: "WL-" + Date.now().toString().slice(-4),
        date: TODAY,
        projectId: w.primaryProjectId,
        itemId: w.id,
        personId: "U-ME",
        hours: hrs,
        note
      });
    }
    saveState();
    renderAll();
    toast("已追加推进记录" + (hrs > 0 ? `并同步记录 ${hrs}h 工时` : ""));
  }

  // Input / Select Change Listeners
  document.addEventListener("change", (e) => {
    const t = e.target;

    // Inline Work Item status change
    if (t.dataset.inlineStatus) {
      const wid = t.dataset.inlineStatus;
      const newStatus = t.value;
      const w = getItem(wid);
      if (!w) return;
      if (newStatus === "已终止") {
        // Revert UI visually until reason confirmed
        t.value = w.status;
        showActionModal(`
          <h3 style="margin:0 0 8px">终止事项 · 留一句决策原因</h3>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">终止后的事项不再每天提醒，但会永久保留全部会议、文件与工时记录。</p>
          <input id="termReasonInput" class="mini-input" style="width:100%;margin-bottom:12px" placeholder="例如：合规评估未通过 / 领导口头确认取消..." />
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button class="btn-ghost" id="btnCancelModal">取消</button>
            <button class="btn-primary" data-confirm-terminate="${wid}">确认终止</button>
          </div>
        `);
        return;
      }
      const oldStatus = w.status;
      w.status = newStatus;
      w.lastActiveAt = TODAY;
      w.activities.unshift({
        at: TODAY + " 刚刚",
        actor: "秦经理",
        kind: newStatus === "已搁置" ? "pause" : newStatus === "已完成" ? "done" : "progress",
        text: `状态由 [${oldStatus}] 变更为 [${newStatus}]`,
        hours: 0
      });
      saveState();
      renderAll();
      toast(`${wid} 已更新为 ${newStatus}`);
      return;
    }

    if (t.id === "projHealthSelect") {
      state.ui.projectsHealthFilter = t.value;
      saveState();
      renderAll();
      return;
    }
    if (t.id === "itemsTypeSelect") {
      state.ui.itemsTypeFilter = t.value;
      saveState();
      renderAll();
      return;
    }
    if (t.id === "contractSelect") {
      state.ui.selectedContractId = t.value;
      saveState();
      renderAll();
      return;
    }
    if (t.id === "inspFollowDate") {
      const w = getItem(getActiveTab().inspector.id);
      if (w) {
        w.nextFollowUpAt = t.value;
        saveState();
        renderAll();
        toast("已更新下次跟进提醒日期");
      }
      return;
    }
    if (t.dataset.toggleSa) {
      const [wid, sid] = t.dataset.toggleSa.split("::");
      const w = getItem(wid);
      const sa = w && w.subActions.find((s) => s.id === sid);
      if (sa) {
        sa.done = t.checked;
        w.lastActiveAt = TODAY;
        saveState();
        renderInspector();
      }
      return;
    }
    if (t.dataset.togglePaydoc) {
      const [cid, pIdx, dIdx] = t.dataset.togglePaydoc.split("::");
      const c = getContract(cid);
      const doc = c && c.payments[Number(pIdx)]?.applicationDocs[Number(dIdx)];
      if (doc) {
        doc.ready = t.checked;
        saveState();
        renderAll();
      }
    }
  });

  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "projSearchInput") {
      state.ui.projectsSearch = t.value;
      renderAll();
      const el = document.getElementById("projSearchInput");
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (t.id === "itemsSearchInput") {
      state.ui.itemsSearch = t.value;
      renderAll();
      const el = document.getElementById("itemsSearchInput");
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (t.id === "qcInput") {
      updateQcDetected(t.value);
    } else if (t.id === "cmdSearchInput") {
      renderCmdResults(t.value);
    }
  });

  document.addEventListener("keydown", (e) => {
    // Global Cmd/Ctrl + K
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openCommandPalette();
      return;
    }
    // Global Ctrl + Space Quick Capture
    if (e.ctrlKey && e.code === "Space") {
      e.preventDefault();
      openQuickCapture();
      return;
    }
    if (e.key === "Escape") {
      document.getElementById("quickCaptureModal").classList.add("hidden");
      document.getElementById("commandPaletteModal").classList.add("hidden");
      closeActionModal();
      return;
    }

    const t = e.target;
    if (t.id === "qcInput" && e.key === "Enter") {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        submitQuickCapture(true);
      } else if (!e.shiftKey) {
        e.preventDefault();
        submitQuickCapture(false);
      }
      return;
    }
    if (t.id === "inlineNewItemInput" && e.key === "Enter" && t.value.trim()) {
      const tab = getActiveTab();
      const pid = tab.projectId || "P-001";
      const newId = "WI-0" + (40 + state.data.workItems.length);
      state.data.workItems.unshift({
        id: newId,
        title: t.value.trim(),
        type: "专项",
        status: "待确认",
        priority: "P1",
        primaryProjectId: pid,
        relatedProjectIds: [],
        ownerId: "U-ME",
        assigneeIds: ["U-ME"],
        proposedAt: TODAY,
        targetAt: "",
        lastActiveAt: TODAY,
        nextFollowUpAt: TODAY,
        contractId: "",
        contractClause: "",
        folderPath: "99-未归档",
        loggedHours: 0,
        summary: "通过台账内联一句话快速新建。",
        sources: [{ id: "SRC-" + Date.now(), kind: "manual", label: "台账快速创建", datePrecision: "exact", date: TODAY, note: t.value.trim() }],
        subActions: [],
        activities: [{ at: TODAY + " 刚刚", actor: "秦经理", kind: "create", text: "一句创建事项，零弹窗直接入账", hours: 0 }]
      });
      saveState();
      renderAll();
      toast("已新建事项 " + newId);
      return;
    }
    if (t.id === "inlineInboxInput" && e.key === "Enter" && t.value.trim()) {
      const sid = "SIG-" + (11 + state.data.inbox.length);
      state.data.inbox.unshift({
        id: sid,
        content: t.value.trim(),
        capturedAt: TODAY + " 刚刚",
        sourceChannel: "收件箱速记",
        suggestedProjectId: getActiveTab().projectId || "P-001",
        mentions: [],
        aiHint: "新收集原始信息，待确认是否建项或并入已有事项"
      });
      saveState();
      renderAll();
      toast("已加入收件箱 " + sid);
      return;
    }
    if (t.id === "newSubActionInput" && e.key === "Enter" && t.value.trim()) {
      const w = getItem(getActiveTab().inspector.id);
      if (w) {
        w.subActions.push({ id: "SA-" + Date.now(), title: t.value.trim(), ownerId: w.ownerId || "U-ME", done: false, due: "" });
        w.lastActiveAt = TODAY;
        saveState();
        renderInspector();
      }
      return;
    }
    if (t.id === "inspProgressText" && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      postInspectorProgress();
      return;
    }
    if (t.id === "aiInput" && e.key === "Enter" && t.value.trim()) {
      runAiQuery(t.value.trim());
      return;
    }
    if (t.id === "cliCmdInput" && e.key === "Enter") {
      executeCli(t.value);
      return;
    }
  });

  // Resizable Split Inspector Dragging
  (function initResizer() {
    let dragging = false;
    const resizer = document.getElementById("inspectorResizer");
    resizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      dragging = true;
      resizer.classList.add("dragging");
    });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const w = Math.max(340, Math.min(720, window.innerWidth - e.clientX - (state.ui.aiOpen ? 370 : 0)));
      state.ui.inspectorWidth = w;
      document.getElementById("inspectorPane").style.width = w + "px";
    });
    window.addEventListener("mouseup", () => {
      if (dragging) {
        dragging = false;
        resizer.classList.remove("dragging");
        saveState();
      }
    });
  })();

  // Drag & Drop local files onto #fileDropZone (when in Files view)
  document.addEventListener("dragover", (e) => {
    const dz = e.target.closest("#fileDropZone");
    if (dz) {
      e.preventDefault();
      dz.classList.add("drag-over");
    }
  });
  document.addEventListener("dragleave", (e) => {
    const dz = e.target.closest("#fileDropZone");
    if (dz) dz.classList.remove("drag-over");
  });
  document.addEventListener("drop", (e) => {
    const dz = e.target.closest("#fileDropZone");
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove("drag-over");
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    const tab = getActiveTab();
    const pid = tab.projectId || "P-001";
    const proj = getProject(pid);
    Array.from(files).forEach((file) => {
      const newFid = "FL-" + Date.now().toString().slice(-4) + Math.floor(Math.random() * 10);
      const ext = (file.name.split(".").pop() || "doc").toLowerCase();
      const sizeStr = file.size > 1048576 ? (file.size / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(file.size / 1024)) + " KB";
      state.data.files.unshift({
        id: newFid,
        name: file.name,
        ext,
        size: sizeStr,
        modifiedAt: TODAY + " 刚刚",
        projectId: pid,
        folder: state.ui.selectedFileFolder,
        diskPath: `${proj.rootPath}\\${state.ui.selectedFileFolder}\\${file.name}`,
        status: state.ui.selectedFileFolder === "99-未归档" ? "unfiled" : "ok",
        linkedItemIds: [],
        linkedMeetingIds: [],
        acceptanceCode: "",
        previewKind: "doc",
        previewText: `已从系统资源管理器拖入建立引用：${file.name} (${sizeStr})。`
      });
      state.ui.selectedFileId = newFid;
    });
    saveState();
    renderAll();
    toast(`已建立 ${files.length} 个本地文件引用`);
  });

  // Initial Render
  renderAll();
})();
