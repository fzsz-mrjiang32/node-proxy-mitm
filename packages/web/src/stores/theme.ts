import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

export type ThemeMode = 'light' | 'dark';
/** 底栏行为：浮动常显 / 下滑隐藏 / 完全收起（点边缘把手唤出） */
export type TabbarMode = 'float' | 'auto' | 'hidden';

const KEY_MODE = 'cc-theme';
const KEY_UI = 'cc-ui';

/** 预设主题色（第一个是默认蓝） */
export const ACCENTS: Array<{ name: string; light: string; dark: string }> = [
  { name: 'blue', light: '#2f5cf6', dark: '#6f8dff' },
  { name: 'violet', light: '#7c4dff', dark: '#a78bfa' },
  { name: 'teal', light: '#0d9488', dark: '#2dd4bf' },
  { name: 'amber', light: '#b45309', dark: '#fbbf24' },
  { name: 'rose', light: '#e11d48', dark: '#fb7185' },
];

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * 主题：本地优先（刷新不闪），登录后可与服务端 theme 字段双向同步。
 * 生效方式：<html class="dark oled"> + 内联 --accent，Element Plus 暗色变量都挂在 .dark 上。
 */
export const useThemeStore = defineStore('theme', () => {
  const mode = ref<ThemeMode>('light');
  /** 空串 = 跟随模式自动取默认色 */
  const accent = ref('');
  const oled = ref(false);
  const tabbar = ref<TabbarMode>('float');
  /** 底栏是否被滚动或手动收起 */
  const tabbarHidden = ref(false);

  const accentColor = computed(() => {
    if (accent.value) return accent.value;
    const preset = ACCENTS[0];
    return mode.value === 'dark' ? preset.dark : preset.light;
  });

  function apply(): void {
    const el = document.documentElement;
    const dark = mode.value === 'dark';
    el.classList.toggle('dark', dark);
    el.classList.toggle('oled', dark && oled.value);
    el.dataset.tabbar = tabbar.value;
    el.style.colorScheme = dark ? 'dark' : 'light';

    const rgb = hexToRgb(accentColor.value);
    el.style.setProperty('--accent', accentColor.value);
    if (rgb) {
      const [r, g, b] = rgb;
      el.style.setProperty('--accent-8', `rgba(${r}, ${g}, ${b}, 0.08)`);
      el.style.setProperty('--accent-16', `rgba(${r}, ${g}, ${b}, 0.16)`);
      el.style.setProperty('--accent-24', `rgba(${r}, ${g}, ${b}, 0.24)`);
      el.style.setProperty('--accent-40', `rgba(${r}, ${g}, ${b}, 0.4)`);
    }

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? (oled.value ? '#000000' : '#0a0e14') : '#f5f6f9');
  }

  function persist(): void {
    try {
      localStorage.setItem(KEY_MODE, mode.value);
      localStorage.setItem(KEY_UI, JSON.stringify({ accent: accent.value, oled: oled.value, tabbar: tabbar.value }));
    } catch {
      /* 隐私模式忽略 */
    }
  }

  function set(next: ThemeMode): void {
    mode.value = next;
    persist();
    apply();
  }

  function toggle(): void {
    set(mode.value === 'dark' ? 'light' : 'dark');
  }

  function setAccent(hex: string): void {
    accent.value = hex;
    persist();
    apply();
  }

  function setOled(on: boolean): void {
    oled.value = on;
    persist();
    apply();
  }

  function setTabbar(next: TabbarMode): void {
    tabbar.value = next;
    tabbarHidden.value = false;
    persist();
    apply();
  }

  function init(): void {
    let savedMode: string | null = null;
    try {
      savedMode = localStorage.getItem(KEY_MODE);
      const raw = localStorage.getItem(KEY_UI);
      if (raw) {
        const ui = JSON.parse(raw) as { accent?: string; oled?: boolean; tabbar?: TabbarMode };
        if (typeof ui.accent === 'string') accent.value = ui.accent;
        if (typeof ui.oled === 'boolean') oled.value = ui.oled;
        if (ui.tabbar === 'float' || ui.tabbar === 'auto' || ui.tabbar === 'hidden') tabbar.value = ui.tabbar;
      }
    } catch {
      /* 忽略损坏的本地配置 */
    }
    if (savedMode === 'dark' || savedMode === 'light') {
      mode.value = savedMode;
    } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      mode.value = 'dark';
    }
    apply();
  }

  return {
    mode,
    accent,
    oled,
    tabbar,
    tabbarHidden,
    accentColor,
    set,
    toggle,
    setAccent,
    setOled,
    setTabbar,
    init,
  };
});
