<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { Search } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { RouteKey } from '@/types/pmbook';

const store = usePmBookStore();
const query = ref('');
const selectedIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);

type PillTone = 'accent' | 'ok' | 'warn' | 'danger' | 'violet' | 'slate';

interface CmdRowEntry {
  key: string;
  badge: string;
  tone: PillTone;
  title: string;
  meta: string;
  action: () => void;
}

function normalizeTone(tone: string): PillTone {
  if (tone === 'indigo') return 'violet';
  if (tone === 'accent' || tone === 'ok' || tone === 'warn' || tone === 'danger' || tone === 'violet') {
    return tone;
  }
  return 'slate';
}

const routeEntries: { route: RouteKey; title: string; meta: string }[] = [
  { route: 'cockpit', title: '指挥中心', meta: '全局态势' },
  { route: 'projects', title: '项目矩阵', meta: '项目组合' },
  { route: 'inbox', title: '信息收件箱', meta: '待梳理线索' },
  { route: 'items', title: '事项台账', meta: '滚动事项' },
  { route: 'meetings', title: '会议与纪要', meta: '行动项提取' },
  { route: 'people', title: '共享人员池', meta: '跨项目人员' },
  { route: 'files', title: '本地资料映射', meta: '目录与验收' },
  { route: 'contracts', title: '合同与付款', meta: '条款与节点' },
  { route: 'worklogs', title: '工作与工时', meta: '工时与周报' },
  { route: 'settings', title: '系统设置', meta: '偏好与存储' },
];

const results = computed<CmdRowEntry[]>(() => {
  const q = query.value.trim().toLowerCase();
  const rows: CmdRowEntry[] = [];

  // 1. Reset to global scope
  if (!q || '全部项目全局视角指挥中心global'.includes(q)) {
    rows.push({
      key: 'cmd-global',
      badge: '视角',
      tone: 'accent',
      title: `回到全部项目全局视角 (${store.projects.length} 个项目)`,
      meta: '指挥中心',
      action: () => store.navigate('cockpit', null),
    });
  }

  // 2. Projects
  store.projects
    .filter((p) => !q || `${p.name} ${p.code} ${p.myRole} ${p.client}`.toLowerCase().includes(q))
    .slice(0, 10)
    .forEach((p) => {
      rows.push({
        key: `proj-${p.id}`,
        badge: '项目',
        tone: 'slate',
        title: `${p.name} (${p.myRole})`,
        meta: `${p.code} · ${p.phase}`,
        action: () => store.openInNewTab('items', p.id),
      });
    });

  // 3. Work Items
  store.workItems
    .filter((w) => !q || `${w.id} ${w.title} ${w.status}`.toLowerCase().includes(q))
    .slice(0, 6)
    .forEach((w) => {
      rows.push({
        key: `item-${w.id}`,
        badge: w.id,
        tone: normalizeTone(store.getStatusMeta(w.status).tone),
        title: w.title,
        meta: w.status,
        action: () => store.openInspector('item', w.id),
      });
    });

  // 4. People
  store.people
    .filter((u) => !q || `${u.name} ${u.title} ${u.dept}`.toLowerCase().includes(q))
    .slice(0, 4)
    .forEach((u) => {
      rows.push({
        key: `person-${u.id}`,
        badge: '人员',
        tone: 'violet',
        title: u.name,
        meta: u.title,
        action: () => store.openInspector('person', u.id),
      });
    });

  // 5. Route shortcuts when searching
  if (q) {
    routeEntries
      .filter((r) => r.title.toLowerCase().includes(q) || r.meta.toLowerCase().includes(q) || r.route.includes(q))
      .forEach((r) => {
        rows.push({
          key: `route-${r.route}`,
          badge: '页面',
          tone: 'ok',
          title: r.title,
          meta: r.meta,
          action: () => store.navigate(r.route),
        });
      });
  }

  return rows;
});

watch(results, () => {
  selectedIndex.value = 0;
});

watch(
  () => store.cmdPaletteOpen,
  async (open) => {
    if (open) {
      query.value = '';
      selectedIndex.value = 0;
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

function close(): void {
  store.cmdPaletteOpen = false;
}

function runEntry(entry: CmdRowEntry | undefined): void {
  if (!entry) return;
  entry.action();
  close();
}

function moveSelection(delta: number): void {
  const len = results.value.length;
  if (len === 0) return;
  selectedIndex.value = (selectedIndex.value + delta + len) % len;
}
</script>

<template>
  <div
    v-if="store.cmdPaletteOpen"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="全局命令与项目切换面板"
    @click.self="close"
    @keydown.esc.prevent="close"
  >
    <div class="cmd-card">
      <div class="cmd-input-wrap">
        <Search :size="16" style="color: var(--text-muted); flex-shrink: 0" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          autocomplete="off"
          :placeholder="`输入项目名（支持从 ${store.projects.length} 个项目速查）、事项编号/标题、人员或页面...`"
          @keydown.down.prevent="moveSelection(1)"
          @keydown.up.prevent="moveSelection(-1)"
          @keydown.enter.prevent="runEntry(results[selectedIndex])"
        />
        <kbd>ESC</kbd>
      </div>

      <div class="cmd-results">
        <div
          v-if="results.length === 0"
          style="padding: 24px 12px; text-align: center; font-size: 12px; color: var(--text-muted)"
        >
          未找到匹配「{{ query }}」的项目、事项或人员
        </div>

        <div
          v-for="(r, idx) in results"
          :key="r.key"
          class="cmd-row"
          :style="idx === selectedIndex ? { background: 'var(--bg-active)' } : undefined"
          @mouseenter="selectedIndex = idx"
          @click="runEntry(r)"
        >
          <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
            <span class="pill pill-square" :class="r.tone">{{ r.badge }}</span>
            <span style="font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ r.title }}
            </span>
          </div>
          <span style="font-size: 11px; color: var(--text-muted); flex-shrink: 0">{{ r.meta }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
