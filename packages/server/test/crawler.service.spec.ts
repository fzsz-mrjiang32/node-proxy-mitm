import { describe, expect, it } from 'vitest';
import {
  evaluateCrawler,
  normalizeMarkMatchType,
  normalizeMarkPath,
  type CrawlerMarkRow,
} from '../src/traffic/crawler.service';

const BROWSER_HEADERS = JSON.stringify({
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
  'accept-language': 'zh-CN,zh;q=0.9',
  origin: 'https://example.com',
  'sec-fetch-mode': 'cors',
});

describe('evaluateCrawler 三维度评分', () => {
  it('三维全命中：路径 40 + 头 35 + CORS 25 = 100 / high', () => {
    const result = evaluateCrawler({ path: '/wp-admin/index.php', reqHeaders: JSON.stringify({ 'user-agent': 'curl/8.4.0' }) });
    expect(result.score).toBe(100);
    expect(result.label).toBe('high');
    const hits = JSON.parse(result.hitsText);
    expect(hits.path.hit).toBe(true);
    expect(hits.header.hit).toBe(true);
    expect(hits.cors.hit).toBe(true);
    expect(hits.path.evidence).toContain('/wp-admin');
  });

  it('正常浏览器请求：0 分 / low，三维都不命中', () => {
    const result = evaluateCrawler({ path: '/api/user/info', reqHeaders: BROWSER_HEADERS });
    expect(result.score).toBe(0);
    expect(result.label).toBe('low');
  });

  it('仅路径命中：40 分 / medium（边界）', () => {
    const result = evaluateCrawler({ path: '/phpmyadmin/', reqHeaders: BROWSER_HEADERS });
    expect(result.score).toBe(40);
    expect(result.label).toBe('medium');
  });

  it('路径 + CORS 命中：65 分 / medium；再加 UA 命中即 high', () => {
    const noCors = JSON.stringify({
      'user-agent': 'Mozilla/5.0 (compatible; CloudClient/1.0)',
      'accept-language': 'zh-CN',
    });
    const withoutBot = evaluateCrawler({ path: '/wp-admin', reqHeaders: noCors });
    expect(withoutBot.score).toBe(65);
    expect(withoutBot.label).toBe('medium');

    const withBot = evaluateCrawler({ path: '/wp-admin', reqHeaders: JSON.stringify({ 'user-agent': 'python-requests/2.31' }) });
    expect(withBot.score).toBe(100);
    expect(withBot.label).toBe('high');
  });

  it('路径 + 头命中但 CORS 正常：75 分 / high（≥70）', () => {
    const result = evaluateCrawler({ path: '/xmlrpc.php', reqHeaders: BROWSER_HEADERS.replace('Chrome/120.0', 'Googlebot/2.1') });
    expect(result.score).toBe(75);
    expect(result.label).toBe('high');
  });
});

describe('evaluateCrawler 手动标记与边界', () => {
  const marks: CrawlerMarkRow[] = [
    { path: 'internal/health', matchType: 'exact' },
    { path: 'crawl/seed', matchType: 'prefix' },
  ];

  it('exact 只匹配整段，prefix 匹配整段前缀但不误伤相似路径', () => {
    expect(evaluateCrawler({ path: '/internal/health', reqHeaders: BROWSER_HEADERS }, marks).hits.path.hit).toBe(true);
    expect(evaluateCrawler({ path: '/internal/health/more', reqHeaders: BROWSER_HEADERS }, marks).hits.path.hit).toBe(false);
    expect(evaluateCrawler({ path: '/crawl/seed/a', reqHeaders: BROWSER_HEADERS }, marks).hits.path.hit).toBe(true);
    expect(evaluateCrawler({ path: '/crawl/seeding', reqHeaders: BROWSER_HEADERS }, marks).hits.path.hit).toBe(false);
  });

  it('手动标记命中时给出命中依据', () => {
    const result = evaluateCrawler({ path: '/crawl/seed/list', reqHeaders: BROWSER_HEADERS }, marks);
    expect(result.hits.path.evidence).toContain('手动标记');
    expect(result.score).toBe(40);
  });

  it('无头有体：请求头未采集但有请求体，不凭缺头误判为爬虫', () => {
    const result = evaluateCrawler({ path: '/api/report', reqHeaders: '{}', reqBody: 'a=1&b=2' });
    expect(result.score).toBe(0);
    expect(result.label).toBe('low');
    const hits = JSON.parse(result.hitsText);
    expect(hits.header.hit).toBe(false);
    expect(hits.cors.hit).toBe(false);
    expect(hits.header.evidence).toContain('有请求体');
  });

  it('接受 raw 文本头，不因格式差异丢维度', () => {
    const result = evaluateCrawler({ path: '/api', reqHeaders: 'User-Agent: AIBot/1.0\nAccept-Language: zh-CN\nOrigin: https://x.com\nSec-Fetch-Mode: cors' });
    expect(result.hits.header.hit).toBe(true);
    expect(result.hits.cors.hit).toBe(false);
  });
});

describe('标记输入防护（ReDoS）', () => {
  it('只接受 exact / prefix，regex 一律拒绝', () => {
    expect(normalizeMarkMatchType('exact')).toBe('exact');
    expect(normalizeMarkMatchType('PREFIX')).toBe('prefix');
    expect(() => normalizeMarkMatchType('regex')).toThrow();
    expect(() => normalizeMarkMatchType('(a+)+$')).toThrow();
  });

  it('路径归一化去首尾斜杠，超长与控制字符拒绝', () => {
    expect(normalizeMarkPath('/wp-admin/')).toBe('wp-admin');
    expect(() => normalizeMarkPath('')).toThrow();
    expect(() => normalizeMarkPath('a'.repeat(201))).toThrow();
    expect(() => normalizeMarkPath('/a\nb')).toThrow();
  });
});
