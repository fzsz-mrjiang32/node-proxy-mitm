import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { sniffMockContentType } from '../src/proxy/proxy.middleware';
import { parsePatch } from '../src/graphql/rules.resolver';

/**
 * v0.7.0 修复回归：
 * 1. mock 响应体填 HTML / XML 时 Content-Type 必须跟着变，不能硬标 application/json
 * 2. rewritePatch（响应体替换）填非 JSON 时报错必须是可读的中文指引，而不是裸 SyntaxError
 */

describe('sniffMockContentType', () => {
  it('HTML 文档标记为 text/html', () => {
    expect(sniffMockContentType('<!DOCTYPE html><html><body>hi</body></html>').base).toBe('text/html');
    expect(sniffMockContentType('<div class="x">fragment</div>').wire).toContain('text/html');
  });

  it('前导空白不影响嗅探', () => {
    expect(sniffMockContentType('\n  <html lang="zh"></html>').base).toBe('text/html');
  });

  it('XML 声明标记为 application/xml', () => {
    expect(sniffMockContentType('<?xml version="1.0"?><root/>').base).toBe('application/xml');
  });

  it('JSON 信封保持 application/json', () => {
    expect(sniffMockContentType('{"status":200,"msg":"success"}').base).toBe('application/json');
    expect(sniffMockContentType('').base).toBe('application/json');
    expect(sniffMockContentType('<not-a-tag').base).toBe('application/json');
  });

  it('wire 类型带 charset=utf-8', () => {
    expect(sniffMockContentType('<html></html>').wire).toBe('text/html; charset=utf-8');
    expect(sniffMockContentType('{}').wire).toBe('application/json; charset=utf-8');
  });
});

describe('parsePatch（响应体替换）报错契约', () => {
  it('合法 JSON 对象原样返回紧凑文本', () => {
    expect(parsePatch('{"a": 1}')).toBe('{"a":1}');
    expect(parsePatch('   ')).toBeUndefined();
    expect(parsePatch(null)).toBeUndefined();
  });

  it('HTML 输入抛 BadRequestException，文案指向 Mock 响应体 / 响应文件', () => {
    expect(() => parsePatch('<!DOCTYPE html><html></html>')).toThrow(BadRequestException);
    try {
      parsePatch('<html>not json</html>');
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      // 自定义文案放在 response 体里（{status,msg,data}），不在 exception.message 上
      const body = (e as BadRequestException).getResponse() as { msg?: string };
      expect(String(body.msg)).toContain('Mock 响应体');
    }
  });

  it('顶层数组 / 标量同样拒绝', () => {
    expect(() => parsePatch('[1,2]')).toThrow(BadRequestException);
    expect(() => parsePatch('123')).toThrow(BadRequestException);
  });
});
