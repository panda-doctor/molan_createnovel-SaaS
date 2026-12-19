import { describe, expect, it } from 'vitest';
import {
  buildGenreReviewBlock, buildReviewPrompt, genreReviewRubricFor, genreReviewWeightedScore,
  parseGenreReview, parseReview, resolveWritingProfile,
} from './index';

describe('Genre Review 结构化评分', () => {
  const profile = resolveWritingProfile({
    genre: '现代言情·甜宠', topic: '职场甜宠',
    selection: { primary: 'romance', subgenre: 'sweet_romance' },
  });

  it('不同题材生成不同权重，权重之和为 100', () => {
    const romance = genreReviewRubricFor(profile);
    const mystery = genreReviewRubricFor(resolveWritingProfile({
      genre: '悬疑', topic: '探案', selection: { primary: 'mystery', subgenre: 'detective' },
    }));
    expect(romance.dimensions.reduce((sum, item) => sum + item.weight, 0)).toBe(100);
    expect(mystery.dimensions.reduce((sum, item) => sum + item.weight, 0)).toBe(100);
    expect(romance.dimensions.find((item) => item.key === 'relationship')?.weight).toBeGreaterThan(
      mystery.dimensions.find((item) => item.key === 'relationship')?.weight ?? 0,
    );
    expect(mystery.dimensions.find((item) => item.key === 'clues')?.weight).toBeGreaterThan(
      romance.dimensions.find((item) => item.key === 'clues')?.weight ?? 0,
    );
  });

  it('审稿提示词注入题材专项评分要求；旧路径不传时不注入', () => {
    const block = buildGenreReviewBlock(profile);
    expect(block).toContain('genre_review');
    expect(block).toContain('relationship');
    const base = {
      chapterIndex: 1, content: '测试正文', wordCount: 4, outlineText: '测试', canonText: '{}', castText: '[]',
      prevSummaries: '无', redlineText: '- 测试', roleText: '审稿人', structText: '{"verdict":"pass"}',
    };
    const legacy = buildReviewPrompt(base);
    expect(legacy).not.toContain('genre_review');
    expect(buildReviewPrompt({ ...base, genreReviewBlock: block })).toContain('genre_review');
  });

  it('解析 genre_review 并计算加权分；旧报告兼容', () => {
    const raw = JSON.stringify({
      verdict: 'pass',
      issues: [],
      overall: '通过',
      genre_review: {
        genreMatchScore: 82, styleConsistencyScore: 76, narrativeScore: 80, readerEngagementScore: 78,
        dimensions: [
          { key: 'genre_fit', score: 4, weight: 20, reason: '符合甜宠关系推进' },
          { key: 'emotion', score: 4, weight: 20, reason: '情绪有行为支撑' },
          { key: 'relationship', score: 5, weight: 15, reason: '关系变化明确' },
        ],
        genreIssues: [{ category: 'emotion', severity: 'P2', description: '中段情绪停顿略短', suggestion: '补一处具体动作' }],
      },
    });
    const parsed = parseReview(raw);
    expect(parsed?.verdict).toBe('pass');
    expect(parsed?.genreReview?.genreMatchScore).toBe(82);
    expect(parsed?.genreReview?.dimensions).toHaveLength(3);
    expect(parsed?.genreReview?.genreIssues[0]?.severity).toBe('P2');
    expect(genreReviewWeightedScore(parsed!.genreReview!)).toBeGreaterThan(70);
    expect(parseGenreReview({ foo: 'bar' })).toBeNull();
    const legacy = parseReview('{"verdict":"rewrite","issues":[]}');
    expect(legacy?.genreReview).toBeUndefined();
  });
});
