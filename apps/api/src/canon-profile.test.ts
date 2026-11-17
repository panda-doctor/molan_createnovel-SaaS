import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const tempDir = mkdtempSync(join(tmpdir(), 'molan-canon-profile-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { validateCanon } = await import('./canon');
const { canonSlim } = await import('./generation');
const { genreProfileFor } = await import('@novel/engine');

const realistic = {
  worldview: {
    era_and_region: { era: '当代', region: '江城', society: '普通家庭', atmosphere: '日常' },
    core_rules: [{ rule: '所有事件遵循现实因果' }],
  },
  protagonist_team: [{ role: '主角', name: '陈默' }, { role: '配角', name: '林小夏' }],
  main_line: { overall_goal: '完成学业', stages: [] },
  invariant_rules: ['不得出现系统', '不得伤害他人', '尊重现实逻辑'],
};

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('canon 题材校验', () => {
  it('现实向注入文本连 power_system 键都不出现', () => {
    const profile = genreProfileFor('女频·甜宠');
    const slim = canonSlim(realistic, profile);
    expect(slim).not.toContain('power_system');
    expect(canonSlim(realistic, genreProfileFor('都市校园·系统流'))).toContain('power_system');
  });

  it('现实向：干净 canon 通过，带 power_system 被拒绝', () => {
    const profile = genreProfileFor('女频·甜宠');
    expect(validateCanon(realistic, profile).ok).toBe(true);

    const polluted = {
      ...realistic,
      worldview: {
        ...realistic.worldview,
        power_system: { acquire: '完成系统任务获得积分', redeem: '兑换', cost: '无', bottom_line: '无' },
      },
    };
    const result = validateCanon(polluted, profile);
    expect(result.ok).toBe(false);
    expect(result.issues.join('、')).toMatch(/力量|系统/);
  });

  it('系统流：同一份带 power_system 的 canon 允许', () => {
    const profile = genreProfileFor('都市校园·系统流');
    const withPower = {
      ...realistic,
      worldview: {
        ...realistic.worldview,
        power_system: { acquire: '完成任务获得积分', redeem: '兑换', cost: '消耗情商点', bottom_line: '不伤害他人' },
      },
      invariant_rules: ['系统存在不能被角色知晓', '必须付出代价', '绝不伤害他人'],
    };
    expect(validateCanon(withPower, profile).ok).toBe(true);
  });

  it('幻想向：有力量体系但出现系统面板/积分会被拒绝', () => {
    const profile = genreProfileFor('玄幻·升级流');
    const polluted = {
      ...realistic,
      worldview: {
        ...realistic.worldview,
        power_system: { acquire: '完成系统面板任务获得积分', redeem: '兑换', cost: '无', bottom_line: '无' },
      },
      invariant_rules: ['系统面板每天刷新任务', '必须付出代价', '绝不伤害他人'],
    };
    expect(validateCanon(polluted, profile).ok).toBe(false);
  });
});
