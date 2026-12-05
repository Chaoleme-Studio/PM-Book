<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { FolderOpen } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { ProjectRole } from '@/types/pmbook';

const store = usePmBookStore();

const roles: ProjectRole[] = ['项目经理', '项目负责人', '主管', '项目参与者', '技术顾问'];
const phasePresets = ['启动筹备', '需求调研', '方案设计', '实施开发', '联调测试', '初验交付', '终验归档', '运维保障'];

const name = ref('');
const code = ref('');
const client = ref('');
const myRole = ref<ProjectRole>('项目经理');
const phase = ref('启动筹备');
const budgetDays = ref<number>(100);
const rootPath = ref('');
const initFolders = ref(false);
const submitting = ref(false);
const pickingDir = ref(false);
const formError = ref('');

const nameInputRef = ref<HTMLInputElement | null>(null);

watch(
  () => store.newProjectModalOpen,
  async (open) => {
    if (open) {
      name.value = '';
      code.value = '';
      client.value = '';
      myRole.value = '项目经理';
      phase.value = '启动筹备';
      budgetDays.value = 100;
      rootPath.value = '';
      initFolders.value = false;
      formError.value = '';
      submitting.value = false;
      await nextTick();
      nameInputRef.value?.focus();
    }
  }
);

function close(): void {
  if (submitting.value) return;
  store.newProjectModalOpen = false;
}

async function handleSelectDirectory(): Promise<void> {
  if (!window.desktop?.selectDirectory) {
    store.pushToast('当前为浏览器预览模式，请手动输入路径或在桌面端选择文件夹');
    return;
  }
  pickingDir.value = true;
  try {
    const selected = await window.desktop.selectDirectory();
    if (selected) {
      rootPath.value = selected;
    }
  } catch {
    formError.value = '无法打开系统文件夹选择器，请重试或手动填写路径。';
  } finally {
    pickingDir.value = false;
  }
}

async function handleSubmit(): Promise<void> {
  const trimmedName = name.value.trim();
  if (!trimmedName) {
    formError.value = '请输入项目名称。';
    nameInputRef.value?.focus();
    return;
  }
  formError.value = '';
  submitting.value = true;
  try {
    await store.createProject({
      name: trimmedName,
      code: code.value.trim() || undefined,
      client: client.value.trim() || undefined,
      myRole: myRole.value,
      phase: phase.value.trim() || '启动筹备',
      budgetDays: Number(budgetDays.value) || 100,
      rootPath: rootPath.value.trim() || undefined,
      initFolders: Boolean(rootPath.value.trim() && initFolders.value),
    });
    store.newProjectModalOpen = false;
  } catch {
    formError.value = '创建项目失败，请检查输入或本地目录权限。';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div
    v-if="store.newProjectModalOpen"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="new-project-modal-title"
    @click.self="close"
    @keydown.esc.prevent="close"
  >
    <form
      class="action-modal-card"
      style="width: min(560px, 92vw); display: flex; flex-direction: column; gap: 14px"
      @submit.prevent="handleSubmit"
    >
      <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px">
        <div>
          <h3 id="new-project-modal-title" style="margin: 0; font-size: 15px; font-weight: 650">
            新建项目并映射本地工作目录
          </h3>
          <p style="margin: 3px 0 0; font-size: 11.5px; color: var(--text-muted)">
            创建真实项目台账，可选绑定本地硬盘根目录以建立稳定文件映射
          </p>
        </div>
        <button
          type="button"
          class="icon-btn"
          title="关闭"
          aria-label="关闭新建项目窗口"
          @click="close"
        >
          ✕
        </button>
      </div>

      <div class="form-grid-2">
        <div class="field-group">
          <label for="np-name" class="field-label">
            项目名称 <span style="color: var(--danger)">*</span>
          </label>
          <input
            id="np-name"
            ref="nameInputRef"
            v-model="name"
            type="text"
            required
            class="field-input"
            placeholder="例如：智慧政务二期交付项目"
          />
        </div>

        <div class="field-group">
          <label for="np-code" class="field-label">项目编号 (选填)</label>
          <input
            id="np-code"
            v-model="code"
            type="text"
            class="field-input mono"
            placeholder="自动生成 PRJ-001"
          />
        </div>

        <div class="field-group">
          <label for="np-client" class="field-label">甲方 / 业务部门</label>
          <input
            id="np-client"
            v-model="client"
            type="text"
            class="field-input"
            placeholder="例如：数字政通事业部 / 客户单位"
          />
        </div>

        <div class="field-group">
          <label for="np-role" class="field-label">我的角色</label>
          <select id="np-role" v-model="myRole" class="field-select">
            <option v-for="role in roles" :key="role" :value="role">
              {{ role }}
            </option>
          </select>
        </div>

        <div class="field-group">
          <label for="np-phase" class="field-label">当前阶段</label>
          <input
            id="np-phase"
            v-model="phase"
            type="text"
            list="np-phase-list"
            class="field-input"
            placeholder="例如：启动筹备"
          />
          <datalist id="np-phase-list">
            <option v-for="preset in phasePresets" :key="preset" :value="preset" />
          </datalist>
        </div>

        <div class="field-group">
          <label for="np-budget" class="field-label">预算人天</label>
          <input
            id="np-budget"
            v-model.number="budgetDays"
            type="number"
            min="1"
            step="1"
            class="field-input tabular"
            placeholder="100"
          />
        </div>
      </div>

      <!-- Local Directory Binding -->
      <div
        class="section-block"
        style="background: var(--bg-surface-2); display: flex; flex-direction: column; gap: 10px"
      >
        <div class="field-group">
          <label for="np-root-path" class="field-label">本地项目根目录 (可选)</label>
          <div style="display: flex; align-items: center; gap: 8px">
            <input
              id="np-root-path"
              v-model="rootPath"
              type="text"
              class="field-input mono"
              style="flex: 1; font-size: 11.5px"
              placeholder="/Users/.../Projects/项目文件夹（可留空稍后绑定）"
            />
            <button
              type="button"
              class="btn-secondary"
              :disabled="pickingDir"
              @click="handleSelectDirectory"
            >
              <FolderOpen :size="14" style="color: var(--accent)" />
              <span>{{ pickingDir ? '选择中...' : '选择目录' }}</span>
            </button>
          </div>
        </div>

        <div
          style="
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding-top: 8px;
            border-top: 1px solid var(--border-hairline);
          "
        >
          <div style="min-width: 0">
            <div style="font-size: 12px; font-weight: 600; color: var(--text-primary)">
              自动初始化 13 段生命周期文件夹
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px">
              按需创建 01-前期对接 ~ 12-结项归档 及 99-未归档（默认关闭以保持现有目录原貌）
            </div>
          </div>
          <button
            type="button"
            role="switch"
            class="pm-switch"
            :aria-checked="initFolders"
            aria-label="自动初始化 13 段生命周期文件夹"
            :disabled="!rootPath.trim()"
            @click="initFolders = !initFolders"
          >
            <span class="pm-switch-thumb" />
          </button>
        </div>
      </div>

      <div
        v-if="formError"
        role="alert"
        style="
          padding: 8px 10px;
          border-radius: var(--radius-sm);
          background: var(--danger-soft);
          color: var(--danger);
          font-size: 12px;
        "
      >
        {{ formError }}
      </div>

      <div style="display: flex; align-items: center; justify-content: flex-end; gap: 8px">
        <button type="button" class="btn-ghost" :disabled="submitting" @click="close">取消</button>
        <button
          type="submit"
          class="btn-primary"
          :disabled="submitting || !name.trim()"
        >
          {{ submitting ? '创建中...' : '创建项目' }}
        </button>
      </div>
    </form>
  </div>
</template>
