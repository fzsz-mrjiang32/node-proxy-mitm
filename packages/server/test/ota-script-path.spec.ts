import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * v0.10.1 OTA 脚本取址契约。
 *
 * 用户实测：把「设置 → 更新源」填成 GitHub Release 地址后，应用内 OTA 报 404。
 * 根因是控制器只取 `${base}/update-script`，而 Release 里发布的是 `update.sh`，
 * 该路径必然 404。修法是两个候选路径依次尝试。
 *
 * 这里用源码级断言锁住行为（控制器依赖 Nest 运行时，单测直接跑成本高）：
 *   - 候选列表里必须同时包含 update-script 与 update.sh
 *   - 且 update-script 优先（WAF 对 .sh 后缀不友好，优先走无后缀路径）
 */
const ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');
/** 仓库根（packages/server/test → 上溯三级） */
const REPO_ROOT = path.resolve(ROOT, '../..');

describe('v0.10.1 OTA 更新脚本取址', () => {
  const src = readFileSync(path.join(ROOT, 'src/ota/ota.controller.ts'), 'utf8');

  it('候选路径同时包含 update-script 与 update.sh', () => {
    expect(src).toContain('update-script');
    expect(src).toContain('/update.sh');
  });

  it('update-script 排在 update.sh 之前', () => {
    const alias = src.indexOf('update-script${shareQs}');
    const plain = src.indexOf('/update.sh${shareQs}');
    expect(alias).toBeGreaterThan(-1);
    expect(plain).toBeGreaterThan(-1);
    expect(alias).toBeLessThan(plain);
  });

  it('两个候选都失败时抛 502 而不是静默继续', () => {
    expect(src).toMatch(/ota_script_failed/);
  });

  it('发布脚本同时产出 update-script 副本', () => {
    const rel = readFileSync(path.join(REPO_ROOT, 'scripts/ota-release.mjs'), 'utf8');
    expect(rel).toContain("'update-script'");
  });
});
