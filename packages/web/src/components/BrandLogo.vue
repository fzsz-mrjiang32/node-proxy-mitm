<script setup lang="ts">
/**
 * 品牌标识：纯内联 SVG（无外链、无 emoji、无字体依赖）。
 *
 * 造型：圆角盾牌 + `</>`，盾牌描边与斜杠用 var(--accent)，
 * 其余线条用 currentColor，因此浅色 / 深色 / OLED 主题下都能跟随令牌自动适配。
 */
withDefaults(defineProps<{ size?: number; title?: string }>(), { size: 40, title: 'CloudCtl' });
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 48 48"
    fill="none"
    role="img"
    :aria-label="title"
    class="brand-logo"
  >
    <!-- 盾牌主体：淡色填充 + 品牌色描边 -->
    <path
      d="M24 3.6 40.8 9.4v13.1c0 10.2-6.5 17.9-16.8 22.1C13.7 40.4 7.2 32.7 7.2 22.5V9.4L24 3.6Z"
      fill="var(--accent)"
      fill-opacity="0.12"
      stroke="var(--accent)"
      stroke-width="2"
      stroke-linejoin="round"
    />
    <!-- 盾牌右侧高光切面 -->
    <path
      d="M24 8.4 36.4 12.7v9.6c0 7.4-4.7 13.1-12.4 16.4"
      stroke="currentColor"
      stroke-opacity="0.16"
      stroke-width="1.6"
      stroke-linejoin="round"
    />
    <!-- `</>`：尖括号用 currentColor，斜杠用品牌色 -->
    <path
      d="M19.4 19.6 14.8 24l4.6 4.4"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path
      d="M28.6 19.6 33.2 24l-4.6 4.4"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M26.4 17.4 21.6 30.6" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" />
  </svg>
</template>

<style scoped>
.brand-logo {
  display: block;
  flex: none;
}
</style>
