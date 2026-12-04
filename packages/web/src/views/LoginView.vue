<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { t } from '../i18n';
import { ApiError } from '../api';
import { useAuthStore } from '../stores/auth';

const password = ref('');
const error = ref('');
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

async function submit(): Promise<void> {
  error.value = '';
  if (!password.value) {
    error.value = t('login.error');
    return;
  }
  try {
    await auth.login(password.value);
    const next = typeof route.query.next === 'string' ? route.query.next : '/';
    await router.replace(next);
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : t('login.error');
  }
}
</script>

<template>
  <div class="login-page">
    <div class="blobs" aria-hidden="true">
      <div class="blob blob--blue"></div>
      <div class="blob blob--green"></div>
    </div>

    <div class="login-card">
      <div class="login-logo" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
          <path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5v-9Z" stroke="currentColor" stroke-width="1.7" />
          <path d="M8 10.2h8M8 13.8h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
        </svg>
      </div>

      <h1 class="login-title">{{ t('login.title') }}</h1>

      <el-input
        v-model="password"
        type="password"
        :placeholder="t('login.placeholder')"
        show-password
        autofocus
        class="login-input"
        :class="{ 'is-error': !!error }"
        @keyup.enter="submit"
      />

      <p v-if="error" class="login-error">{{ error }}</p>

      <button class="btn btn--primary login-submit" :disabled="auth.loading" @click="submit">
        {{ auth.loading ? t('common.loading') : t('login.submit') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.login-logo {
  margin-bottom: 20px;
}
.login-title {
  margin: 0 0 20px;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.login-input :deep(.el-input__wrapper) {
  height: 46px;
  padding: 0 14px;
}
.login-input :deep(.el-input__inner) {
  font-size: 13.5px;
  letter-spacing: 0.08em;
}
.login-input.is-error :deep(.el-input__wrapper) {
  box-shadow: 0 0 0 1px #e0483f inset, 0 0 0 3.5px rgba(224, 72, 63, 0.1);
  background: var(--surface);
}
.login-submit {
  width: 100%;
  margin-top: 20px;
}
</style>
