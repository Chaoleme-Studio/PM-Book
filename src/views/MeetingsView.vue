<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Check,
  ExternalLink,
  FileAudio,
  FileText,
  FolderSearch,
  Plus,
  Trash2,
  Video,
  Volume2,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { Meeting, MeetingMediaFile, WorkItem } from '@/types/pmbook';

const store = usePmBookStore();

// Explicit in-view project filter ('ALL' or projectId)
const selectedProjectFilter = ref<string>(store.activeTab.projectId ?? 'ALL');

const showCreateForm = ref(false);
const newTitle = ref('');
const newMeetingDate = ref<string>(store.currentDate);
const newMeetingTime = ref<string>('');
const newProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
const newLocation = ref('');
const newAudioFile = ref('');
const newAudioMeta = ref<{ name: string; path: string; size?: string } | null>(null);
const newNotes = ref('');

const editingDateMeetingId = ref<string | null>(null);
const editMeetingDateDraft = ref<string>('');
const editMeetingTimeDraft = ref<string>('');

function startEditMeetingDate(mtg: Meeting): void {
  editingDateMeetingId.value = mtg.id;
  const parts = (mtg.date || '').trim().split(/\s+/);
  editMeetingDateDraft.value = /^\d{4}-\d{2}-\d{2}$/.test(parts[0] || '') ? parts[0] : store.currentDate;
  editMeetingTimeDraft.value = parts[1] && /^\d{2}:\d{2}/.test(parts[1]) ? parts[1].slice(0, 5) : '';
}

function saveEditMeetingDate(mtgId: string): void {
  const d = editMeetingDateDraft.value.trim();
  if (!d) return;
  const t = editMeetingTimeDraft.value.trim();
  store.updateMeeting(mtgId, { date: t ? `${d} ${t}` : d });
  editingDateMeetingId.value = null;
}

const transcriptOpen = ref(true);
const transcriptDraft = ref('');

const candOwnerId = ref<string>(store.activePeople[0]?.id ?? store.people[0]?.id ?? 'U-ME');
const candText = ref('');
const candTargetItemId = ref('');

watch(
  () => store.activeTab.projectId,
  (pid) => {
    selectedProjectFilter.value = pid ?? 'ALL';
  }
);

watch(
  () => store.selectedMeetingId,
  (mtgId) => {
    if (!mtgId || selectedProjectFilter.value === 'ALL') return;
    const mtg = store.meetings.find((m) => m.id === mtgId);
    if (mtg && mtg.projectId !== selectedProjectFilter.value && !mtg.relatedProjectIds.includes(selectedProjectFilter.value)) {
      selectedProjectFilter.value = mtg.projectId || 'ALL';
    }
  },
  { immediate: true }
);

watch(
  () => [store.scopedProject?.id, store.activeProjects.length, selectedProjectFilter.value],
  () => {
    if (selectedProjectFilter.value !== 'ALL') {
      newProjectId.value = selectedProjectFilter.value;
    } else if (store.scopedProject) {
      newProjectId.value = store.scopedProject.id;
    } else if (!newProjectId.value || !store.projects.some((p) => p.id === newProjectId.value)) {
      newProjectId.value = store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '';
    }
  }
);

const scopedMeetings = computed<Meeting[]>(() => {
  const pid = selectedProjectFilter.value;
  if (!pid || pid === 'ALL') return store.meetings;
  return store.meetings.filter((m) => m.projectId === pid || m.relatedProjectIds.includes(pid));
});

const currentMeeting = computed<Meeting | null>(() => {
  return (
    scopedMeetings.value.find((m) => m.id === store.selectedMeetingId) ??
    scopedMeetings.value[0] ??
    null
  );
});

const selectableWorkItems = computed(() => {
  const mtg = currentMeeting.value;
  if (!mtg || !mtg.projectId) return store.workItems;
  const scoped = store.workItems.filter(
    (w) => w.projectId === mtg.projectId || w.relatedProjectIds.includes(mtg.projectId)
  );
  return scoped.length > 0 ? scoped : store.workItems;
});

function detectMediaKind(fileNameOrPath: string): MeetingMediaFile['kind'] {
  const clean = fileNameOrPath.split(/[?#]/)[0];
  const ext = clean.includes('.') ? clean.slice(clean.lastIndexOf('.') + 1).toLowerCase() : '';
  if (['mp4', 'mov', 'webm', 'mkv', 'm4v'].includes(ext)) return 'video';
  if (['m4a', 'mp3', 'wav', 'aac', 'ogg', 'flac'].includes(ext)) return 'audio';
  return 'doc';
}

function isAbsolutePath(filePath: string): boolean {
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  return /^(\/|\\|[a-zA-Z]:[\\/])/.test(trimmed);
}

function baseFileName(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

function mediaSrc(filePath: string): string {
  return `pmbook-media://local?path=${encodeURIComponent(filePath)}`;
}

function mediaKindLabel(kind: MeetingMediaFile['kind']): string {
  if (kind === 'video') return '录屏视频';
  if (kind === 'audio') return '会议录音';
  return '会议文档';
}

function mediaKindTone(kind: MeetingMediaFile['kind']): string {
  if (kind === 'video') return 'violet';
  if (kind === 'audio') return 'accent';
  return 'slate';
}

const activeMediaList = computed<MeetingMediaFile[]>(() => currentMeeting.value?.mediaFiles ?? []);

watch(
  currentMeeting,
  (mtg) => {
    if (mtg && store.selectedMeetingId !== mtg.id) {
      store.selectedMeetingId = mtg.id;
    }
  },
  { immediate: true }
);

watch(
  () => currentMeeting.value?.id,
  () => {
    candTargetItemId.value = '';
    editingDateMeetingId.value = null;
  }
);

watch(
  () => [currentMeeting.value?.id, currentMeeting.value?.transcriptSnippet] as const,
  ([, snippet]) => {
    transcriptDraft.value = snippet ?? '';
  },
  { immediate: true }
);

watch(showCreateForm, (open) => {
  if (open) {
    newMeetingDate.value = store.currentDate;
  }
});

const transcriptDirty = computed<boolean>(() =>
  Boolean(currentMeeting.value && transcriptDraft.value !== (currentMeeting.value.transcriptSnippet ?? ''))
);

function saveTranscriptDraft(): void {
  const mtg = currentMeeting.value;
  if (!mtg) return;
  if (transcriptDraft.value === (mtg.transcriptSnippet ?? '')) return;
  store.updateMeeting(mtg.id, { transcriptSnippet: transcriptDraft.value });
}

function confirmDeleteMeeting(mtg: Meeting): void {
  const mtgId = mtg.id;
  store.openConfirmDialog({
    title: '确认删除会议',
    message: `确定要删除会议「${mtg.title}」（${mtg.date}）吗？已转化的事项与推进历史将完整保留。`,
    danger: true,
    confirmText: '确认删除',
    onConfirm: () => store.deleteMeeting(mtgId),
  });
}

function unresolvedCount(meeting: Meeting): number {
  return meeting.candidates.filter(store.isMeetingCandidateUnresolved).length;
}

function pillTone(tone: string): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function linkedItemStatus(itemId: string): { status: WorkItem['status']; tone: string } | null {
  if (!itemId) return null;
  const item = store.workItems.find((w) => w.id === itemId);
  if (!item) return null;
  return {
    status: item.status,
    tone: pillTone(store.getStatusMeta(item.status).tone),
  };
}

async function pickAudioOrDocFile(): Promise<void> {
  if (!window.desktop?.selectFiles) {
    store.pushToast('本地文件选择器仅在 Electron 桌面端可用，你也可以手动输入文件路径', 'info');
    return;
  }
  try {
    const picked = await window.desktop.selectFiles();
    if (picked.length > 0) {
      const first = picked[0];
      newAudioFile.value = first.absolutePath || first.name;
      newAudioMeta.value = {
        name: first.name,
        path: first.absolutePath || first.name,
        size: first.size,
      };
    }
  } catch {
    store.pushToast('选取文件失败，请重试', 'error');
  }
}

async function addMediaFilesToActiveMeeting(): Promise<void> {
  const activeMeeting = currentMeeting.value;
  if (!activeMeeting) return;
  if (!window.desktop?.selectFiles) {
    store.pushToast('本地录音 / 录屏视频选取与内嵌播放仅在 Electron 桌面端可用', 'info');
    return;
  }
  try {
    const picked = await window.desktop.selectFiles();
    if (picked.length === 0) return;
    for (const file of picked) {
      store.addMeetingMediaFile(activeMeeting.id, {
        name: file.name,
        kind: detectMediaKind(file.name),
        path: file.absolutePath || file.name,
        size: file.size,
      });
    }
  } catch {
    store.pushToast('选取录音或录屏文件失败，请重试', 'error');
  }
}

async function openMediaPath(pathStr: string): Promise<void> {
  if (!pathStr || pathStr === '暂未关联本地录音文件') return;
  if (window.desktop?.openLocalPath) {
    try {
      const errMsg = await window.desktop.openLocalPath(pathStr);
      if (errMsg) {
        store.pushToast(`无法打开该文件：${errMsg}`, 'error');
      }
    } catch {
      store.pushToast('调用系统默认应用打开失败，请检查文件是否存在', 'error');
    }
  } else {
    store.pushToast('用系统应用打开本地文件仅在 Electron 桌面端可用', 'info');
  }
}

async function revealAudioFile(pathStr: string): Promise<void> {
  if (!pathStr || pathStr === '暂未关联本地录音文件') return;
  if (window.desktop?.revealLocalPath) {
    try {
      await window.desktop.revealLocalPath(pathStr);
    } catch {
      store.pushToast('未能定位该本地路径', 'error');
    }
  } else {
    store.pushToast('本地路径定位仅在 Electron 桌面端可用', 'info');
  }
}

function submitCreateMeeting(): void {
  const title = newTitle.value.trim();
  if (!title) return;
  const trimmedAudio = newAudioFile.value.trim();
  if (trimmedAudio && !isAbsolutePath(trimmedAudio)) {
    store.pushToast('请填写本地文件的绝对路径、使用文件选择器，或留空', 'warn');
    return;
  }
  const datePart = newMeetingDate.value.trim() || store.currentDate;
  const timePart = newMeetingTime.value.trim();
  const meetingDateStr = timePart ? `${datePart} ${timePart}` : datePart;
  const created = store.createMeeting({
    projectId: newProjectId.value,
    title,
    date: meetingDateStr,
    location: newLocation.value,
    notes: newNotes.value,
  });
  if (newAudioMeta.value && newAudioMeta.value.path === trimmedAudio) {
    store.addMeetingMediaFile(created.id, {
      name: newAudioMeta.value.name,
      kind: detectMediaKind(newAudioMeta.value.name),
      path: newAudioMeta.value.path,
      size: newAudioMeta.value.size,
    });
  } else if (trimmedAudio && isAbsolutePath(trimmedAudio)) {
    store.addMeetingMediaFile(created.id, {
      name: baseFileName(trimmedAudio),
      kind: detectMediaKind(trimmedAudio),
      path: trimmedAudio,
    });
  }
  newTitle.value = '';
  newMeetingDate.value = store.currentDate;
  newMeetingTime.value = '';
  newLocation.value = '';
  newAudioFile.value = '';
  newAudioMeta.value = null;
  newNotes.value = '';
  showCreateForm.value = false;
}

function submitCandidate(): void {
  if (!currentMeeting.value) return;
  const text = candText.value.trim();
  if (!text) return;
  store.addMeetingCandidate(
    currentMeeting.value.id,
    candOwnerId.value || 'U-ME',
    text,
    candTargetItemId.value
  );
  candText.value = '';
  candTargetItemId.value = '';
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">会议中心 · 录音、录屏、纪要与事项双向打通</h1>
          <span class="pill slate tabular">{{ scopedMeetings.length }} 场会议</span>
        </div>
        <p class="view-subtitle">
          会议中的每句话可直接关联已有事项（自动沉淀进该事项的历史）或转为新事项，支持本地录音与录屏视频直接内嵌播放。
        </p>
      </div>
      <div class="view-toolbar">
        <select
          v-model="selectedProjectFilter"
          class="mini-select"
          aria-label="按项目筛选会议"
        >
          <option value="ALL">全部会议</option>
          <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
            {{ p.name }}
          </option>
        </select>
        <button
          type="button"
          class="btn-primary"
          @click="showCreateForm = !showCreateForm"
        >
          <X v-if="showCreateForm" :size="13" />
          <Plus v-else :size="13" />
          <span>{{ showCreateForm ? '收起表单' : '新建会议' }}</span>
        </button>
      </div>
    </div>

    <!-- Production Inline Create Meeting Form -->
    <form v-if="showCreateForm" class="panel-card" @submit.prevent="submitCreateMeeting">
      <div class="panel-head">
        <span class="panel-title">新建会议纪要与本地录音 / 录屏 / 文档索引</span>
        <button type="button" class="text-btn" @click="showCreateForm = false">关闭</button>
      </div>
      <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 10px">
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="mtg-title">会议主题 *</label>
            <input
              id="mtg-title"
              v-model="newTitle"
              type="text"
              class="field-input"
              placeholder="例如：二期初验准备与遗留项评审会"
              required
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="mtg-proj">归属项目</label>
            <select id="mtg-proj" v-model="newProjectId" class="field-select">
              <option value="">暂不指定项目</option>
              <option v-for="p in store.projects" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="mtg-date">实际会议日期与时间（默认今天，支持补录历史会议）</label>
            <div style="display: flex; gap: 6px; align-items: center">
              <input
                id="mtg-date"
                v-model="newMeetingDate"
                type="date"
                class="field-input mono tabular"
                style="flex: 1"
                required
              />
              <input
                v-model="newMeetingTime"
                type="time"
                class="field-input mono tabular"
                style="width: 112px"
                aria-label="会议时间（可选）"
                title="可选会议开始时间"
              />
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" for="mtg-loc">会议地点 / 线上频道</label>
            <input
              id="mtg-loc"
              v-model="newLocation"
              type="text"
              class="field-input"
              placeholder="例如：主楼 1102 会议室 / 腾讯会议"
            />
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="mtg-audio">关联本地录音 / 录屏 / 文档路径（可选）</label>
          <div style="display: flex; gap: 6px; align-items: center">
            <input
              id="mtg-audio"
              v-model="newAudioFile"
              type="text"
              class="field-input mono"
              style="flex: 1"
              placeholder="点击右侧按钮选取本地录音、录屏或附件..."
            />
            <button type="button" class="btn-secondary" @click="pickAudioOrDocFile">
              <FileAudio :size="13" />
              <span>选取本地文件</span>
            </button>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="mtg-notes">会议讨论要点（每行一条纪要）</label>
          <textarea
            id="mtg-notes"
            v-model="newNotes"
            rows="3"
            class="field-textarea"
            placeholder="输入会议核心决议、同步事项与讨论结论，按换行分段..."
          />
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 8px">
          <button type="button" class="btn-secondary" @click="showCreateForm = false">取消</button>
          <button type="submit" class="btn-primary" :disabled="!newTitle.trim()">
            保存会议纪要
          </button>
        </div>
      </div>
    </form>

    <!-- Empty State -->
    <div v-if="scopedMeetings.length === 0" class="panel-card">
      <div
        class="panel-body padded"
        style="padding: 40px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px"
      >
        <div style="font-size: 14px; font-weight: 650">
          {{ selectedProjectFilter === 'ALL' ? '尚无会议纪要记录' : '当前筛选项目下暂无会议记录' }}
        </div>
        <div style="font-size: 12px; color: var(--text-muted); max-width: 460px">
          记录项目周例会、评审会或甲方沟通会，可挂接本地录音/录屏视频直接内嵌播放，并将待确认行动项一键写入事项台账。
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: center">
          <button
            v-if="selectedProjectFilter !== 'ALL'"
            type="button"
            class="btn-secondary"
            @click="selectedProjectFilter = 'ALL'"
          >
            查看全部会议
          </button>
          <button type="button" class="btn-primary" @click="showCreateForm = true">
            <Plus :size="13" />
            <span>新建会议</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Split Meeting Workspace -->
    <div v-else class="meeting-layout">
      <!-- Left: Meeting List Card -->
      <div class="meeting-list-card">
        <div class="panel-head">
          <span class="panel-title">会议列表 ({{ scopedMeetings.length }})</span>
        </div>
        <div
          v-for="m in scopedMeetings"
          :key="m.id"
          class="meeting-list-item"
          :class="{ active: currentMeeting?.id === m.id }"
          @click="store.selectedMeetingId = m.id"
        >
          <div style="font-weight: 600; font-size: 12.5px; margin-bottom: 3px">
            {{ m.title }}
          </div>
          <div
            style="display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--text-muted)"
          >
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ m.date.slice(0, 10) }} · {{ store.getProject(m.projectId)?.name || '未归属项目' }}
            </span>
            <span v-if="unresolvedCount(m) > 0" class="pill warn tabular">
              {{ unresolvedCount(m) }} 项未关闭
            </span>
            <span v-else class="pill ok">已全部关闭</span>
          </div>
        </div>
      </div>

      <!-- Right: Active Meeting Detail Workspace -->
      <div v-if="currentMeeting" style="display: flex; flex-direction: column; gap: 12px">
        <div class="panel-card" style="margin-bottom: 0">
          <div class="panel-head">
            <div>
              <div style="font-size: 15px; font-weight: 680">{{ currentMeeting.title }}</div>
              <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                <template v-if="editingDateMeetingId === currentMeeting.id">
                  <input
                    v-model="editMeetingDateDraft"
                    type="date"
                    class="mini-input mono tabular"
                    style="height: 22px; font-size: 11px; width: 126px"
                    aria-label="修改实际会议日期"
                  />
                  <input
                    v-model="editMeetingTimeDraft"
                    type="time"
                    class="mini-input mono tabular"
                    style="height: 22px; font-size: 11px; width: 92px"
                    aria-label="修改实际会议时间"
                  />
                  <button
                    type="button"
                    class="btn-primary"
                    style="height: 22px; padding: 0 7px; font-size: 11px"
                    @click="saveEditMeetingDate(currentMeeting.id)"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    class="btn-ghost"
                    style="height: 22px; padding: 0 6px; font-size: 11px"
                    @click="editingDateMeetingId = null"
                  >
                    取消
                  </button>
                </template>
                <template v-else>
                  <span
                    class="tabular"
                    style="cursor: pointer; text-decoration: underline dotted"
                    title="点击修改实际会议日期（不影响记录创建时间）"
                    @click="startEditMeetingDate(currentMeeting)"
                  >
                    {{ currentMeeting.date }}
                  </span>
                  <span
                    v-if="currentMeeting.createdAt && currentMeeting.createdAt !== currentMeeting.date"
                    style="font-size: 10.5px; color: var(--text-faint)"
                  >
                    (录入于 {{ currentMeeting.createdAt }})
                  </span>
                </template>
                <span>· {{ currentMeeting.location }} · 主项目：</span>
                <strong>{{ store.getProject(currentMeeting.projectId)?.name || '未归属项目' }}</strong>
                <template v-if="currentMeeting.relatedProjectIds.length > 0">
                  · 关联：
                  <span
                    v-for="pid in currentMeeting.relatedProjectIds"
                    :key="pid"
                    class="pill slate pill-square"
                    style="margin-left: 3px"
                  >
                    {{ store.getProject(pid)?.name || pid }}
                  </span>
                </template>
              </div>
            </div>
            <div style="display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap">
              <button
                type="button"
                class="btn-secondary"
                @click="addMediaFilesToActiveMeeting"
              >
                <Video :size="13" />
                <span>添加录音 / 录屏视频</span>
              </button>
              <button
                type="button"
                class="btn-secondary"
                @click="transcriptOpen = !transcriptOpen"
              >
                {{ transcriptOpen ? '收起转写区' : '展开语音转写与逐字稿' }}
              </button>
              <button
                type="button"
                class="btn-ghost"
                style="color: var(--danger)"
                title="删除当前会议"
                aria-label="删除当前会议"
                @click="confirmDeleteMeeting(currentMeeting)"
              >
                <Trash2 :size="13" />
                <span>删除会议</span>
              </button>
            </div>
          </div>

          <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 12px">
            <!-- Embedded Audio & Screen-Recording Video Player Section -->
            <div>
              <div class="section-block-title">
                <span>🎬 录音与录屏视频内嵌播放区（本地直读，不复制原文件）</span>
                <span class="pill slate tabular">{{ activeMediaList.length }} 份媒体</span>
              </div>

              <div v-if="activeMediaList.length > 0">
                <div
                  v-for="m in activeMediaList"
                  :key="m.id"
                  class="media-player-card"
                >
                  <div
                    style="display: flex; align-items: center; justify-content: space-between; gap: 8px"
                  >
                    <div
                      style="display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1"
                    >
                      <Video
                        v-if="m.kind === 'video'"
                        :size="15"
                        style="color: var(--violet); flex-shrink: 0"
                      />
                      <Volume2
                        v-else-if="m.kind === 'audio'"
                        :size="15"
                        style="color: var(--accent); flex-shrink: 0"
                      />
                      <FileText
                        v-else
                        :size="15"
                        style="color: var(--text-secondary); flex-shrink: 0"
                      />
                      <span
                        class="mono"
                        style="font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                        :title="m.path"
                      >
                        {{ m.name }}
                      </span>
                      <span class="pill" :class="mediaKindTone(m.kind)">
                        {{ mediaKindLabel(m.kind) }}
                      </span>
                      <span
                        v-if="m.size"
                        class="tabular"
                        style="font-size: 11px; color: var(--text-muted); flex-shrink: 0"
                      >
                        {{ m.size }}
                      </span>
                    </div>

                    <div class="row-icon-actions">
                      <button
                        v-if="m.path"
                        type="button"
                        class="row-icon-btn"
                        title="用系统默认应用打开"
                        aria-label="系统打开"
                        @click="openMediaPath(m.path)"
                      >
                        <ExternalLink :size="13" />
                      </button>
                      <button
                        v-if="m.path"
                        type="button"
                        class="row-icon-btn"
                        title="在文件夹中定位"
                        aria-label="定位文件"
                        @click="revealAudioFile(m.path)"
                      >
                        <FolderSearch :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="移除关联（不删除本地原文件）"
                        aria-label="移除媒体关联"
                        @click="store.removeMeetingMediaFile(currentMeeting.id, m.id)"
                      >
                        <X :size="13" />
                      </button>
                    </div>
                  </div>

                  <video
                    v-if="m.kind === 'video' && m.path"
                    controls
                    preload="metadata"
                    :src="mediaSrc(m.path)"
                  />
                  <audio
                    v-else-if="m.kind === 'audio' && m.path"
                    controls
                    preload="metadata"
                    :src="mediaSrc(m.path)"
                  />
                  <div
                    v-else
                    style="margin-top: 6px; font-size: 11.5px; color: var(--text-muted); display: flex; align-items: center; justify-content: space-between; gap: 8px"
                  >
                    <span
                      class="mono"
                      style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                      :title="m.path"
                    >
                      {{ m.path || '示例文件，尚未关联本地路径' }}
                    </span>
                    <button
                      v-if="m.path"
                      type="button"
                      class="text-btn"
                      @click="openMediaPath(m.path)"
                    >
                      系统打开
                    </button>
                  </div>
                </div>
              </div>

              <div
                v-else
                class="audio-bar"
                style="justify-content: space-between; flex-wrap: wrap"
              >
                <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1">
                  <FileAudio :size="15" style="color: var(--text-muted); flex-shrink: 0" />
                  <span style="font-size: 12px; color: var(--text-muted)">
                    暂未关联本地录音或录屏视频（支持 mp4 / mov / webm / m4a / mp3 / wav 直接内嵌播放）
                  </span>
                </div>
                <button
                  type="button"
                  class="btn-secondary"
                  style="height: 26px; font-size: 11.5px"
                  @click="addMediaFilesToActiveMeeting"
                >
                  <Video :size="12" />
                  <span>添加录音 / 录屏视频</span>
                </button>
              </div>
            </div>

            <!-- Attendees -->
            <div
              style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px"
            >
              <span style="color: var(--text-muted)">参会与提及人员：</span>
              <span
                v-for="uid in currentMeeting.attendees"
                :key="uid"
                class="mention-tag"
                @click="store.openInspector('person', uid)"
              >
                @{{ store.getPerson(uid).name }}
              </span>
            </div>

            <!-- Reserved AI Voice Transcription & Manual Transcript Editor Section -->
            <div
              v-if="transcriptOpen"
              class="section-block"
              style="background: var(--bg-surface-2); display: flex; flex-direction: column; gap: 8px"
            >
              <div class="section-block-title" style="margin-bottom: 0; flex-wrap: wrap; gap: 8px">
                <span>🎙 AI 语音转写与逐字稿（预留扩展区）</span>
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                  <span
                    style="font-size: 11px"
                    :style="{ color: transcriptDirty ? 'var(--warn)' : 'var(--text-muted)' }"
                  >
                    {{ transcriptDirty ? '● 未保存（失焦自动保存）' : '✓ 失焦自动持久化' }}
                  </span>
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 24px; font-size: 11px; padding: 0 8px"
                    :disabled="!transcriptDirty"
                    @click="saveTranscriptDraft"
                  >
                    <Check :size="12" />
                    <span>保存逐字稿</span>
                  </button>
                  <span class="pill violet">Phase 2 · 即将支持</span>
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 24px; font-size: 11px; padding: 0 8px; opacity: 0.6; cursor: not-allowed"
                    disabled
                    title="二期将支持本地 Whisper / 云端语音转写 API 自动识别录音与说话人分段"
                  >
                    自动转写（本地 Whisper / API · 即将开放）
                  </button>
                </div>
              </div>
              <textarea
                v-model="transcriptDraft"
                rows="4"
                class="field-textarea mono"
                style="font-size: 12px; line-height: 1.6; resize: vertical"
                placeholder="当前支持手工粘贴或编辑会议录音逐字稿；Phase 2 接入本地 Whisper / 语音转写 API 后将自动提取说话人与时间戳并直接同步至此区域..."
                aria-label="会议逐字稿手工编辑与 AI 转写预留区"
                @change="saveTranscriptDraft"
                @blur="saveTranscriptDraft"
              />
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--text-muted); flex-wrap: wrap">
                <span>支持在此直接补充或修正逐字稿文本，作为后续结构化纪要与行动项提取的原始依据。</span>
                <span class="mono tabular">{{ transcriptDraft.length }} 字</span>
              </div>
            </div>

            <!-- Candidate Action Items Block (AI / Manual Confirmation Queue) -->
            <div
              class="section-block"
              style="border-color: rgba(124, 58, 237, 0.3); background: var(--violet-soft)"
            >
              <div class="section-block-title" style="color: var(--violet)">
                <span>
                  ✦ 会议待确认与未关闭行动项（共 {{ currentMeeting.candidates.length }} 项 · {{ unresolvedCount(currentMeeting) }} 项未关闭）
                </span>
              </div>

              <div
                v-if="currentMeeting.candidates.length > 0"
                style="display: flex; flex-direction: column; gap: 7px; margin-bottom: 10px"
              >
                <div
                  v-for="cand in currentMeeting.candidates"
                  :key="cand.id"
                  style="display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--bg-surface); padding: 7px 10px; border-radius: var(--radius-sm); border: 1px solid var(--border-hairline)"
                >
                  <div style="font-size: 12px; min-width: 0; flex: 1">
                    <div>{{ cand.text }}</div>
                    <div
                      style="font-size: 11px; color: var(--text-muted); margin-top: 3px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap"
                    >
                      <span>责任人：</span>
                      <span
                        class="mention-tag"
                        @click="store.openInspector('person', cand.ownerId)"
                      >
                        @{{ store.getPerson(cand.ownerId).name }}
                      </span>
                      <span>·</span>
                      <template v-if="cand.targetItemId">
                        <span>目标事项：</span>
                        <span
                          class="item-ref-tag"
                          @click="store.openInspector('item', cand.targetItemId, 'timeline')"
                        >
                          #{{ cand.targetItemId }}
                        </span>
                      </template>
                      <span v-else>确认后建为新事项</span>
                    </div>
                  </div>
                  <div style="flex-shrink: 0; display: flex; align-items: center; gap: 6px">
                    <template v-if="cand.confirmed">
                      <template v-if="cand.targetItemId && linkedItemStatus(cand.targetItemId)">
                        <span
                          class="pill"
                          :class="linkedItemStatus(cand.targetItemId)?.tone"
                          style="cursor: pointer"
                          :title="`关联事项 #${cand.targetItemId} 当前实时状态（仅已完成/已终止计为关闭）`"
                          @click="store.openInspector('item', cand.targetItemId, 'timeline')"
                        >
                          {{ linkedItemStatus(cand.targetItemId)?.status }}
                        </span>
                      </template>
                      <span
                        v-else
                        class="pill warn"
                        title="关联事项不存在，请核对会议行动项"
                      >
                        关联事项缺失
                      </span>
                    </template>
                    <button
                      v-else
                      type="button"
                      class="btn-primary"
                      style="height: 24px; font-size: 11px"
                      @click="store.confirmMeetingCandidate(currentMeeting.id, cand.id)"
                    >
                      确认写入台账
                    </button>
                  </div>
                </div>
              </div>
              <div
                v-else
                style="font-size: 12px; color: var(--text-muted); margin-bottom: 10px"
              >
                当前会议暂无待确认行动项，可在下方快速录入并指派责任人。
              </div>

              <!-- Inline Add Action Item Bar -->
              <form class="progress-composer" @submit.prevent="submitCandidate">
                <textarea
                  v-model="candText"
                  placeholder="快速添加一条会议待确认行动项（确认后自动写入台账或追加为已有事项推进记录）..."
                  @keydown.meta.enter.prevent="submitCandidate"
                  @keydown.ctrl.enter.prevent="submitCandidate"
                />
                <div
                  style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap"
                >
                  <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap">
                    <select v-model="candOwnerId" class="mini-select" aria-label="行动项责任人">
                      <option v-for="person in store.people" :key="person.id" :value="person.id">
                        @{{ person.name }}
                      </option>
                    </select>
                    <select
                      v-model="candTargetItemId"
                      class="mini-select"
                      aria-label="关联已有事项"
                    >
                      <option value="">确认后：新建台账事项</option>
                      <option
                        v-for="item in selectableWorkItems"
                        :key="item.id"
                        :value="item.id"
                      >
                        追加至 {{ item.id }} · {{ item.title.slice(0, 18) }}
                      </option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    class="btn-primary"
                    :disabled="!candText.trim()"
                  >
                    <Plus :size="12" />
                    <span>添加行动项</span>
                  </button>
                </div>
              </form>
            </div>

            <!-- Structured Online Minutes -->
            <div>
              <div class="section-block-title">
                <span>📝 结构化会议纪要（双向链接至事项台账）</span>
              </div>
              <div style="display: flex; flex-direction: column; gap: 7px">
                <div
                  v-for="(line, idx) in currentMeeting.notesHtml"
                  :key="idx"
                  class="source-row"
                  style="padding: 9px 11px; align-items: flex-start"
                >
                  <div style="flex: 1">
                    <div
                      style="display: flex; align-items: center; gap: 6px; margin-bottom: 4px"
                    >
                      <span class="pill slate pill-square">纪要 #{{ idx + 1 }}</span>
                      <span class="mono" style="font-size: 11px; color: var(--text-muted)">
                        {{ currentMeeting.id }}
                      </span>
                    </div>
                    <div style="font-size: 12.5px; line-height: 1.55">{{ line }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
