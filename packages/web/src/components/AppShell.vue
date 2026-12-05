<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import { Moon, MoreFilled, Sunny } from '@element-plus/icons-vue';
import LucideIcon from './LucideIcon.vue';
import { locale, setLocale, t, type Locale } from '../i18n';
import { APP_VERSION } from '../version';
import { useAuthStore } from '../stores/auth';
import { resolveDockHidden, useThemeStore } from '../stores/theme';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const theme = useThemeStore();

interface NavItem {
  path: string;
  key: string;
  /** lucide 图标名（见 LucideIcon.vue 的字典） */
  icon: string;
  /** 精确匹配（子页导航时避免父项一直高亮） */
  exact?: boolean;
}

interface NavGroup {
  key: string;
  items: NavItem[];
}

/**
 * 导航按业务域分组：
 * 网关（站点 / 端口 / DNS）、用户（会话 / IP 身份）、设置（常规 / 插件 / 日志 / 关于）。
 * 桌面侧栏展示分组标题；移动端底栏只留 5 个高频入口，其余进「更多」。
 */
const navGroups: NavGroup[] = [
  {
    key: 'nav.groupCore',
    items: [
      { path: '/', key: 'nav.overview', icon: 'layout-dashboard', exact: true },
      { path: '/traffic', key: 'nav.traffic', icon: 'activity' },
      { path: '/rules', key: 'nav.rules', icon: 'filter' },
    ],
  },
  {
    key: 'nav.groupManage',
    items: [
      { path: '/files', key: 'nav.files', icon: 'file' },
      { path: '/stats', key: 'nav.stats', icon: 'chart' },
      { path: '/rule-groups', key: 'nav.ruleGroups', icon: 'layers' },
    ],
  },
  {
    key: 'nav.groupGateway',
    items: [
      { path: '/gateway', key: 'nav.gatewaySites', icon: 'globe', exact: true },
      { path: '/gateway/ports', key: 'nav.gatewayPorts', icon: 'network' },
      { path: '/gateway/dns', key: 'nav.gatewayDns', icon: 'cloud' },
    ],
  },
  {
    key: 'nav.groupUsers',
    items: [
      { path: '/users/sessions', key: 'nav.usersSessions', icon: 'users' },
      { path: '/users/identities', key: 'nav.usersIdentities', icon: 'map-pin' },
    ],
  },
  {
    key: 'nav.groupSettings',
    items: [
      { path: '/settings', key: 'nav.settings', icon: 'settings', exact: true },
      { path: '/settings/plugins', key: 'nav.plugins', icon: 'puzzle' },
      { path: '/settings/logs', key: 'nav.logs', icon: 'scroll-text' },
      { path: '/settings/about', key: 'nav.about', icon: 'info' },
    ],
  },
];

const navItems = navGroups.flatMap((g) => g.items);

/**
 * 移动端底栏 5 个高频入口 + 更多。
 * 按路径挑选而不是按数组下标：T04 在总览与网关之间插入了「管理」分组，
 * 下标会随插入位移，路径不会（文件/统计/规则组都落在「更多」分组里）。
 */
const DOCK_PRIMARY_PATHS = ['/', '/traffic', '/rules', '/gateway', '/users/sessions'];
const dockPrimary: NavItem[] = DOCK_PRIMARY_PATHS.map(
  (path) => navItems.find((item) => item.path === path),
).filter((item): item is NavItem => Boolean(item));
const dockMore: NavItem[] = navItems.filter((i) => !dockPrimary.includes(i));
const moreOpen = ref(false);

function isMoreActive(): boolean {
  return dockMore.some((item) => isActive(item.path));
}

function goMore(path: string): void {
  moreOpen.value = false;
  void router.push(path);
}

const locales: Locale[] = ['zh', 'en'];

function isActive(path: string): boolean {
  if (path === '/') return route.path === '/';
  const item = navItems.find((i) => i.path === path);
  if (item?.exact) return route.path === path;
  return route.path === path || route.path.startsWith(`${path}/`);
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
    if (delta > 0 && y > 80) {
      // 向下滚：收起底栏，同时撤销「临时唤出」，否则会一直悬在页面上
      theme.tabbarHidden = true;
      theme.tabbarRevealed = false;
    } else if (delta < 0) {
      theme.tabbarHidden = false;
    }
  }
  scrolled.value = y > 8;
  lastY = y;
}

/* 路由切换：底栏回到默认态（不用 route.path，query 变化同样应复位） */
watch(
  () => route.fullPath,
  () => {
    theme.resetDock();
    // 路由切换时浮层必然已关闭，清掉可能残留的滚动锁
    window.setTimeout(() => {
      syncModal();
      if (!modalOpen.value) clearStaleScrollLock();
    }, 0);
  },
);

onMounted(() => {
  lastY = window.scrollY;
  window.addEventListener('scroll', onScroll, { passive: true });
});
onUnmounted(() => window.removeEventListener('scroll', onScroll));

/**
 * 三态状态机：临时唤出 > float 常显 > hidden 常隐 > auto 跟随滚动。
 * 详见 stores/theme.ts 的 resolveDockHidden（同一逻辑，单测覆盖）。
 */
const dockHidden = computed(() => resolveDockHidden(theme.tabbar, theme.tabbarHidden, theme.tabbarRevealed));

/** 把手 / 底部热区点击：临时唤出，不改变持久化的 tabbar 模式 */
function revealDock(): void {
  theme.revealDock();
}

/** 点底栏导航项后立刻撤销「临时唤出」，避免隐藏模式下滑走后残留 */
function onDockNav(): void {
  theme.tabbarRevealed = false;
}

/* 弹窗打开时收起底栏：否则它会浮在遮罩上方，看起来像两个层级 */
const modalOpen = ref(false);
let observer: MutationObserver | null = null;

/**
 * 判断弹窗节点是否「真的在屏幕上」。
 *
 * 历史 bug：只判断节点存在、不看可见性。Element Plus 的 el-drawer / el-dialog
 * 关闭后 DOM 仍留在 body 里（只是 display:none 或被 v-show 隐藏），于是
 * modalOpen 恒为 true，底栏永远带 is-hidden —— 表现为「无论什么模式都唤不出来」。
 * 这里用 getClientRects() 判真实布局占位，并额外检查外层遮罩是否 display:none。
 */
function isModalVisible(node: Element): boolean {
  const el = node as HTMLElement;
  if (el.getClientRects().length === 0) return false;
  const overlay = el.closest('.el-overlay');
  if (overlay && getComputedStyle(overlay).display === 'none') return false;
  const style = getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function syncModal(): void {
  const nodes = document.querySelectorAll('.el-overlay-dialog, .el-overlay-message-box, .el-drawer');
  modalOpen.value = Array.from(nodes).some(isModalVisible);
  if (!modalOpen.value) clearStaleScrollLock();
}

/**
 * 解除「幽灵滚动锁」。
 *
 * Element Plus 在弹窗/抽屉打开时给 body 加 `el-popup-parent--hidden`（overflow:hidden），
 * 多个浮层嵌套或路由跳转时偶尔会漏删，表现为「页面再也拉不下去」。
 * 这里在确认没有任何可见浮层后强制清理；只有浮层真的存在时才保留锁定。
 */
function clearStaleScrollLock(): void {
  const body = document.body;
  if (!body.classList.contains('el-popup-parent--hidden')) {
    if (body.style.overflow === 'hidden') body.style.removeProperty('overflow');
    return;
  }
  body.classList.remove('el-popup-parent--hidden');
  body.style.removeProperty('overflow');
  body.style.removeProperty('padding-right');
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
          <div class="brand-ver mono">{{ APP_VERSION }}</div>
        </div>
      </div>

      <nav class="nav">
        <div v-for="group in navGroups" :key="group.key" class="nav-group">
          <div class="nav-group-label">{{ t(group.key) }}</div>
          <RouterLink
            v-for="item in group.items"
            :key="item.path"
            :to="item.path"
            class="nav-item"
            :class="{ active: isActive(item.path) }"
          >
            <LucideIcon :name="item.icon as string" :size="17" />
            <span>{{ t(item.key) }}</span>
          </RouterLink>
        </div>
      </nav>

      <div class="sidebar-foot">
        <button class="theme-toggle" type="button" @click="theme.toggle()">
          <el-icon :size="15"><component :is="dark ? Sunny : Moon" /></el-icon>
          <span>{{ dark ? t('theme.light') : t('theme.dark') }}</span>
        </button>
        <div class="seg seg--full">
          <button v-for="l in locales" :key="l" :class="{ on: locale === l }" @click="setLocale(l)">
            {{ l === 'zh' ? t('common.langZh') : t('common.langEn') }}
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
          v-for="item in dockPrimary"
          :key="item.path"
          :to="item.path"
          class="dock-item"
          :class="{ active: isActive(item.path) }"
          @click="onDockNav"
        >
          <span class="dock-pill" aria-hidden="true"></span>
          <!-- icon 是 lucide 图标名字符串，必须走 LucideIcon；el-icon 只认组件，
               用 component :is 渲染字符串会静默画不出任何东西（v0.7.0 修复） -->
          <LucideIcon :name="item.icon" :size="19" />
          <span class="dock-label">{{ t(item.key) }}</span>
        </RouterLink>

        <!-- 低频入口收进「更多」，避免 9 项在 390px 宽度下被截断 -->
        <el-popover
          v-model:visible="moreOpen"
          placement="top"
          :width="186"
          trigger="click"
          popper-class="dock-more-pop"
        >
          <template #reference>
            <button
              class="dock-item dock-item--more"
              type="button"
              :class="{ active: isMoreActive() }"
              @click="onDockNav"
            >
              <el-icon :size="19"><MoreFilled /></el-icon>
              <span class="dock-label">{{ t('nav.more') }}</span>
            </button>
          </template>
          <div class="more-list">
            <button
              v-for="item in dockMore"
              :key="item.path"
              type="button"
              class="more-item"
              :class="{ active: isActive(item.path) }"
              @click="goMore(item.path)"
            >
              <LucideIcon :name="item.icon" :size="15" />
              <span>{{ t(item.key) }}</span>
            </button>
          </div>
        </el-popover>

        <span class="dock-sep" aria-hidden="true"></span>

        <button class="dock-item dock-item--theme" type="button" :title="t('theme.toggle')" @click="theme.toggle()">
          <el-icon :size="19"><component :is="dark ? Sunny : Moon" /></el-icon>
          <span class="dock-label">{{ dark ? t('theme.light') : t('theme.dark') }}</span>
        </button>
      </nav>
    </div>

    <!-- 收起状态下的唤出把手（任何模式都可用，不再限定 hidden 模式） -->
    <button
      v-show="dockHidden"
      class="dock-handle"
      type="button"
      :aria-expanded="!dockHidden"
      :aria-label="t('nav.showDock')"
      @click="revealDock"
    >
      <span></span>
    </button>

    <!-- 底部边缘热区兜底：把手被内容 / 弹窗遮挡时，点屏幕最下沿也能唤出 -->
    <div class="dock-hotzone" v-show="dockHidden" aria-hidden="true" @click="revealDock" />
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  z-index: 1;
  min-height: 100vh;
}

/* ---------- 侧栏 ---------- */
.nav-group {
  margin-bottom: 14px;
}
.nav-group-label {
  padding: 0 12px 6px;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.nav-group .nav-item {
  margin-bottom: 2px;
}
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
.dock-item--more {
  color: var(--muted);
  font-family: inherit;
  font-size: 9.5px;
  font-weight: 600;
}

/* 「更多」气泡列表：teleport 到 body，样式必须走 :global */
:global(.dock-more-pop) {
  padding: 6px !important;
  border-radius: 14px !important;
}
:global(.dock-more-pop .more-list) {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
:global(.dock-more-pop .more-item) {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 38px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--ink-2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
:global(.dock-more-pop .more-item:hover) {
  background: var(--field);
}
:global(.dock-more-pop .more-item.active) {
  background: var(--accent-8, rgba(47, 92, 246, 0.08));
  color: var(--accent);
  font-weight: 600;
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

/* 底部边缘热区：透明，只负责接收点击，防止把手被内容 / 弹窗盖住时彻底无法唤出 */
.dock-hotzone {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  height: 18px;
  z-index: 28;
  background: transparent;
}
/* 桌面端没有底栏，热区会白吃底部点击，直接关掉 */
@media (min-width: 900px) {
  .dock-hotzone {
    display: none;
  }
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
