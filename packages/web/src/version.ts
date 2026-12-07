/**
 * 前端展示版本号（单一来源）。
 *
 * 历史 bug：版本号曾经硬编码在 zh/en 两份 i18n 里，发版忘了改就出现
 * 「侧栏还挂着 v0.6.0」的尴尬。现在 UI 里一律引用 APP_VERSION，
 * 发布新版本时只需要改这一个常量（服务端版本以 version.json 为准）。
 */
export const APP_VERSION = 'v0.10.0';
