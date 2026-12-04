import { onMounted, onUnmounted, ref, type Ref } from 'vue';

/**
 * 响应式断点：用 matchMedia 监听，避免 resize 事件在滚动时反复触发。
 */
export function useMediaQuery(query: string): Ref<boolean> {
  const matches = ref(false);
  let mql: MediaQueryList | null = null;

  const update = (e: MediaQueryList | MediaQueryListEvent): void => {
    matches.value = e.matches;
  };

  onMounted(() => {
    mql = window.matchMedia(query);
    matches.value = mql.matches;
    mql.addEventListener('change', update);
  });

  onUnmounted(() => {
    mql?.removeEventListener('change', update);
  });

  return matches;
}

/** 是否移动端布局（< 900px） */
export function useIsMobile(): Ref<boolean> {
  return useMediaQuery('(max-width: 899px)');
}

/** 是否触屏设备（用于规则排序交互的取舍） */
export function useIsCoarsePointer(): Ref<boolean> {
  return useMediaQuery('(pointer: coarse)');
}
