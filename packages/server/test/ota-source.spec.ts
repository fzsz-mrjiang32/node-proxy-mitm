import { describe, expect, it } from 'vitest';
import { normalizeOtaBaseUrl, normalizeOtaShareCode } from '../src/config/app-config.service';
import { buildOtaScript } from '../src/ota/ota.controller';

describe('normalizeOtaBaseUrl', () => {
  it('空输入表示关闭在线更新', () => {
    expect(normalizeOtaBaseUrl('')).toBe('');
    expect(normalizeOtaBaseUrl('   ')).toBe('');
    expect(normalizeOtaBaseUrl(null)).toBe('');
    expect(normalizeOtaBaseUrl(undefined)).toBe('');
  });

  it('保留协议、主机与子路径，去掉尾部斜杠', () => {
    expect(normalizeOtaBaseUrl('https://upd.example.com/dist/v1/')).toBe('https://upd.example.com/dist/v1');
    expect(normalizeOtaBaseUrl('http://10.0.0.2:9000')).toBe('http://10.0.0.2:9000');
  });

  it('丢掉 query 与 hash（分享码单独存，避免两处不一致）', () => {
    expect(normalizeOtaBaseUrl('https://upd.example.com/x?sharecode=abc#frag')).toBe('https://upd.example.com/x');
  });

  it('拒绝非 http/https 协议', () => {
    expect(() => normalizeOtaBaseUrl('file:///etc/passwd')).toThrow(/http/);
    expect(() => normalizeOtaBaseUrl('ftp://x.com')).toThrow(/http/);
    expect(() => normalizeOtaBaseUrl('javascript:alert(1)')).toThrow();
  });

  it('拒绝不是 URL 的输入', () => {
    expect(() => normalizeOtaBaseUrl('not a url')).toThrow(/合法 URL/);
  });

  // 这个值会被拼进一段 bash 脚本，所以 shell 元字符必须在入口就被挡掉，
  // 而不是依赖脚本里那对单引号兜底。
  it('拒绝 shell 元字符（命令分隔 / 替换 / 引用）', () => {
    for (const evil of [
      'https://evil.com/;rm -rf /',
      'https://evil.com/`id`',
      'https://evil.com/$(whoami)',
      "https://evil.com/a'b",
      'https://evil.com/a"b',
      'https://evil.com/a|b',
      'https://evil.com/a&b',
      'https://evil.com/a>b',
      'https://evil.com/%2e%2e%2f',
    ]) {
      expect(() => normalizeOtaBaseUrl(evil), evil).toThrow();
    }
  });

  // WHATWG URL 解析会静默剔除 tab / 换行，所以换行进不来 —— 断言「被去掉」而不是「被拒绝」
  it('换行与制表符被 URL 解析器剔除，不会残留到脚本里', () => {
    expect(normalizeOtaBaseUrl('https://evil.com/a\nb')).toBe('https://evil.com/ab');
    expect(normalizeOtaBaseUrl('https://evil.com/a\tb')).toBe('https://evil.com/ab');
  });

  it('拒绝超长地址', () => {
    expect(() => normalizeOtaBaseUrl('https://x.com/' + 'a'.repeat(400))).toThrow(/过长/);
  });
});

describe('normalizeOtaShareCode', () => {
  it('空值允许（= 不带 sharecode 参数）', () => {
    expect(normalizeOtaShareCode('')).toBe('');
    expect(normalizeOtaShareCode(undefined)).toBe('');
  });

  it('容忍用户把 sharecode= 前缀一起粘进来', () => {
    expect(normalizeOtaShareCode('sharecode=ABC123')).toBe('ABC123');
    expect(normalizeOtaShareCode('ABC-123_xyz')).toBe('ABC-123_xyz');
  });

  it('拒绝非 URL-safe 字符', () => {
    expect(() => normalizeOtaShareCode('abc&def=1')).toThrow();
    expect(() => normalizeOtaShareCode("a'b")).toThrow();
    expect(() => normalizeOtaShareCode('a b')).toThrow();
    expect(() => normalizeOtaShareCode('a'.repeat(200))).toThrow();
  });
});

describe('buildOtaScript', () => {
  it('把更新源拼成 <base>/update?sharecode=xxx', () => {
    const script = buildOtaScript('https://upd.example.com', 'ABC123');
    expect(script).toContain("URL='https://upd.example.com/update?sharecode=ABC123'");
    // 必须用单引号包裹，否则 shell 会解释 URL 里的 & 和 ?
    expect(script).toMatch(/URL='[^']*'/);
  });

  it('没有分享码时不带 query', () => {
    const script = buildOtaScript('https://upd.example.com', '');
    expect(script).toContain("URL='https://upd.example.com/update'");
    expect(script).not.toContain('sharecode');
  });

  it('脚本自带失败即停与日志重定向', () => {
    const script = buildOtaScript('https://upd.example.com', 'X');
    expect(script).toContain('set -euo pipefail');
    expect(script).toContain('/var/log/cloudctl-ota.log');
    // 下载失败必须中断，不能把半截脚本丢给 bash
    expect(script).toContain('curl -fsSL');
  });

  it('不再把更新源写死在源码里', () => {
    const script = buildOtaScript('https://any.example.org', '');
    expect(script).not.toContain('a1662ff231508e89b');
    expect(script).not.toContain('IQFSRUZ6T3');
  });
});
