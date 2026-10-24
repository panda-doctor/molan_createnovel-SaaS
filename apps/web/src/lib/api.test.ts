import { describe, expect, it } from 'vitest';
import { ApiError, errorText } from './api';

describe('errorText', () => {
  it('HTTP 错误使用服务端返回的文案', () => {
    expect(errorText(new ApiError(409, '章节已在其他窗口被修改，请载入最新版本后再保存'), '兜底'))
      .toBe('章节已在其他窗口被修改，请载入最新版本后再保存');
  });

  it('网络层失败（status=0）同样是可读的中文文案', () => {
    expect(errorText(new ApiError(0, '网络连接失败，请检查网络后重试'), '兜底'))
      .toBe('网络连接失败，请检查网络后重试');
    expect(errorText(new ApiError(0, '请求超时，请检查网络后重试'), '兜底'))
      .toBe('请求超时，请检查网络后重试');
  });

  it('非 ApiError 一律用中文兜底，不把英文原文渲染给作者', () => {
    expect(errorText(new TypeError('Failed to fetch'), '保存失败，请稍后重试')).toBe('保存失败，请稍后重试');
    expect(errorText(undefined, '保存失败，请稍后重试')).toBe('保存失败，请稍后重试');
    expect(errorText('boom', '保存失败，请稍后重试')).toBe('保存失败，请稍后重试');
  });

  it('ApiError 文案为空时回退到兜底', () => {
    expect(errorText(new ApiError(500, ''), '服务异常，请稍后重试')).toBe('服务异常，请稍后重试');
  });
});