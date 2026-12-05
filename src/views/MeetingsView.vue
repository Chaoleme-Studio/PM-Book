<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { FileAudio, FolderSearch, Plus, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { Meeting, WorkItem } from '@/types/pmbook';

const store = usePmBookStore();

const waveHeights: number[] = [
  6, 12, 9, 17, 14, 7, 19, 15, 11, 18, 20, 12, 8, 16, 13, 19, 10, 14, 17, 9, 12, 16, 11, 8, 15, 18,
  13, 10, 14, 7,
];

const showCreateForm = ref(false);
const newTitle = ref('');
const newProjectId = ref<string>(store.scopedProject?.id ?? store.projects[0]?.id ?? '');
const newLocation = ref('');
const newAudioFile = ref('');
const newNotes = ref('');

const transcriptOpen = ref(false);
const audioPlaying = ref(false);
const audioPos = ref(11);
let audioTimer: ReturnType<typeof setInterval> | null = null;

const candOwnerId = ref<string>(store.people[0]?.id ?? 'U-ME');
const candText = ref('');
const candTargetItemId = ref('');

const scopedMeetings = computed<Meeting[]>(() => {
  const pid = store.activeTab.projectId;
  if (!pid) return store.meetings;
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

const hasRealAudioPath = computed(() => {
  const audio = currentMeeting.value?.audioFile ?? '';
  return Boolean(audio && audio !== '暂未关联本地录音文件');
});

const formattedAudioTime = computed(() => {
  const mins = Math.floor((audioPos.value / waveHeights.length) * 85);
  return `${String(mins).padStart(2, '0')}:00 / 85:00`;
});

watch(
  () => [store.scopedProject?.id, store.projects.length],
  () => {
    if (!newProjectId.value || !store.projects.some((p) => p.id === newProjectId.value)) {
      newProjectId.value = store.scopedProject?.id ?? store.projects[0]?.id ?? '';
    }
  }
);

watch(
  currentMeeting,
  (mtg) => {
    if (mtg && store.selectedMeetingId !== mtg.id) {
      store.selectedMeetingId = mtg.id;
    }
    stopAudioPlayback();
  },
  { immediate: true }
);

onUnmounted(() => {
  stopAudioPlayback();
});

function stopAudioPlayback(): void {
  audioPlaying.value = false;
  if (audioTimer) {
    clearInterval(audioTimer);
    audioTimer = null;
  }
}

function toggleAudioPlayback(): void {
  if (audioPlaying.value) {
    stopAudioPlayback();
    return;
  }
  audioPlaying.value = true;
  audioTimer = setInterval(() => {
    audioPos.value = (audioPos.value + 1) % waveHeights.length;
  }, 650);
}

function seekAudio(idx: number): void {
  audioPos.value = idx;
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
    store.pushToast('本地文件选择器仅在 Electron 桌面端可用，你也可以手动输入文件路径');
    return;
  }
  try {
    const picked = await window.desktop.selectFiles();
    if (picked.length > 0) {
      newAudioFile.value = picked[0].absolutePath || picked[0].name;
    }
  } catch {
    store.pushToast('选取文件失败，请重试');
  }
}

async function revealAudioFile(pathStr: string): Promise<void> {
  if (!pathStr || pathStr === '暂未关联本地录音文件') return;
  if (window.desktop?.revealLocalPath) {
    try {
      await window.desktop.revealLocalPath(pathStr);
    } catch {
      store.pushToast('未能定位该本地路径');
    }
  } else {
    store.pushToast('本地路径定位仅在 Electron 桌面端可用');
  }
}

function submitCreateMeeting(): void {
  const title = newTitle.value.trim();
  if (!title) return;
  store.createMeeting({
    projectId: newProjectId.value,
    title,
    location: newLocation.value,
    audioFile: newAudioFile.value,
    notes: newNotes.value,
  });
  newTitle.value = '';
  newLocation.value = '';
  newAudioFile.value = '';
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
    <!-- View Header (1:1 app.js renderMeetings) -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">会议中心 · 录音、纪要与事项双向打通</h1>
          <span class="pill slate tabular">{{ scopedMeetings.length }} 场会议</span>
        </div>
        <p class="view-subtitle">
          会议中的每句话可直接关联已有事项（自动沉淀进该事项的历史）或转为新事项，@人员仅建立责任关系而不自动骚扰。
        </p>
      </div>
      <div class="view-toolbar">
        <button
          type="button"
          class="btn-primary"
          @click="showCreateForm = !showCreateForm"
        >
          <X v-if="showCreateForm" :size="13" />
          <Plus v-else :size="13" />
          <span>{{ showCreateForm ? '收起表单' : '+ 新建会议' }}</span>
        </button>
      </div>
    </div>

    <!-- Production Inline Create Meeting Form -->
    <form v-if="showCreateForm" class="panel-card" @submit.prevent="submitCreateMeeting">
      <div class="panel-head">
        <span class="panel-title">新建会议纪要与本地录音 / 文档索引</span>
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
            <label class="field-label" for="mtg-loc">会议地点 / 线上频道</label>
            <input
              id="mtg-loc"
              v-model="newLocation"
              type="text"
              class="field-input"
              placeholder="例如：主楼 1102 会议室 / 腾讯会议"
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="mtg-audio">关联本地录音 / 文档路径（可选）</label>
            <div style="display: flex; gap: 6px; align-items: center">
              <input
                id="mtg-audio"
                v-model="newAudioFile"
                type="text"
                class="field-input mono"
                style="flex: 1"
                placeholder="点击右侧按钮选取本地录音或附件..."
              />
              <button type="button" class="btn-secondary" @click="pickAudioOrDocFile">
                <FileAudio :size="13" />
                <span>选取本地文件</span>
              </button>
            </div>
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
        <div style="font-size: 14px; font-weight: 650">尚无会议纪要记录</div>
        <div style="font-size: 12px; color: var(--text-muted); max-width: 460px">
          记录项目周例会、评审会或甲方沟通会，可挂接本地录音/文档，并将待确认行动项一键写入事项台账。
        </div>
        <button type="button" class="btn-primary" @click="showCreateForm = true">
          <Plus :size="13" />
          <span>新建首场会议纪要</span>
        </button>
      </div>
    </div>

    <!-- 1:1 Split Meeting Workspace -->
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
              <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px">
                <span class="tabular">{{ currentMeeting.date }}</span> ·
                {{ currentMeeting.location }} · 主项目：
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
            <div style="display: flex; gap: 6px; flex-shrink: 0">
              <button
                type="button"
                class="btn-secondary"
                @click="transcriptOpen = !transcriptOpen"
              >
                {{ transcriptOpen ? '隐藏过程稿' : '查看录音过程稿' }}
              </button>
              <button
                v-if="hasRealAudioPath"
                type="button"
                class="btn-secondary"
                @click="revealAudioFile(currentMeeting.audioFile)"
              >
                <FolderSearch :size="13" />
                <span>定位文件</span>
              </button>
            </div>
          </div>

          <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 12px">
            <!-- Audio Bar -->
            <div class="audio-bar">
              <button
                type="button"
                class="btn-secondary"
                style="height: 26px"
                @click="toggleAudioPlayback"
              >
                {{ audioPlaying ? '⏸ 暂停' : '▶ 播放录音' }}
              </button>
              <span
                class="mono"
                style="font-size: 11.5px; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                :title="currentMeeting.audioFile"
              >
                {{ currentMeeting.audioFile }}
              </span>
              <div class="waveform-bars">
                <div
                  v-for="(h, idx) in waveHeights"
                  :key="idx"
                  class="wave-bar"
                  :class="{ played: idx <= audioPos }"
                  :style="{ height: `${h}px` }"
                  @click="seekAudio(idx)"
                />
              </div>
              <span class="mono tabular" style="font-size: 11px; color: var(--text-muted)">
                {{ formattedAudioTime }}
              </span>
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

            <!-- Transcript Snippet Block -->
            <div
              v-if="transcriptOpen"
              class="section-block"
              style="background: var(--bg-surface-2)"
            >
              <div class="section-block-title">
                <span>🎙 会议录音原始转录过程稿</span>
                <span style="font-weight: 400; color: var(--text-muted)">
                  本地保留原始音频与逐字稿
                </span>
              </div>
              <pre
                class="mono"
                style="margin: 0; font-size: 12px; line-height: 1.6; white-space: pre-wrap; color: var(--text-secondary)"
              >{{ currentMeeting.transcriptSnippet }}</pre>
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
                        class="pill ok"
                        style="cursor: pointer"
                        @click="cand.targetItemId && store.openInspector('item', cand.targetItemId, 'timeline')"
                      >
                        已确认入账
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

              <!-- Inline + 添加行动项 Bar -->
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
                    + 添加行动项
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
