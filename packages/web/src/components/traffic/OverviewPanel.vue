<script setup lang="ts">
import { computed } from 'vue';
import { ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus';
import { MoreFilled } from '@element-plus/icons-vue';
import LucideIcon from '../LucideIcon.vue';
import CopyMenu from './CopyMenu.vue';
import RuleTrace from '../RuleTrace.vue';
import { t } from '../../i18n';
import { formatMs } from '../../utils/time';
import { geoText, sizeText, statusText } from '../../utils/traffic-display';
import type { HeaderPair, TrafficRow } from '../../types';

/** 总览：三台（无源站两台）主机节点 + 常用操作入口。 */
const props = defineProps<{
  row: TrafficRow;
  hasUpstream: boolean;
  headers?: HeaderPair[];
  unlockedKeys?: string[];
  bodyOverride?: string | null;
}>();

const emit = defineEmits<{
  replay: [];
  replayDraft: [];
  generate: [];
  block: [];
  compare: [];
  hostHtml: [];
  jump: ['client' | 'origin'];
}>();

interface NodeView {
  key: 'client' | 'proxy' | 'origin';
  icon: string;
  titleKey: string;
  ip: string;
  geo: string;
  latency: string;
  status: string;
  user: string;
}

const upstreamHost = computed(() => {
  const url = props.row.upstreamUrl;
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
});

const nodes = computed<NodeView[]>(() => {
  const row = props.row;
  const user = row.userName || row.deviceKey || t('common.none');
  const list: NodeView[] = [
    {
      key: 'client',
      icon: 'globe',
      titleKey: 'overview.client',
      ip: row.clientIp || t('common.none'),
      geo: geoText(row.clientIpGeo) || t('common.none'),
      latency: t('common.none'),
      status: t('common.none'),
      user,
    },
    {
      key: 'proxy',
      icon: 'network',
      titleKey: 'overview.proxy',
      ip: row.siteName || t('common.none'),
      geo: t('common.none'),
      latency: formatMs(row.timingRuleMs),
      status: statusText(row.status),
      user,
    },
  ];
  if (props.hasUpstream) {
    list.push({
      key: 'origin',
      icon: 'cloud',
      titleKey: 'overview.origin',
      ip: row.upstreamIp || upstreamHost.value || t('common.none'),
      geo: upstreamHost.value || t('common.none'),
      latency: formatMs(row.timingUpstreamMs),
      status: statusText(row.status),
      user: t('common.none'),
    });
  }
  return list;
});

function jump(key: 'client' | 'origin'): void {
  emit('jump', key);
}

function onMoreCommand(command: string): void {
  if (command === 'replayDraft') emit('replayDraft');
  else if (command === 'block') emit('block');
  else if (command === 'compare') emit('compare');
  else if (command === 'hostHtml') emit('hostHtml');
}
</script>

<template>
  <section class="overview">
    <div v-if="!hasUpstream" class="no-upstream">{{ t('overview.noUpstream') }}</div>
    <div class="node-grid">
      <button
        v-for="node in nodes"
        :key="node.key"
        class="node-card"
        type="button"
        :title="t('overview.jump')"
        @click="jump(node.key === 'origin' ? 'origin' : 'client')"
      >
        <div class="node-title">
          <LucideIcon :name="node.icon" :size="15" />
          <span>{{ t(node.titleKey) }}</span>
        </div>
        <div class="node-line">
          <span class="node-key">{{ t('overview.ip') }}</span>
          <span class="mono node-val">{{ node.ip }}</span>
        </div>
        <div class="node-line">
          <span class="node-key">{{ t('overview.geo') }}</span>
          <span class="mono node-val">{{ node.geo }}</span>
        </div>
        <div class="node-line">
          <span class="node-key">{{ t('overview.latency') }}</span>
          <span class="mono node-val">{{ node.latency }}</span>
        </div>
        <div class="node-line">
          <span class="node-key">{{ t('overview.status') }}</span>
          <span class="mono node-val">{{ node.status }}</span>
        </div>
        <div class="node-line">
          <span class="node-key">{{ t('overview.user') }}</span>
          <span class="mono node-val ellipsis">{{ node.user }}</span>
        </div>
      </button>
    </div>

    <!-- F10.24：规则匹配区块移至主机详情卡下方（命中说明/标记路径/跳转规则入口不变） -->
    <div class="ov-rules">
      <span class="ov-rules-label">{{ t('overview.ruleMatch') }}</span>
      <RuleTrace
        :raw="row.matchedRules"
        :fallback-name="row.matchedRuleName"
        :fallback-id="row.matchedRuleId"
      />
    </div>

    <div class="ov-actions">
      <button class="btn btn--sm" type="button" @click="emit('replay')">{{ t('detail.replay') }}</button>
      <button class="btn btn--sm" type="button" @click="emit('generate')">{{ t('detail.generateRule') }}</button>
      <CopyMenu
        :row="row"
        :headers="headers ?? []"
        :unlocked-keys="unlockedKeys ?? []"
        :body-override="bodyOverride ?? null"
      />
      <ElDropdown trigger="click" @command="onMoreCommand">
        <button class="btn btn--sm" type="button">
          <el-icon :size="13"><MoreFilled /></el-icon>
          {{ t('common.more') }}
        </button>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem command="replayDraft">{{ t('detail.useDraftReplay') }}</ElDropdownItem>
            <ElDropdownItem command="compare">{{ t('traffic.compare') }}</ElDropdownItem>
            <ElDropdownItem command="block">{{ t('traffic.blockRoute') }}</ElDropdownItem>
            <ElDropdownItem command="hostHtml">{{ t('hostHtml.title') }}</ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </div>
    <div class="ov-hint mono">{{ t('detail.blockRouteHint') }} · {{ sizeText(row.respSize) }}</div>
  </section>
</template>

<style scoped>
.overview {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.no-upstream {
  font-size: 11px;
  color: var(--muted);
}
.node-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.node-card {
  appearance: none;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  padding: 10px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.node-card:hover {
  border-color: var(--hover-line-strong);
  background: var(--hover-bg);
}
.node-title {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
}
.node-line {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.node-key {
  font-size: 10px;
  color: var(--muted);
}
.node-val {
  font-size: 11px;
  color: var(--ink-2);
  word-break: break-all;
}
.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
/* F10.24：规则匹配区（主机详情卡下方） */
.ov-rules {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  min-width: 0;
}
.ov-rules-label {
  font-size: 10px;
  color: var(--muted);
  font-weight: 700;
  letter-spacing: 0.05em;
}
.ov-hint {
  font-size: 10px;
  color: var(--muted);
}
@media (max-width: 520px) {
  .node-grid {
    grid-template-columns: 1fr;
  }
  .node-card {
    flex-direction: column;
  }
}
</style>
