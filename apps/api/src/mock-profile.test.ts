import { describe, expect, it } from 'vitest';
import { mockCanon, composeChapter } from './mock';
import { castFromCanon } from './mock-cast';

describe('演示数据按题材画像生成', () => {
  it('现实向 mock 不含 power_system 与系统面板', () => {
    const canon = mockCanon('普通高中生陈默与三位少女的校园日常', '女频·甜宠') as Record<string, any>;
    expect(canon.worldview.power_system).toBeUndefined();
    expect(JSON.stringify(canon)).not.toContain('系统面板');

    const cast = castFromCanon(canon, '普通高中生陈默与三位少女的校园日常');
    const text = composeChapter(1, cast, '女频·甜宠');
    expect(text).not.toContain('系统面板');
    expect(text).not.toContain('积分余额');
  });

  it('系统流 mock 保留力量体系与系统面板正文', () => {
    const canon = mockCanon('一个带系统面板的校园故事', '都市校园·系统流') as Record<string, any>;
    expect(canon.worldview.power_system).toBeTruthy();
    const cast = castFromCanon(canon, '一个带系统面板的校园故事');
    expect(composeChapter(1, cast, '都市校园·系统流')).toContain('系统面板');
  });

  it('幻想向 mock 有力量体系，但没有系统 UI 句', () => {
    const canon = mockCanon('一个修仙故事', '玄幻·升级流') as Record<string, any>;
    expect(canon.worldview.power_system).toBeTruthy();
    const cast = castFromCanon(canon, '一个修仙故事');
    expect(composeChapter(1, cast, '玄幻·升级流')).not.toContain('系统面板');
  });
});
