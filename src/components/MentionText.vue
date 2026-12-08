<script setup lang="ts">
import { computed } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { splitMentionText } from '@/utils/mentions';

const props = defineProps<{ text: string }>();
const store = usePmBookStore();
const segments = computed(() => splitMentionText(props.text || '', store.people));
</script>

<template><span><span v-for="(part, index) in segments" :key="index" :class="{ 'mention-highlight': part.mentioned }" :title="part.display ? part.text : undefined">{{ part.display || part.text }}</span></span></template>

<style scoped>
.mention-highlight { color: var(--accent); font-weight: 650; }
</style>
