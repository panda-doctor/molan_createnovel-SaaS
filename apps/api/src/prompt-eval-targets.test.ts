import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveWritingProfile } from '@novel/engine';

const tempDir = mkdtempSync(join(tmpdir(), 'molan-prompt-eval-targets-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const db = await import('./db');
const dataset = await import('./prompt-eval-dataset');
const evalModule = await import('./prompt-eval');
const { mockCanon } = await import('./mock');

const USER_ID = 'u-eval-target';
const TARGETS = ['canon', 'blueprint', 'chapter', 'review', 'rewrite', 'style', 'pacing'] as const;

beforeEach(() => {
  db.exec('DELETE FROM prompt_eval_runs');
  db.exec('DELETE FROM events');
  dataset.__resetGoldenDatasetCache();
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 临时库占用 */
  }
});

describe('四题材黄金测试集', () => {
  it('加载 4 个题材 × 10 个案例，id 唯一且画像合法', () => {
    const datasets = dataset.loadGoldenDatasets();
    expect(datasets).toHaveLength(4);
    expect(datasets.map((item) => item.genre.primary).sort()).toEqual(['fantasy', 'mystery', 'romance', 'urban']);
    const cases = dataset.listGoldenCases();
    expect(cases).toHaveLength(40);
    expect(new Set(cases.map((item) => item.id)).size).toBe(40);
    for (const ds of datasets) {
      expect(ds.cases).toHaveLength(10);
      expect(ds.cases.every((item) => item.datasetId === ds.datasetId)).toBe(true);
      expect(ds.cases.every((item) => item.writingProfile.genre.primary === ds.genre.primary)).toBe(true);
    }
    expect(dataset.goldenDatasetSummary().totalCases).toBe(40);
  });

  it('案例覆盖 10 类测试目的，包含完整上下文', () => {
    const cases = dataset.listGoldenCases();
    const romance = cases.filter((item) => item.datasetId === 'modern-romance-v1');
    expect(romance).toHaveLength(10);
    expect(new Set(romance.map((item) => item.focus)).size).toBe(10);
    const one = dataset.getGoldenCase('modern-romance-v1/modern-romance-01');
    expect(one).toBeTruthy();
    expect(one?.bookInput.title).toBe('晚风也识你');
    expect(one?.writingProfile.genre.primary).toBe('romance');
    expect(one?.canon.protagonist_team).toBeTruthy();
    expect(one?.beat.task).toBeTruthy();
    expect(one?.expected.weights.genre_match).toBeGreaterThan(0);
    expect(one?.memory.prevSummaries).toContain('ch2');
  });

  it('不存在的案例返回 undefined', () => {
    expect(dataset.getGoldenCase('no-such/xx')).toBeUndefined();
  });
});

describe('通用评测目标注册表', () => {
  it('注册七类目标并具备构建/指标函数', () => {
    expect(Object.keys(evalModule.EVAL_TARGET_DEFINITIONS).sort()).toEqual([...TARGETS].sort());
    for (const target of TARGETS) {
      const def = evalModule.EVAL_TARGET_DEFINITIONS[target];
      expect(def.target).toBe(target);
      expect(typeof def.buildPrompt).toBe('function');
      expect(typeof def.metrics).toBe('function');
      expect(def.maxTokens).toBeGreaterThan(0);
    }
  });

  it('目标成本预估按两侧各 N 次计算', () => {
    const cost = evalModule.estimateTargetEvalCost('modern-romance-v1/modern-romance-01', 'chapter', 3);
    expect(cost.calls).toBe(6);
    expect(cost.promptChars).toBeGreaterThan(0);
    expect(() => evalModule.estimateTargetEvalCost('no-such/xx', 'chapter', 3)).toThrow(/找不到黄金案例/);
  });
});

describe('七类目标 A/B 执行与存档', () => {
  for (const target of TARGETS) {
    it(`${target} 在 mock 模式下完成 A/B 并写入 prompt_eval_runs`, async () => {
      const caseId = `${target === 'chapter' || target === 'style' || target === 'pacing' ? 'mystery-v1' : 'modern-romance-v1'}/${target === 'chapter' || target === 'style' || target === 'pacing' ? 'mystery-02' : 'modern-romance-01'}`;
      const result = await evalModule.runTargetEval({
        userId: USER_ID, caseId, target, samples: 2, actor: 'tester',
      });
      expect(result.target).toBe(target);
      expect(result.baselineMetrics.samples).toBe(2);
      expect(result.candidateMetrics.samples).toBe(2);
      expect(result.warning).toContain('不能作为');
      expect(result.variables.target).toBe(target);
      expect(result.variables.datasetId).toBeTruthy();
      expect(result.variables.profileHash).toHaveLength(64);
      expect(result.variables.baselinePromptHash).toHaveLength(64);
      expect(result.variables.candidatePromptHash).toHaveLength(64);

      const row = db.one<{
        target: string; segment_key: string; variables_json: string; metrics_json: string; samples_json: string | null;
      }>('SELECT target, segment_key, variables_json, metrics_json, samples_json FROM prompt_eval_runs ORDER BY created_at DESC LIMIT 1');
      expect(row?.target).toBe(target);
      expect(row?.segment_key).toBe(caseId);
      expect(row?.samples_json).toBeNull();
      const metrics = JSON.parse(row?.metrics_json ?? '{}') as { baseline?: unknown; candidate?: unknown };
      expect(metrics.baseline).toBeTruthy();
      expect(metrics.candidate).toBeTruthy();
    });
  }

  it('style 目标可比较两个画像版本，并记录不同 Prompt 哈希', async () => {
    const mystery = dataset.getGoldenCase('mystery-v1/mystery-02');
    expect(mystery).toBeTruthy();
    const minimal = resolveWritingProfile({
      genre: mystery!.bookInput.genre, topic: mystery!.bookInput.topic, platform: mystery!.bookInput.platform,
      selection: { ...mystery!.writingProfile.genre, pov: 'third_person_limited', voice: 'minimal', pacing: 'suspense_driven', storyDrive: 'mystery' },
    });
    const result = await evalModule.runTargetEval({
      userId: USER_ID,
      caseId: 'mystery-v1/mystery-02',
      target: 'style',
      baseline: { id: 'restrained', profile: mystery!.writingProfile },
      candidate: { id: 'minimal', profile: minimal },
      samples: 1,
    });
    expect(result.variables.baselinePromptHash).not.toBe(result.variables.candidatePromptHash);
    expect(result.baselineMetrics.samples).toBe(1);
    expect(result.candidateMetrics.samples).toBe(1);
    expect(result.baselineMetrics.metrics.avgSentenceLength).not.toBe(result.candidateMetrics.metrics.avgSentenceLength);
  });

  it('keepSamples 才写样本正文，且支持自定义 baseline/candidate', async () => {
    await evalModule.runTargetEval({
      userId: USER_ID, caseId: 'modern-romance-v1/modern-romance-01', target: 'chapter', samples: 1, keepSamples: true,
    });
    const row = db.one<{ samples_json: string | null; samples_kept: number }>(
      'SELECT samples_json, samples_kept FROM prompt_eval_runs ORDER BY created_at DESC LIMIT 1',
    );
    expect(row?.samples_kept).toBe(1);
    expect(row?.samples_json).toContain('baseline');
  });

  it('未知案例返回明确错误', async () => {
    await expect(evalModule.runTargetEval({
      userId: USER_ID, caseId: 'no-such/xx', target: 'chapter', samples: 1,
    })).rejects.toThrow(/找不到黄金案例/);
  });
});

describe('评测诚信守卫与指标', () => {
  it('两侧 prompt 完全相同 / 不支持的 promptOverride 都拒绝评测', async () => {
    await expect(evalModule.runTargetEval({
      userId: USER_ID, caseId: 'modern-romance-v1/modern-romance-01', target: 'chapter', samples: 1,
      baseline: { id: 'a', profile: null }, candidate: { id: 'b', profile: null },
    })).rejects.toThrow(/完全相同/);
    await expect(evalModule.runTargetEval({
      userId: USER_ID, caseId: 'modern-romance-v1/modern-romance-01', target: 'chapter', samples: 1,
      baseline: { id: 'a', profile: null, promptOverride: 'x' },
    })).rejects.toThrow(/不支持 promptOverride/);
  });

  it('target 评测写 case_id/dataset_id（book_id 为空），可按 case 查回', async () => {
    const caseId = 'modern-romance-v1/modern-romance-01';
    await evalModule.runTargetEval({ userId: USER_ID, caseId, target: 'canon', samples: 1 });
    const rows = evalModule.listEvalRunsBy({ caseId });
    expect(rows.length).toBe(1);
    expect(rows[0].case_id).toBe(caseId);
    expect(rows[0].dataset_id).toBe('modern-romance-v1');
    expect(rows[0].book_id).toBeNull();
  });

  it('validRate 分母是请求样本数；blueprint coverage 有封顶；同名率按跨样本算', () => {
    const canon = mockCanon('都市职场成长', '都市');
    expect(evalModule.metricOf([canon as unknown as Record<string, unknown>], [], 5).validRate).toBeCloseTo(0.2);
    const example = dataset.getGoldenCase('modern-romance-v1/modern-romance-01')!;
    const chapters: Record<string, unknown> = {};
    for (let index = 1; index <= 10; index += 1) {
      chapters[String(index)] = {
        task: '推进', relationship_change: { characters: ['A', 'B'], from: 'a', to: 'b' }, conflict_level: 4, hook: null,
      };
    }
    const blueprint = evalModule.blueprintMetrics(
      example, { id: 'x', profile: null }, [JSON.stringify({ chapters })], [1], [],
    );
    expect(blueprint.metrics.chapterCoverageRate).toBeLessThanOrEqual(1);
    const repeated = evalModule.metricOf(
      [{ protagonist_team: [{ name: '张三' }] }, { protagonist_team: [{ name: '张三' }] }], [], 2,
    );
    expect(repeated.nameRepeatRate).toBe(1);
  });
});
