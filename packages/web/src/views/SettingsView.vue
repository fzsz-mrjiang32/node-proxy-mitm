<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import PageHeader from '../components/PageHeader.vue';
import SectionTabs from '../components/SectionTabs.vue';
import { authFetch, gql } from '../api';
import { locale, setLocale, t, type Locale } from '../i18n';
import { ACCENTS, useThemeStore } from '../stores/theme';
import { readSilentRefresh, writeSilentRefresh } from '../utils/prefs';
import type { AuditLog, WafPresetInfo } from '../types';
import { formatTime } from '../utils/time';

const theme = useThemeStore();

type Category = 'general' | 'appearance' | 'console' | 'network' | 'security' | 'audit' | 'update' | 'about';
const cat = ref<Category>('general');

/**
 * 概览静默刷新（SSE）开关。
 * 存 localStorage（cc-silent-refresh），DashboardView 挂载时读取；
 * 关闭后概览页退回 30s 轮询，避免弱网环境下的长连接占用。
 */
const silentRefresh = ref<boolean>(readSilentRefresh());

function setSilentRefresh(on: boolean): void {
  silentRefresh.value = on;
  writeSilentRefresh(on);
}

/** 审计日志 */
const auditLogs = ref<AuditLog[]>([]);
const auditTotal = ref(0);
async function loadAudit(): Promise<void> {
  try {
    const data = await gql<{ auditLogs: { items: AuditLog[]; total: number } }>(
      `query Audit($limit: Int) { auditLogs(limit: $limit) { total items { id action target operator sourceIp geo detail createdAt } } }`,
      { limit: 100 },
    );
    auditLogs.value = data.auditLogs.items;
    auditTotal.value = data.auditLogs.total;
  } catch {
    auditLogs.value = [];
  }
}
watch(cat, (next) => {
  if (next === 'audit') void loadAudit();
  if (next === 'security') void loadWaf();
});

/* ---------------------------- WAF 预设组 ---------------------------- */
/**
 * 预设的名称 / 说明以后端为准，但前端有自己的翻译键：
 * 后端文案是中文的，英文界面下用 wafLabel/wafDesc 覆盖，缺键时回退后端文本。
 */
const wafPresets = ref<WafPresetInfo[]>([]);
const wafLoading = ref(false);
const wafBusy = ref('');

const WAF_LABEL: Record<string, string> = {
  sqli: 'waf.sqli',
  xss: 'waf.xss',
  traversal: 'waf.traversal',
  exploit: 'waf.exploit',
};
const WAF_DESC: Record<string, string> = {
  sqli: 'waf.descSqli',
  xss: 'waf.descXss',
  traversal: 'waf.descTraversal',
  exploit: 'waf.descExploit',
};

function wafLabel(key: string, fallback: string): string {
  const dictKey = WAF_LABEL[key];
  return dictKey ? t(dictKey) : fallback;
}

function wafDesc(key: string, fallback: string): string {
  const dictKey = WAF_DESC[key];
  return dictKey ? t(dictKey) : fallback;
}

async function loadWaf(): Promise<void> {
  wafLoading.value = true;
  try {
    const data = await gql<{ wafPresets: WafPresetInfo[] }>(
      `query { wafPresets { key name description enabled ruleCount } }`,
    );
    wafPresets.value = data.wafPresets ?? [];
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('waf.loadFailed'));
  } finally {
    wafLoading.value = false;
  }
}

async function toggleWaf(preset: WafPresetInfo, enabled: boolean): Promise<void> {
  wafBusy.value = preset.key;
  try {
    const mutation = enabled ? 'enableWafPreset' : 'disableWafPreset';
    const data = await gql<{ result: number }>(
      `mutation($key: String!) { result: ${mutation}(key: $key) }`,
      { key: preset.key },
    );
    const count = data.result;
    ElMessage.success(enabled ? t('waf.enabledMsg', { n: count }) : t('waf.disabledMsg', { n: count }));
    await loadWaf();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('waf.toggleFailed'));
    await loadWaf();
  } finally {
    wafBusy.value = '';
  }
}

const categories = computed<Array<{ id: Category; label: string }>>(() => [
  { id: 'general', label: t('settingsExtra.catGeneral') },
  { id: 'appearance', label: t('settingsExtra.catAppearance') },
  { id: 'console', label: t('settingsExtra.catConsole') },
  { id: 'network', label: t('settingsExtra.catNetwork') },
  { id: 'security', label: t('settingsExtra.catSecurity') },
  { id: 'audit', label: t('settingsExtra.catAudit') },
  { id: 'update', label: t('settingsExtra.catUpdate') },
  { id: 'about', label: t('settingsExtra.catAbout') },
]);

const form = reactive({
  // 进程级参数（改完需要重启）
  consolePath: '/_console',
  consolePort: 0,
  consoleEnabled: true,
  // 运行时
  defaultProxy: true,
  /** 错误率可信所需的最小样本数 */
  minErrorSamples: 20,
});

const processSaving = ref(false);
const loading = ref(false);
const otaRunning = ref(false);
const otaStage = ref('');

let healthTimer: number | undefined;

const isHttps = computed(() => location.protocol === 'https:');
const origin = computed(() => location.origin);
const locales: Locale[] = ['zh', 'en'];

/** /health 报告的真实端口状态（该接口豁免 HMAC 签名，可直接 fetch） */
const health = reactive<{ httpsEnabled: boolean; httpsPort: number | null; httpPort: number | null }>({
  httpsEnabled: false,
  httpsPort: null,
  httpPort: null,
});

const httpsEntry = computed(() => {
  const host = location.hostname || 'localhost';
  return health.httpsPort ? `https://${host}${health.httpsPort === 443 ? '' : `:${health.httpsPort}`}` : '';
});

async function loadHealth(): Promise<void> {
  try {
    const res = await fetch('/health', { method: 'GET' });
    if (!res.ok) return;
    const data = (await res.json()) as { httpsEnabled?: boolean; httpsPort?: number | null; httpPort?: number | null };
    health.httpsEnabled = Boolean(data.httpsEnabled);
    health.httpsPort = typeof data.httpsPort === 'number' ? data.httpsPort : null;
    health.httpPort = typeof data.httpPort === 'number' ? data.httpPort : null;
  } catch {
    /* /health 不可用时保留默认值，不影响页面其余部分 */
  }
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const data = await gql<{
      config: {
        consolePath: string;
        consolePort: number;
        consoleEnabled: boolean;
        defaultProxy: boolean;
        minErrorSamples: number;
      };
    }>(`query { config { consolePath consolePort consoleEnabled defaultProxy minErrorSamples } }`);
    form.consolePath = data.config.consolePath;
    form.consolePort = data.config.consolePort;
    form.consoleEnabled = data.config.consoleEnabled;
    form.defaultProxy = data.config.defaultProxy;
    form.minErrorSamples = data.config.minErrorSamples ?? 20;
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    loading.value = false;
  }
}

/** 保存控制台隐身参数：写 .env 后进程退出，由 systemd 拉起 */
async function saveProcess(): Promise<void> {
  processSaving.value = true;
  try {
    const r = await gql<{ saveProcessConfig: string }>(
      `mutation($p: String, $port: Int, $e: Boolean) { saveProcessConfig(consolePath: $p, consolePort: $port, consoleEnabled: $e) }`,
      { p: form.consolePath, port: Number(form.consolePort) || 0, e: form.consoleEnabled },
    );
    if (r.saveProcessConfig === 'restarting') {
      ElMessage.success(t('settingsExtra.restarting'));
      const next = (form.consolePath || '/_console').replace(/\/+$/, '') + '/';
      setTimeout(() => {
        location.href = next;
      }, 8000);
    } else {
      ElMessage.success(t('common.saved'));
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  } finally {
    processSaving.value = false;
  }
}

/** 运行时开关（默认代理），立即生效 */
async function saveRuntime(): Promise<void> {
  try {
    await gql<{ saveRuntimeConfig: string }>(`mutation($d: Boolean) { saveRuntimeConfig(defaultProxy: $d) }`, {
      d: form.defaultProxy,
    });
    ElMessage.success(t('common.saved'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

/** 错误率样本阈值：低于该值时概览显示「样本不足」，不再硬算百分比 */
async function saveSampleThreshold(): Promise<void> {
  const n = Math.round(Number(form.minErrorSamples));
  if (!Number.isFinite(n) || n < 1) {
    ElMessage.warning(t('settingsExtra.sampleInvalid'));
    return;
  }
  try {
    await gql(
      `mutation($input: UpdateConfigInput!) { updateConfig(input: $input) { minErrorSamples } }`,
      { input: { minErrorSamples: n } },
    );
    ElMessage.success(t('common.saved'));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
  }
}

/** OTA：触发后台更新，然后轮询 /health 直到服务恢复 */
async function otaUpdate(): Promise<void> {
  try {
    await ElMessageBox.confirm(t('settings.otaConfirm'), t('settings.ota'), { type: 'warning' });
  } catch {
    return;
  }
  otaRunning.value = true;
  otaStage.value = t('settings.otaRunning');
  try {
    const res = await authFetch('/ota/apply', { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    otaRunning.value = false;
    otaStage.value = '';
    ElMessage.error(e instanceof Error ? e.message : t('common.failed'));
    return;
  }

  let attempts = 0;
  window.clearInterval(healthTimer);
  healthTimer = window.setInterval(async () => {
    attempts += 1;
    try {
      const res = await fetch('/health', { method: 'GET' });
      if (res.ok && attempts > 1) {
        window.clearInterval(healthTimer);
        otaStage.value = t('settings.otaDone');
        window.setTimeout(() => location.reload(), 1200);
      }
    } catch {
      /* 仍在重启中 */
    }
    if (attempts > 80) {
      window.clearInterval(healthTimer);
      otaRunning.value = false;
      otaStage.value = '';
      ElMessage.warning(t('settings.otaTimeout'));
    }
  }, 3000);
}

const activeAccent = computed(() => theme.accentColor);

const SETTINGS_TABS = [
  { to: '/settings', key: 'nav.settings' },
  { to: '/settings/plugins', key: 'nav.plugins' },
  { to: '/settings/logs', key: 'nav.logs' },
  { to: '/settings/about', key: 'nav.about' },
];

onMounted(() => {
  void load();
  void loadHealth();
});
onUnmounted(() => window.clearInterval(healthTimer));
</script>

<template>
  <div>
    <PageHeader :title="t('settings.title')">
      <template #actions>
        <span v-if="loading" class="mono muted">{{ t('common.loading') }}</span>
      </template>
    </PageHeader>

    <SectionTabs :items="SETTINGS_TABS" />

    <div class="layout">
      <!-- 分类：桌面左侧固定，移动端横向 chip -->
      <aside class="cats">
        <button
          v-for="c in categories"
          :key="c.id"
          class="cat"
          :class="{ on: cat === c.id }"
          type="button"
          @click="cat = c.id"
        >
          {{ c.label }}
        </button>
      </aside>

      <div class="panes">
        <!-- ============ 常规 ============ -->
        <section v-show="cat === 'general'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catGeneral') }}</h2>
          <div class="group">
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settings.language') }}</div>
              </div>
              <div class="seg">
                <button v-for="l in locales" :key="l" :class="{ on: locale === l }" @click="setLocale(l)">
                  {{ l === 'zh' ? '中文' : 'English' }}
                </button>
              </div>
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.theme') }}</div>
                <div class="row-hint">{{ t('settingsExtra.modeHint') }}</div>
              </div>
              <div class="seg">
                <button :class="{ on: theme.mode === 'light' }" @click="theme.set('light')">{{ t('theme.light') }}</button>
                <button :class="{ on: theme.mode === 'dark' }" @click="theme.set('dark')">{{ t('theme.dark') }}</button>
              </div>
            </div>
          </div>
        </section>

        <!-- ============ 外观 ============ -->
        <section v-show="cat === 'appearance'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catAppearance') }}</h2>

          <div class="group">
            <div class="row-item row-item--stack">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.accent') }}</div>
                <div class="row-hint">{{ t('settingsExtra.accentHint') }}</div>
              </div>
              <div class="swatches">
                <button
                  v-for="a in ACCENTS"
                  :key="a.name"
                  class="swatch"
                  :class="{ on: activeAccent.toLowerCase() === (theme.mode === 'dark' ? a.dark : a.light).toLowerCase() }"
                  :style="{ background: theme.mode === 'dark' ? a.dark : a.light }"
                  :title="a.name"
                  type="button"
                  @click="theme.setAccent(theme.mode === 'dark' ? a.dark : a.light)"
                ></button>
                <label class="swatch swatch--custom" :title="t('settingsExtra.accentCustom')">
                  <input type="color" :value="activeAccent" @input="theme.setAccent(($event.target as HTMLInputElement).value)" />
                  <span>+</span>
                </label>
                <button class="swatch swatch--reset" type="button" @click="theme.setAccent('')">
                  {{ t('settingsExtra.accentAuto') }}
                </button>
              </div>
            </div>

            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.oled') }}</div>
                <div class="row-hint">{{ t('settingsExtra.oledHint') }}</div>
              </div>
              <el-switch :model-value="theme.oled" @change="theme.setOled(Boolean($event))" />
            </div>

            <div class="row-item row-item--stack">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.tabbar') }}</div>
                <div class="row-hint">{{ t('settingsExtra.tabbarHint') }}</div>
              </div>
              <div class="seg">
                <button :class="{ on: theme.tabbar === 'float' }" @click="theme.setTabbar('float')">
                  {{ t('settingsExtra.tabbarFloat') }}
                </button>
                <button :class="{ on: theme.tabbar === 'auto' }" @click="theme.setTabbar('auto')">
                  {{ t('settingsExtra.tabbarAuto') }}
                </button>
                <button :class="{ on: theme.tabbar === 'hidden' }" @click="theme.setTabbar('hidden')">
                  {{ t('settingsExtra.tabbarHidden') }}
                </button>
              </div>
            </div>

            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.silentRefresh') }}</div>
                <div class="row-hint">{{ t('settingsExtra.silentRefreshHint') }}</div>
              </div>
              <el-switch :model-value="silentRefresh" @change="setSilentRefresh(Boolean($event))" />
            </div>
          </div>
        </section>

        <!-- ============ 控制台 ============ -->
        <section v-show="cat === 'console'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catConsole') }}</h2>
          <div class="group">
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.consolePath') }}</div>
                <div class="row-hint">{{ t('settingsExtra.consolePathHint') }}</div>
              </div>
              <el-input v-model="form.consolePath" class="mono ctl ctl--md" placeholder="/_console" />
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.consolePort') }}</div>
                <div class="row-hint">{{ t('settingsExtra.consolePortHint') }}</div>
              </div>
              <el-input v-model.number="form.consolePort" type="number" class="ctl ctl--sm" />
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.consoleEnabled') }}</div>
                <div class="row-hint">{{ t('settingsExtra.consoleEnabledHint') }}</div>
              </div>
              <el-switch v-model="form.consoleEnabled" />
            </div>
          </div>
          <p class="foot-hint">{{ t('settingsExtra.restartHint') }}</p>
          <div class="pane-actions">
            <button class="btn btn--primary" :disabled="processSaving" @click="saveProcess">
              {{ processSaving ? t('common.loading') : t('common.save') }}
            </button>
          </div>
        </section>

        <!-- ============ 网络与 HTTPS ============ -->
        <section v-show="cat === 'network'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catNetwork') }}</h2>
          <div class="group">
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.defaultProxy') }}</div>
                <div class="row-hint">{{ t('settingsExtra.defaultProxyHint') }}</div>
              </div>
              <el-switch v-model="form.defaultProxy" @change="saveRuntime" />
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.minErrorSamples') }}</div>
                <div class="row-hint">{{ t('settingsExtra.minErrorSamplesHint') }}</div>
              </div>
              <div class="ctl ctl--sm">
                <el-input-number
                  v-model="form.minErrorSamples"
                  :min="1"
                  :max="100000"
                  controls-position="right"
                  @change="saveSampleThreshold"
                />
              </div>
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settings.currentOrigin') }}</div>
                <div class="row-hint">{{ isHttps ? t('settings.tlsOn') : t('settings.tlsOff') }}</div>
              </div>
              <span class="mono val">{{ origin }}</span>
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settingsExtra.httpPort') }}</div>
              </div>
              <span class="mono val">{{ health.httpPort ?? '—' }}</span>
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settings.httpsPort') }}</div>
                <div class="row-hint">{{ health.httpsEnabled ? t('settingsExtra.autoCertHint') : t('settings.tlsHintOff') }}</div>
              </div>
              <span class="mono val" :class="{ muted: !health.httpsPort }">{{ health.httpsPort ?? t('settings.disabled') }}</span>
            </div>
          </div>
          <p v-if="!isHttps && health.httpsEnabled" class="foot-hint warn">
            {{ t('settings.tlsWarn', { port: health.httpsPort ?? '' }) }}
            <span class="mono">{{ httpsEntry }}</span>
          </p>
        </section>

        <!-- ============ 安全 ============ -->
        <section v-show="cat === 'security'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catSecurity') }}</h2>
          <div class="group">
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">HMAC-SHA256</div>
                <div class="row-hint">x-timestamp · x-nonce · x-signature</div>
              </div>
              <span class="pill pill--ok">{{ t('settings.enabled') }}</span>
            </div>
            <div class="row-item">
              <div class="row-main">
                <div class="row-label">{{ t('settings.signKeyStorage') }}</div>
              </div>
            </div>
          </div>
          <p class="foot-hint">{{ t('settings.hmacHint') }}</p>

          <!-- WAF 预设：一键把常见攻击特征落成 block 规则 -->
          <div class="group waf-group">
            <div class="waf-head">
              <div class="row-label">{{ t('waf.title') }}</div>
              <div class="row-hint">{{ t('waf.hint') }}</div>
            </div>
            <div v-for="preset in wafPresets" :key="preset.key" class="row-item">
              <div class="row-main">
                <div class="row-label">{{ wafLabel(preset.key, preset.name) }}</div>
                <div class="row-hint">{{ wafDesc(preset.key, preset.description) }}</div>
              </div>
              <div class="waf-side">
                <span class="mono muted">{{ t('waf.rules', { n: preset.ruleCount }) }}</span>
                <el-switch
                  :model-value="preset.enabled"
                  :loading="wafBusy === preset.key"
                  @change="toggleWaf(preset, Boolean($event))"
                />
              </div>
            </div>
            <p v-if="wafLoading && wafPresets.length === 0" class="foot-hint">{{ t('common.loading') }}</p>
            <p v-else-if="!wafLoading && wafPresets.length === 0" class="foot-hint">{{ t('waf.loadFailed') }}</p>
          </div>
        </section>

        <!-- ============ 更新 ============ -->
        <section v-show="cat === 'update'" class="pane">
          <h2 class="pane-title">{{ t('settings.ota') }}</h2>
          <p class="foot-hint mt0">{{ t('settings.updateHint') }}</p>
          <div class="row">
            <button class="btn btn--primary" :disabled="otaRunning" @click="otaUpdate">
              {{ otaRunning ? t('common.loading') : t('settings.applyUpdate') }}
            </button>
            <span v-if="otaStage" class="mono muted">{{ otaStage }}</span>
          </div>
        </section>

        <!-- ============ 审计日志 ============ -->
        <section v-show="cat === 'audit'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catAudit') }}</h2>
          <div class="card table-card">
            <el-table :data="auditLogs" size="small">
              <el-table-column :label="t('audit.time')" min-width="150">
                <template #default="{ row }"><span class="mono small">{{ formatTime(row.createdAt) }}</span></template>
              </el-table-column>
              <el-table-column :label="t('audit.action')" min-width="150" prop="action" />
              <el-table-column :label="t('audit.target')" min-width="140" prop="target" />
              <el-table-column :label="t('audit.operator')" min-width="110" prop="operator" />
              <el-table-column :label="t('audit.ip')" min-width="130">
                <template #default="{ row }"><span class="mono small">{{ row.sourceIp || '—' }}</span></template>
              </el-table-column>
              <el-table-column :label="t('audit.geo')" min-width="130">
                <template #default="{ row }"><span class="small muted">{{ row.geo || '—' }}</span></template>
              </el-table-column>
              <el-table-column :label="t('audit.detail')" min-width="200">
                <template #default="{ row }"><span class="mono small ellipsis" :title="row.detail">{{ row.detail }}</span></template>
              </el-table-column>
            </el-table>
            <div class="hint">{{ t('audit.total', { n: auditTotal }) }}</div>
          </div>
        </section>

        <!-- ============ 关于 ============ -->
        <section v-show="cat === 'about'" class="pane">
          <h2 class="pane-title">{{ t('settingsExtra.catAbout') }}</h2>
          <div class="about-link">
            <router-link class="btn btn--primary" :to="{ name: 'settings-about' }">{{ t('settingsExtra.openAbout') }}</router-link>
          </div>
          <div class="group">
            <div class="row-item">
              <div class="row-main"><div class="row-label">{{ t('settingsExtra.aboutVersion') }}</div></div>
              <span class="mono val">{{ t('app.version') }}</span>
            </div>
            <div class="row-item">
              <div class="row-main"><div class="row-label">{{ t('settingsExtra.aboutConsole') }}</div></div>
              <span class="mono val">{{ origin }}{{ form.consolePath }}/</span>
            </div>
            <div class="row-item">
              <div class="row-main"><div class="row-label">{{ t('settingsExtra.aboutBackend') }}</div></div>
              <span class="mono val">NestJS · Prisma · SQLite</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.about-link {
  margin-bottom: 12px;
}
.layout {
  display: grid;
  grid-template-columns: 190px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}
.cats {
  display: flex;
  flex-direction: column;
  gap: 2px;
  position: sticky;
  top: 20px;
  /* 吸顶分类导航必须是实心底色：否则滚动时右侧面板文字会从导航缝隙里透出来，糊在一起 */
  background: var(--bg);
  border-radius: 14px;
  padding: 8px;
}
.cat {
  appearance: none;
  border: 0;
  background: transparent;
  text-align: left;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink-2);
  padding: 9px 12px;
  border-radius: 9px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.cat:hover {
  background: var(--field);
}
.cat.on {
  background: var(--accent-8);
  color: var(--accent);
  font-weight: 650;
}
.panes {
  min-width: 0;
}
.pane {
  animation: fade 0.18s ease;
}
@keyframes fade {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.pane-title {
  margin: 0 0 14px;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.group {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 0 16px;
  box-shadow: var(--shadow-soft);
}
.row-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 13px 0;
  border-bottom: 1px solid var(--line-soft);
  min-height: 44px;
}
.row-item:last-child {
  border-bottom: 0;
}
.row-item--stack {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}
.row-main {
  min-width: 0;
}
.row-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1.4;
}
.row-hint {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--muted);
}
.val {
  font-size: 12px;
  color: var(--ink-2);
  word-break: break-all;
  text-align: right;
}
.ctl {
  flex: none;
}
.ctl--md {
  width: 210px;
}
.ctl--sm {
  width: 110px;
}
.foot-hint {
  margin: 10px 2px 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--muted);
}
.foot-hint.mt0 {
  margin-top: 0;
}
.foot-hint.warn {
  color: var(--warn);
}
.waf-group {
  margin-top: 16px;
  padding-top: 4px;
}
.waf-head {
  padding: 12px 0 6px;
  border-bottom: 1px solid var(--line-soft);
}
.waf-head .row-hint {
  margin-top: 4px;
}
.waf-side {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.pane-actions {
  margin-top: 14px;
}
.swatches {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.swatch {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 2px solid transparent;
  box-shadow: 0 0 0 1px var(--line) inset;
  cursor: pointer;
  padding: 0;
  position: relative;
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.swatch:hover {
  transform: scale(1.06);
}
.swatch.on {
  border-color: var(--surface);
  box-shadow: 0 0 0 2px var(--ink);
}
.swatch--custom {
  display: grid;
  place-items: center;
  background: var(--field);
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
}
.swatch--custom input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.swatch--reset {
  width: auto;
  height: 28px;
  border-radius: 999px;
  padding: 0 10px;
  background: transparent;
  border: 1px solid var(--line);
  color: var(--muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  box-shadow: none;
}
.swatch--reset:hover {
  color: var(--ink);
  border-color: var(--muted);
}

@media (max-width: 899px) {
  .layout {
    grid-template-columns: 1fr;
    gap: 14px;
  }
  .cats {
    position: static;
    flex-direction: row;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 2px;
    scrollbar-width: none;
  }
  .cats::-webkit-scrollbar {
    display: none;
  }
  .cat {
    flex: 0 0 auto;
    padding: 7px 13px;
    border-radius: 999px;
    border: 1px solid var(--line);
    font-size: 12.5px;
  }
  .cat.on {
    border-color: transparent;
  }
  .group {
    padding: 0 14px;
  }
  .row-item {
    flex-wrap: wrap;
    gap: 10px;
  }
  .ctl--md,
  .ctl--sm {
    width: 100%;
  }
  .val {
    text-align: left;
  }
}
</style>
