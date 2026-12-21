<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { FolderOpen } from 'lucide-vue-next';
import { PM_LIFECYCLE_FOLDERS } from '@/data/seed';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, guardDirtyFormClose, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import { buildProjectSubfolderName, joinDirectoryPath } from '@/utils/projectFolder';
import type { Project, ProjectRole } from '@/types/pmbook';

interface NewProjectDraft {
  name: string;
  code: string;
  client: string;
  myRole: ProjectRole;
  phase: string;
  budgetDaysInput: string;
  rootPath: string;
  initFolders: boolean;
}

interface PendingCreatedProject {
  project: Project;
  form: NewProjectDraft;
  error: string;
}

const NEW_PROJECT_DRAFT_KEY = 'new-project';

const store = usePmBookStore();

const phasePresets = ['启动筹备', '需求调研', '方案设计', '实施开发', '联调测试', '初验交付', '终验归档', '运维保障'];

const name = ref('');
const code = ref('');
const client = ref('');
const myRole = ref<ProjectRole>('项目经理');
const phase = ref('启动筹备');
const budgetDaysInput = ref<string>('');
const rootPath = ref('');
const initFolders = ref(store.workspaceConfig.defaultAutoInitFolders);
const configuredBaseDir = ref('');
const submitting = ref(false);
const retryingInit = ref(false);
const pickingDir = ref(false);
const formError = ref('');
const createdProject = ref<Project | null>(null);
const projectPersisted = ref(false);
const initFolderError = ref('');
// The modal stays mounted across navigation. Keep an unfinished creation
// attached to its originating workspace instead of creating it a second time.
const pendingCreatedProjects = new Map<string, PendingCreatedProject>();

const nameInputRef = ref<HTMLInputElement | null>(null);

const configuredFolderTemplates = computed(() =>
  store.workspaceConfig.folderTemplates.length > 0
    ? store.workspaceConfig.folderTemplates
    : PM_LIFECYCLE_FOLDERS
);

const folderTemplateCount = computed(() => configuredFolderTemplates.value.length);

const folderTemplatePreview = computed(() => {
  const list = configuredFolderTemplates.value;
  if (list.length <= 2) return list.join('、');
  return `${list[0]} ~ ${list[list.length - 1]}`;
});

const isDirty = computed<boolean>(() => {
  if (createdProject.value) return false;
  return Boolean(
    name.value.trim() ||
      code.value.trim() ||
      client.value.trim() ||
      String(budgetDaysInput.value ?? '').trim() ||
      rootPath.value.trim() ||
      myRole.value.trim() !== '项目经理' ||
      phase.value.trim() !== '启动筹备' ||
      initFolders.value !== store.workspaceConfig.defaultAutoInitFolders
  );
});

function currentForm(): NewProjectDraft {
  return {
    name: name.value,
    code: code.value,
    client: client.value,
    myRole: myRole.value,
    phase: phase.value,
    budgetDaysInput: String(budgetDaysInput.value ?? ''),
    rootPath: rootPath.value,
    initFolders: initFolders.value,
  };
}

function rememberPendingProject(namespace: string): void {
  if (!namespace || !createdProject.value || projectPersisted.value) return;
  const form = currentForm();
  pendingCreatedProjects.set(namespace, { project: createdProject.value, form, error: initFolderError.value });
  if (namespace === store.activeWorkspaceNamespace) saveFormDraft(NEW_PROJECT_DRAFT_KEY, form);
}

watch(
  [() => store.newProjectModalOpen, () => store.activeWorkspaceNamespace],
  async ([open, namespace], [wasOpen, previousNamespace]) => {
    if (wasOpen && namespace !== previousNamespace) rememberPendingProject(previousNamespace);
    if (open) {
      const pending = pendingCreatedProjects.get(namespace);
      const draft = pending?.form ?? loadFormDraft<NewProjectDraft>(NEW_PROJECT_DRAFT_KEY);
      if (draft) {
        name.value = draft.name ?? '';
        code.value = draft.code ?? '';
        client.value = draft.client ?? '';
        myRole.value = draft.myRole || '项目经理';
        phase.value = draft.phase || '启动筹备';
        budgetDaysInput.value = String(draft.budgetDaysInput ?? '');
        rootPath.value = draft.rootPath ?? '';
        initFolders.value =
          typeof draft.initFolders === 'boolean'
            ? draft.initFolders
            : store.workspaceConfig.defaultAutoInitFolders;
      } else {
        name.value = '';
        code.value = '';
        client.value = '';
        myRole.value = '项目经理';
        phase.value = '启动筹备';
        budgetDaysInput.value = '';
        rootPath.value = '';
        initFolders.value = store.workspaceConfig.defaultAutoInitFolders;
      }
      formError.value = '';
      createdProject.value = pending?.project ?? null;
      projectPersisted.value = false;
      initFolderError.value = pending?.error || (pending ? '项目尚未保存成功，请重试保存。' : '');
      submitting.value = false;
      retryingInit.value = false;
      await nextTick();
      nameInputRef.value?.focus();
    }
  }
);

watch([name, code, client, myRole, phase, budgetDaysInput, rootPath, initFolders], () => {
  if (!store.newProjectModalOpen) return;
  if (createdProject.value) {
    rememberPendingProject(store.activeWorkspaceNamespace);
    return;
  }
  if (isDirty.value) {
    saveFormDraft<NewProjectDraft>(NEW_PROJECT_DRAFT_KEY, currentForm());
  } else {
    clearFormDraft(NEW_PROJECT_DRAFT_KEY);
  }
});

function handleBackdropClick(): void {
  if (createdProject.value) {
    close();
  }
}

function close(): void {
  if (submitting.value || retryingInit.value) return;
  if (createdProject.value) {
    rememberPendingProject(store.activeWorkspaceNamespace);
    store.newProjectModalOpen = false;
    return;
  }
  guardDirtyFormClose({
    isDirty: isDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      store.newProjectModalOpen = false;
    },
  });
}

watch(
  () => store.newProjectModalOpen,
  (isOpen) => {
    if (!isOpen) return;
    void window.desktop?.getSettings?.().then((settings) => {
      configuredBaseDir.value = settings?.projectBaseDir?.trim() || '';
    }).catch(() => {});
  },
  { immediate: true }
);

async function handleSelectDirectory(): Promise<void> {
  if (!window.desktop?.selectDirectory) {
    store.pushToast('当前为浏览器预览模式，请手动输入路径或在桌面端选择文件夹');
    return;
  }
  pickingDir.value = true;
  try {
    const selected = await window.desktop.selectDirectory();
    if (selected) {
      const resolved = await store.resolveProjectFolderSelection('', selected, {
        code: code.value,
        name: name.value,
        createIfNeeded: false,
      });
      if (resolved) {
        rootPath.value = resolved.dir;
      }
    }
  } catch {
    formError.value = '无法打开系统文件夹选择器，请重试或手动填写路径。';
  } finally {
    pickingDir.value = false;
  }
}

function handleUseBaseSubdir(): void {
  const base = configuredBaseDir.value.trim();
  if (!base) return;
  const fallbackNum = String(store.projects.length + 1).padStart(3, '0');
  const folderName = buildProjectSubfolderName(code.value.trim() || `PRJ-${fallbackNum}`, name.value, fallbackNum);
  rootPath.value = joinDirectoryPath(base, folderName);
}

async function runFolderInitForCreated(proj: Project, targetRoot: string): Promise<boolean> {
  initFolderError.value = '';
  try {
    const res = await store.initFoldersForProject(targetRoot);
    if (res) {
      await store.syncProjectFilesFromDisk(proj.id).catch(() => {});
      void window.desktop?.watchProjectDir?.(proj.id, targetRoot);
      store.pushToast(
        res.created.length > 0
          ? `已按配置模板在本地初始化创建 ${res.created.length} 个目录`
          : `已校验本地目录，配置模板中的 ${folderTemplateCount.value} 个目录均已就绪`,
        'success'
      );
      return true;
    }
    return true;
  } catch (err) {
    initFolderError.value = err instanceof Error ? err.message : '无法在指定路径创建项目目录，请检查路径有效性或权限。';
    return false;
  }
}

async function handleRetryInitFolders(): Promise<void> {
  const proj = createdProject.value;
  const cleanRoot = rootPath.value.trim();
  if (!proj) return;
  retryingInit.value = true;
  try {
    if (!await store.flushPendingPersistence()) {
      initFolderError.value = '项目尚未保存成功，请重试保存。';
      return;
    }
    projectPersisted.value = true;
    pendingCreatedProjects.delete(store.activeWorkspaceNamespace);
    clearFormDraft(NEW_PROJECT_DRAFT_KEY);
    if (cleanRoot && cleanRoot !== proj.rootPath) {
      const relocated = await store.relocateProjectRoot(proj.id, cleanRoot);
      if (!relocated) {
        initFolderError.value = '项目目录处理尚未完成，请根据提示重试。';
        return;
      }
    }
    const ok = !cleanRoot || !initFolders.value || await runFolderInitForCreated(proj, cleanRoot);
    if (ok) {
      store.newProjectModalOpen = false;
    }
  } catch (error) {
    initFolderError.value = error instanceof Error ? error.message : '项目目录处理失败，请重试。';
  } finally {
    retryingInit.value = false;
  }
}

async function handleSubmit(): Promise<void> {
  // Never allow duplicate project creation if Step 1 already succeeded
  if (createdProject.value) {
    await handleRetryInitFolders();
    return;
  }
  const trimmedName = name.value.trim();
  if (!trimmedName) {
    formError.value = '请输入项目名称。';
    nameInputRef.value?.focus();
    return;
  }
  const rawBudget = String(budgetDaysInput.value ?? '').trim();
  let parsedBudget: number | null = null;
  if (rawBudget !== '') {
    const n = Number(rawBudget);
    if (!Number.isFinite(n) || n <= 0) {
      formError.value = '预算人天请输入大于 0 的数字，或留空表示暂未确定。';
      return;
    }
    parsedBudget = n;
  }

  formError.value = '';
  initFolderError.value = '';
  submitting.value = true;
  const cleanRoot = rootPath.value.trim();
  const willInitFolders = Boolean(cleanRoot && initFolders.value);
  try {
    // Step 1: Create project record cleanly (defer disk scan when folder init is requested so messages never contradict)
    const proj = await store.createProject({
      name: trimmedName,
      code: code.value.trim() || undefined,
      client: client.value.trim() || undefined,
      myRole: myRole.value.trim() || '项目经理',
      phase: phase.value.trim() || '启动筹备',
      budgetDays: parsedBudget,
      rootPath: cleanRoot || undefined,
      initFolders: false,
      skipInitialScan: willInitFolders,
    });
    if (!proj) {
      formError.value = '项目尚未创建，请检查工作区状态后重试。';
      return;
    }
    createdProject.value = proj;
    if (!await store.flushPendingPersistence()) {
      initFolderError.value = '项目尚未保存成功，请重试保存。';
      return;
    }
    projectPersisted.value = true;
    pendingCreatedProjects.delete(store.activeWorkspaceNamespace);
    clearFormDraft(NEW_PROJECT_DRAFT_KEY);

    // Step 2: Optionally initialize local folders — if this fails, keep project created and offer retry
    if (willInitFolders) {
      const ok = await runFolderInitForCreated(proj, cleanRoot);
      if (!ok) {
        return;
      }
    }
    store.newProjectModalOpen = false;
  } catch (err) {
    formError.value = err instanceof Error ? `创建项目失败：${err.message}` : '创建项目失败，请重试。';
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
    @click.self="handleBackdropClick"
    @keydown.esc.prevent.stop="close"
  >
    <form
      class="action-modal-card new-project-card"
      @submit.prevent="handleSubmit"
    >
      <div class="modal-head">
        <div>
          <h3 id="new-project-modal-title" class="modal-title">
            新建项目并映射本地工作目录
          </h3>
          <p class="modal-subtitle">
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
            项目名称 <span class="required-mark">*</span>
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
          <input
            id="np-role"
            v-model="myRole"
            type="text"
            list="pmbook-role-presets"
            class="field-input"
            placeholder="如：项目经理 / 架构师 / 交付经理..."
          />
          <datalist id="pmbook-role-presets">
            <option v-for="role in store.allProjectRoles" :key="role" :value="role" />
          </datalist>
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
          <label for="np-budget" class="field-label">预算人天 (选填)</label>
          <input
            id="np-budget"
            v-model="budgetDaysInput"
            type="number"
            min="0"
            step="any"
            class="field-input tabular"
            :disabled="Boolean(createdProject)"
            placeholder="留空表示暂未确定预算"
          />
        </div>
      </div>

      <!-- Local Directory Binding -->
      <div class="section-block local-dir-section">
        <div class="field-group">
          <label for="np-root-path" class="field-label">本地项目根目录 (可选)</label>
          <div class="dir-picker-row">
            <input
              id="np-root-path"
              v-model="rootPath"
              type="text"
              class="field-input mono dir-path-input"
              placeholder="/Users/.../Projects/项目文件夹（可留空稍后绑定）"
            />
            <button
              type="button"
              class="btn-secondary"
              :disabled="pickingDir"
              @click="handleSelectDirectory"
            >
              <FolderOpen :size="14" class="dir-picker-icon" />
              <span>{{ pickingDir ? '选择中...' : '选择目录' }}</span>
            </button>
            <button
              v-if="configuredBaseDir"
              type="button"
              class="btn-secondary"
              :title="`使用总目录（${configuredBaseDir}）下的专属子文件夹`"
              @click="handleUseBaseSubdir"
            >
              <span>总目录下自动分目录</span>
            </button>
          </div>
        </div>

        <div v-if="rootPath.trim()" class="init-folders-row">
          <div class="init-folders-copy">
            <div class="init-folders-title">
              创建项目后立即按配置模板初始化本地文件夹（共 {{ folderTemplateCount }} 个目录）
            </div>
            <div class="init-folders-desc">
              将按系统配置模板创建（{{ folderTemplatePreview }}），可在「系统配置 → 业务模板与目录配置」中自定义。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            class="pm-switch"
            :aria-checked="initFolders"
            :aria-label="`创建项目后立即按配置模板初始化本地文件夹（共 ${folderTemplateCount} 个目录）`"
            @click="initFolders = !initFolders"
          >
            <span class="pm-switch-thumb" />
          </button>
        </div>
      </div>

      <div
        v-if="createdProject && initFolderError"
        role="alert"
        class="init-error-alert"
      >
        <div class="init-created-ok">
          {{ projectPersisted ? '✓ 项目已保存' : '项目等待保存' }}「{{ createdProject.name }}」({{ createdProject.id }})，不会重复创建
        </div>
        <div class="init-created-err">
          {{ initFolderError }}
        </div>
        <div class="init-created-hint">
          {{ projectPersisted ? '你可以修改上方的本地目录路径后重试，或关闭窗口先进入项目。' : '请先重试保存，项目表单仍会保留。' }}
        </div>
      </div>

      <div
        v-else-if="formError"
        role="alert"
        class="form-error-banner"
      >
        {{ formError }}
      </div>

      <div class="modal-footer">
        <template v-if="createdProject">
          <button type="button" class="btn-secondary" :disabled="retryingInit" @click="close">
            先进入项目
          </button>
          <button
            type="button"
            class="btn-primary"
            :disabled="retryingInit || (projectPersisted && !rootPath.trim())"
            @click="handleRetryInitFolders"
          >
            {{ retryingInit ? '正在重试...' : projectPersisted ? '重试初始化目录' : '重试保存项目' }}
          </button>
        </template>
        <template v-else>
          <button type="button" class="btn-ghost" :disabled="submitting" @click="close">取消</button>
          <button
            type="submit"
            class="btn-primary"
            :disabled="submitting || !name.trim()"
          >
            {{ submitting ? '创建中...' : '创建项目' }}
          </button>
        </template>
      </div>
    </form>
  </div>
</template>

<style scoped>
.new-project-card {
  width: min(620px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.modal-subtitle {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.required-mark {
  color: var(--danger);
}

.local-dir-section {
  background: var(--bg-surface-2);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dir-picker-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dir-path-input {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
}

.dir-picker-icon {
  color: var(--accent);
}

.init-folders-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--border-hairline);
}

.init-folders-copy {
  min-width: 0;
}

.init-folders-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.init-folders-desc {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.init-error-alert {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--warn-soft);
  border: 1px solid var(--warn);
  color: var(--text-primary);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.init-created-ok {
  font-weight: 650;
  color: var(--ok);
}

.init-created-err {
  color: var(--danger);
}

.init-created-hint {
  font-size: 11px;
  color: var(--text-secondary);
}

.form-error-banner {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}

.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
</style>
