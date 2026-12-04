<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import {
  Connection,
  DataLine,
  Filter,
  Grid,
  Moon,
  Odometer,
  Setting,
  Sunny,
  User,
} from '@element-plus/icons-vue';
import { locale, setLocale, t, type Locale } from '../i18n';
import { useAuthStore } from '../stores/auth';
import { useThemeStore } from '../stores/theme';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const theme = useThemeStore();

interface NavItem {
  path: string;
  key: string;
  icon: unknown;
}

const navItems: NavItem[] = [
  { path: '/', key: 'nav.overview', icon: Odometer },
  { path: '/traffic', key: 'nav.traffic', icon: DataLine },
  { path: '/rules', key: 'nav.rules', icon: Filter },
  { path: '/gateway', key: 'nav.gateway', icon: Connection },
  { path: '/sessions', key: 'nav.sessions', icon: User },
  { path: '/plugins', key: 'nav.plugins', icon: Grid },
  { path: '/settings', key: 'nav.settings', icon: Setting },
];

const locales: Locale[] = ['zh', 'en'];

function isActive(path: string): boolean {
  return path === '/' ? route.path === '/' : route.path.startsWith(path);
}

async function onLogout(): Promise<void> {
  await auth.logout();
  await router.push('/login');
}

const year = computed(() => new Date().getFullYear());
const dark = computed(() => theme.mode === 'dark');

/* ---------------- 底栏收起：滚动方向 + 手动 ---------------- */
const scrolled = ref(false);
let lastY = 0;

function onScroll(): void {
  const y = window.scrollY;
  const delta = y - lastY;
  if (theme.tabbar === 'auto' && Math.abs(delta) > 6) {
    if (delta > 0 && y > 80) theme.tabbarHidden = true;
    else if (delta < 0) theme.tabbarHidden = false;
  }
  scrolled.value = y > 8;
  lastY = y;
}

watch(
  () => route.path,
  () => {
    theme.tabbarHidden = false;
  },
);

onMounted(() => {
  lastY = window.scrollY;
  window.addEventListener('scroll', onScroll, { passive: true });
});
onUnmounted(() => window.removeEventListener('scroll', onScroll));

const dockHidden = computed(() => theme.tabbar === 'hidden' || theme.tabbarHidden);

/* 弹窗打开时收起底栏：否则它会浮在遮罩上方，看起来像两个层级 */
const modalOpen = ref(false);
let observer: MutationObserver | null = null;
function syncModal(): void {
  modalOpen.value = Boolean(document.querySelector('.el-overlay-dialog, .el-overlay-message-box, .el-drawer'));
}
onMounted(() => {
  syncModal();
  observer = new MutationObserver(syncModal);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
});
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <div class="shell">
    <div class="blobs" aria-hidden="true">
      <div class="blob blob--blue"></div>
      <div class="blob blob--green"></div>
    </div>

    <!-- 桌面侧栏 -->
    <aside class="sidebar">
      <div class="brand">
        <div class="logo">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5v-9Z" stroke="currentColor" stroke-width="1.7" />
            <path d="M8 10.2h8M8 13.8h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
          </svg>
        </div>
        <div class="brand-text">
          <div class="brand-name">{{ t('app.name') }}</div>
          <div class="brand-ver mono">{{ t('app.version') }}</div>
        </div>
      </div>

      <nav class="nav">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="nav-item"
          :class="{ active: isActive(item.path) }"
        >
          <el-icon :size="16"><component :is="item.icon" /></el-icon>
          <span>{{ t(item.key) }}</span>
        </RouterLink>
      </nav>

      <div class="sidebar-foot">
        <button class="theme-toggle" type="button" @click="theme.toggle()">
          <el-icon :size="15"><component :is="dark ? Sunny : Moon" /></el-icon>
          <span>{{ dark ? t('theme.light') : t('theme.dark') }}</span>
        </button>
        <div class="seg seg--full">
          <button v-for="l in locales" :key="l" :class="{ on: locale === l }" @click="setLocale(l)">
            {{ l === 'zh' ? '中文' : 'EN' }}
          </button>
        </div>
        <button class="logout" @click="onLogout">{{ t('nav.logout') }}</button>
        <div class="copy mono">© {{ year }} cloudctl</div>
      </div>
    </aside>

    <!-- 内容区 -->
    <div class="main">
      <div class="content">
        <RouterView />
      </div>
    </div>

    <!-- 移动端浮动底栏 -->
    <div class="dock-wrap" :class="{ 'is-hidden': dockHidden || modalOpen }">
      <nav class="dock" :class="{ 'is-scrolled': scrolled }" aria-label="primary">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="dock-item"
          :class="{ active: isActive(item.path) }"
        >
          <span class="dock-pill" aria-hidden="true"></span>
          <el-icon :size="19"><component :is="item.icon" /></el-icon>
          <span class="dock-label">{{ t(item.key) }}</span>
        </RouterLink>

        <span class="dock-sep" aria-hidden="true"></span>

        <button class="dock-item dock-item--theme" type="button" :title="t('theme.toggle')" @click="theme.toggle()">
          <el-icon :size="19"><component :is="dark ? Sunny : Moon" /></el-icon>
          <span class="dock-label">{{ dark ? t('theme.light') : t('theme.dark') }}</span>
        </button>
      </nav>
    </div>

    <!-- 完全收起时的唤出把手 -->
    <button
      v-if="theme.tabbar === 'hidden'"
      class="dock-handle"
      type="button"
      :aria-expanded="!dockHidden"
      @click="theme.tabbarHidden = !theme.tabbarHidden"
    >
      <span></span>
    </button>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  z-index: 1;
  min-height: 100vh;
}

/* ---------- 侧栏 ---------- */
.sidebar {
  position: fixed;
  top: 0;
  left: 0;
  bottom: 0;
  width: 232px;
  display: flex;
  flex-direction: column;
  padding: 18px 14px 16px;
  background: var(--surface);
  border-right: 1px solid var(--line);
  z-index: 20;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 6px 18px;
}
.logo {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 10px;
  display: grid;
  place-items: center;
  color: #fff;
  background: linear-gradient(180deg, #1b2537, #0f172a);
  box-shadow: 0 6px 14px -8px rgba(15, 23, 42, 0.85);
}
.brand-name {
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.01em;
  white-space: nowrap;
}
.brand-ver {
  font-size: 10.5px;
  color: var(--muted);
  margin-top: 2px;
}
.nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 12px;
  border-radius: 11px;
  color: var(--ink-2);
  font-size: 13.5px;
  font-weight: 500;
  transition: background 0.15s ease, color 0.15s ease;
}
.nav-item:hover {
  background: var(--field);
}
.nav-item.active {
  background: var(--accent-8, #eef2ff);
  color: var(--accent);
  font-weight: 600;
}
.sidebar-foot {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 4px 0;
  border-top: 1px solid var(--line-soft);
}
.theme-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--ink-2);
  border-radius: 10px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.theme-toggle:hover {
  background: var(--field);
  color: var(--accent);
}
.seg--full {
  display: flex;
  width: 100%;
}
.seg--full > button {
  flex: 1;
}
.logout {
  appearance: none;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink-2);
  height: 34px;
  border-radius: 10px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.logout:hover {
  background: #fdf3f2;
  border-color: #f0d5d2;
  color: var(--bad);
}
.copy {
  font-size: 10.5px;
  color: #b3bbc8;
  text-align: center;
}

/* ---------- 主区域 ---------- */
.main {
  margin-left: 232px;
  min-height: 100vh;
}
.content {
  max-width: 1180px;
  margin: 0 auto;
  padding: 28px;
}

/* ---------- 移动端浮动底栏 ---------- */
.dock-wrap {
  display: none;
  position: fixed;
  left: 0;
  right: 0;
  bottom: calc(10px + env(safe-area-inset-bottom));
  z-index: 30;
  padding: 0 10px;
  transition: transform 0.32s cubic-bezier(0.22, 0.61, 0.36, 1), opacity 0.24s ease;
  pointer-events: none;
}
.dock-wrap.is-hidden {
  transform: translateY(calc(100% + 26px));
  opacity: 0;
}
.dock {
  pointer-events: auto;
  margin: 0 auto;
  width: 100%;
  max-width: 560px;
  display: flex;
  align-items: stretch;
  gap: 1px;
  padding: 6px 8px;
  border-radius: 20px;
  border: 1px solid var(--line);
  background: var(--dock-bg, rgba(255, 255, 255, 0.9));
  backdrop-filter: blur(18px) saturate(1.4);
  -webkit-backdrop-filter: blur(18px) saturate(1.4);
  box-shadow:
    0 1px 1px rgba(16, 24, 40, 0.04),
    0 10px 26px -10px rgba(16, 24, 40, 0.28),
    0 26px 60px -30px rgba(16, 24, 40, 0.4);
  transition: box-shadow 0.25s ease, transform 0.25s ease;
}
.dock.is-scrolled {
  box-shadow:
    0 1px 1px rgba(16, 24, 40, 0.05),
    0 14px 34px -12px rgba(16, 24, 40, 0.34),
    0 30px 70px -34px rgba(16, 24, 40, 0.5);
}
.dock-item {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
  width: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 44px;
  border-radius: 14px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  text-decoration: none;
  cursor: pointer;
  transition: color 0.18s ease, background 0.18s ease, transform 0.18s ease;
  -webkit-tap-highlight-color: transparent;
}
.dock-label {
  line-height: 1;
  white-space: nowrap;
  transform: scale(0.94);
}
.dock-item:active {
  transform: scale(0.94);
}
.dock-item:hover {
  color: var(--ink-2);
}
.dock-item.active {
  color: var(--accent);
  background: var(--accent-8, rgba(47, 92, 246, 0.08));
}
.dock-pill {
  position: absolute;
  top: 3px;
  width: 14px;
  height: 3px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0;
  transform: scaleX(0.4);
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.dock-item.active .dock-pill {
  opacity: 1;
  transform: scaleX(1);
}
.dock-sep {
  flex: 0 0 1px;
  align-self: center;
  height: 22px;
  margin: 0 4px;
  background: var(--line);
}
.dock-item--theme {
  color: var(--ink-2);
}

/* 收起状态下的唤出把手 */
.dock-handle {
  display: none;
  position: fixed;
  left: 50%;
  bottom: calc(6px + env(safe-area-inset-bottom));
  transform: translateX(-50%);
  width: 54px;
  height: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  z-index: 31;
  cursor: pointer;
}
.dock-handle > span {
  display: block;
  width: 36px;
  height: 4px;
  margin: 7px auto 0;
  border-radius: 999px;
  background: var(--line);
  opacity: 0.9;
}

@media (max-width: 899px) {
  .sidebar {
    display: none;
  }
  .main {
    margin-left: 0;
  }
  .content {
    padding: 18px 14px calc(96px + env(safe-area-inset-bottom));
  }
  .dock-wrap {
    display: block;
  }
  .dock-handle {
    display: block;
  }
}

/* 极窄屏：压缩条目宽度，避免出现横向滚动条 */
@media (max-width: 380px) {
  .dock {
    padding: 5px 4px;
  }
  .dock-item {
    min-width: 0;
  }
  .dock-label {
    font-size: 9px;
  }
}
</style>
