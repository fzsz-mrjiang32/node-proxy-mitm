/**
 * 审计日志可读文本（T07.6）。
 *
 * 把 `action` + `detail`（JSON 文本）翻译成人类可读文案：
 * - 已登记的 action 走 i18n 模板（wafAccess.* / deviceLookup.query /
 *   device.bindUsers / traffic.rawView / traffic.rawDownloadToken /
 *   rule.reorder 等 T07 新增动作全部覆盖）；
 * - 未登记的 action 回退为「action + detail JSON」原样展示。
 */

/** i18n 翻译函数签名（与 vue-i18n t 兼容） */
type Translate = (key: string, params?: Record<string, string | number>) => string;

/** action → i18n key 映射 */
const ACTION_KEYS: Readonly<Record<string, string>> = {
  // ---- T07.6 WAF 访问控制 ----
  'wafAccess.create': 'auditText.wafCreate',
  'wafAccess.update': 'auditText.wafUpdate',
  'wafAccess.toggle': 'auditText.wafToggleOn',
  'wafAccess.delete': 'auditText.wafDelete',
  'wafAccess.import': 'auditText.wafImport',
  // ---- T07.6 deviceId 反查 / 绑定 ----
  'deviceLookup.query': 'auditText.deviceLookupQuery',
  'device.bindUsers': 'auditText.deviceBindUsers',
  // ---- T07.6 原文查看与下载 ----
  'traffic.rawView': 'auditText.rawView',
  'traffic.rawDownloadToken': 'auditText.rawDownloadToken',
  'traffic.exportResponses': 'auditText.exportResponses',
  'traffic.clear': 'auditText.trafficClear',
  // ---- 规则 / 规则组 ----
  'rule.reorder': 'auditText.ruleReorder',
  'ruleGroup.reorder': 'auditText.ruleGroupReorder',
  'ruleGroup.setEnabled': 'auditText.ruleGroupSetEnabled',
  'ruleGroup.delete': 'auditText.ruleGroupDelete',
  'rule.hostHtml': 'auditText.ruleHostHtml',
  // ---- 会话 / IP 批量 ----
  'session.exportResponsesBatch': 'auditText.sessionExportBatch',
  'session.banDevicesBatch': 'auditText.sessionBanDevices',
  'session.kickBatch': 'auditText.sessionKickBatch',
  'ip.banBatch': 'auditText.ipBanBatch',
  'ip.unbanBatch': 'auditText.ipUnbanBatch',
  'ip.tagBatch': 'auditText.ipTagBatch',
  'ip.whitelistBatch': 'auditText.ipWhitelistBatch',
  // ---- 配置 / 爬虫 / 托管文件 ----
  'config.updateOtaFullUrl': 'auditText.configOta',
  'config.export': 'auditText.configExport',
  'config.import': 'auditText.configImport',
  'crawler.addPathMark': 'auditText.crawlerAddMark',
  'crawler.removePathMark': 'auditText.crawlerRemoveMark',
  'crawler.markTraffic': 'auditText.crawlerMarkTraffic',
  'file.delete': 'auditText.fileDelete',
};

/** 安全解析 detail JSON 文本；失败返回空对象 */
function parseDetail(detail: string | null | undefined): Record<string, unknown> {
  if (!detail) return {};
  try {
    const parsed: unknown = JSON.parse(detail);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** 取数字型参数，缺失时给默认值 */
function num(params: Record<string, unknown>, key: string, fallback = 0): number {
  const value = params[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 未知 action 回退：action + detail JSON 原样 */
function fallbackJson(action: string, detail: string | null | undefined): string {
  const text = (detail ?? '').trim();
  return text ? `${action} ${text}` : action;
}

/**
 * 生成审计条目的可读操作文案。
 * @param action 审计动作标识（如 'wafAccess.create'）
 * @param detail 审计 detail JSON 文本（可能为 null / 非 JSON）
 * @param t      i18n 翻译函数
 */
export function auditActionText(action: string, detail: string | null | undefined, t: Translate): string {
  const params = parseDetail(detail);
  const key = ACTION_KEYS[action];

  if (!key) return fallbackJson(action, detail);

  switch (action) {
    case 'wafAccess.toggle':
      // detail.enabled 缺省时按「启用」处理，与后端 toggle 语义一致
      return t(params.enabled === false ? 'auditText.wafToggleOff' : 'auditText.wafToggleOn');
    case 'wafAccess.import':
      return t('auditText.wafImport', {
        imported: num(params, 'imported'),
        skipped: num(params, 'skippedCount'),
      });
    case 'deviceLookup.query':
      return params.ok === false
        ? t('auditText.deviceLookupFail')
        : t('auditText.deviceLookupOk', { count: num(params, 'count') });
    case 'device.bindUsers':
      return t('auditText.deviceBindUsers', { count: num(params, 'count') });
    case 'traffic.exportResponses':
      return t('auditText.exportResponses', { count: num(params, 'count') });
    case 'rule.reorder':
      return t('auditText.ruleReorder', { count: num(params, 'count') });
    default:
      return t(key);
  }
}
