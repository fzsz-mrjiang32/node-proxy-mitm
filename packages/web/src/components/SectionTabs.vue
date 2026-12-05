<script setup lang="ts">
import { RouterLink, useRoute } from 'vue-router';
import { t } from '../i18n';

/**
 * 业务域内的子页切换（网关 / 用户 / 设置）。
 * 用真实路由而不是组件内 tab：刷新、分享链接、浏览器前进后退都能保持位置。
 */
defineProps<{
  items: Array<{ to: string; key: string }>;
}>();

const route = useRoute();
</script>

<template>
  <nav class="subnav" aria-label="section">
    <RouterLink
      v-for="item in items"
      :key="item.to"
      :to="item.to"
      class="subnav-item"
      :class="{ on: route.path === item.to }"
    >
      {{ t(item.key) }}
    </RouterLink>
  </nav>
</template>

<style scoped>
.subnav {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  margin-bottom: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  overflow-x: auto;
  scrollbar-width: none;
}
.subnav::-webkit-scrollbar {
  display: none;
}
.subnav-item {
  flex: none;
  padding: 7px 14px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-2);
  white-space: nowrap;
}
.subnav-item:hover {
  background: var(--field);
}
.subnav-item.on {
  background: var(--accent-8);
  color: var(--accent);
}
</style>
