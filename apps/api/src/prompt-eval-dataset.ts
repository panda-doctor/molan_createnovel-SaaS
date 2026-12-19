/**
 * 四题材黄金测试集加载器（V1.1）。
 *
 * 数据固定存放在仓库 `eval-datasets/writing-profile/*.json`：
 *   - 4 个题材 × 10 个核心测试案例 = 40 个案例；
 *   - 每个题材包含固定 bookInput / writingProfile / canon / sampleChapter / memory；
 *   - 每个案例包含 focus、chapterTask、画像覆盖、记忆覆盖、beat 与 expected rubric。
 * 加载时解析为最终 WritingProfile，并保持确定性顺序，供 A/B 评测与盲评复用。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveWritingProfile, validateWritingProfile, type ChapterBeat, type WritingProfile,
  type WritingProfileSelection,
} from '@novel/engine';
import { logger } from './logger';

const DATASET_DIR = fileURLToPath(new URL('../../../eval-datasets/writing-profile/', import.meta.url));

export const GOLDEN_DATASET_VERSION = '1.0.0';
export const GOLDEN_DATASET_GENRES = ['modern-romance', 'mystery', 'eastern-fantasy', 'urban-workplace'] as const;
export const CASES_PER_GENRE = 10;

export interface GoldenBookInput {
  title: string;
  genre: string;
  platform: string;
  topic: string;
  coreSetting: string;
  totalChapters: number;
  volumeSize: number;
  wordsPerChapter: number;
}

export interface GoldenMemory {
  prevSummaries: string;
  volumeSummaries: string;
  characterStates: string;
  recentEndings: string[];
}

export interface GoldenContext {
  bookInput: GoldenBookInput;
  writingProfile: WritingProfileSelection;
  canon: Record<string, unknown>;
  sampleChapter: string;
  memory: GoldenMemory;
}

interface RawCase {
  id: string;
  focus: string;
  chapterTask: string;
  profileOverrides?: Partial<WritingProfileSelection>;
  memoryOverrides?: Partial<GoldenMemory>;
  beat: ChapterBeat;
  expected: {
    rubricVersion: string;
    minScore: number;
    weights: Record<string, number>;
    required?: string[];
  };
}

interface RawDataset {
  datasetId: string;
  version: string;
  genre: { primary: string; subgenre: string; label: string };
  base: GoldenContext;
  cases: RawCase[];
}

export interface GoldenCase {
  /** 全局唯一：{datasetId}/{caseId} */
  id: string;
  datasetId: string;
  datasetVersion: string;
  genre: string;
  subgenre: string;
  genreLabel: string;
  focus: string;
  bookInput: GoldenBookInput;
  writingProfile: WritingProfile;
  canon: Record<string, unknown>;
  sampleChapter: string;
  memory: GoldenMemory;
  chapterTask: string;
  beat: ChapterBeat;
  expected: RawCase['expected'];
}

export interface GoldenDataset {
  datasetId: string;
  version: string;
  genre: { primary: string; subgenre: string; label: string };
  base: GoldenContext;
  cases: GoldenCase[];
}

let cache: GoldenDataset[] | null = null;

function parseDataset(file: string, raw: string): GoldenDataset {
  const data = JSON.parse(raw) as RawDataset;
  if (!data?.datasetId || !data.genre || !data.base || !Array.isArray(data.cases)) {
    throw new Error(`黄金测试集格式错误：${file}`);
  }
  if (data.cases.length !== CASES_PER_GENRE) {
    throw new Error(`黄金测试集 ${data.datasetId} 应包含 ${CASES_PER_GENRE} 个案例，实际 ${data.cases.length}`);
  }
  const seen = new Set<string>();
  const cases: GoldenCase[] = data.cases.map((item) => {
    if (!item.id || seen.has(item.id)) throw new Error(`黄金测试集 ${data.datasetId} 存在空/重复案例 id：${item.id}`);
    seen.add(item.id);
    if (!item.beat || typeof item.beat.task !== 'string') throw new Error(`案例 ${item.id} 缺少合法 beat`);
    if (!item.expected?.weights) throw new Error(`案例 ${item.id} 缺少 expected.weights`);
    const selection: WritingProfileSelection = {
      ...data.base.writingProfile,
      ...(item.profileOverrides ?? {}),
      platform: data.base.writingProfile.platform,
      source: 'recommended',
    };
    const profile = resolveWritingProfile({
      genre: data.base.bookInput.genre,
      topic: data.base.bookInput.topic,
      platform: data.base.bookInput.platform,
      selection,
    });
    const check = validateWritingProfile(profile);
    if (!check.ok) throw new Error(`案例 ${item.id} 画像不合法：${check.issues.join('；')}`);
    return {
      id: `${data.datasetId}/${item.id}`,
      datasetId: data.datasetId,
      datasetVersion: data.version,
      genre: data.genre.primary,
      subgenre: data.genre.subgenre,
      genreLabel: data.genre.label,
      focus: item.focus,
      bookInput: data.base.bookInput,
      writingProfile: profile,
      canon: data.base.canon,
      sampleChapter: data.base.sampleChapter,
      memory: { ...data.base.memory, ...(item.memoryOverrides ?? {}) },
      chapterTask: item.chapterTask,
      beat: item.beat,
      expected: item.expected,
    };
  });
  return {
    datasetId: data.datasetId,
    version: data.version,
    genre: data.genre,
    base: data.base,
    cases,
  };
}

/** 读取并校验全部题材测试集；失败直接抛错，避免用空数据集“假通过”。 */
export function loadGoldenDatasets(): GoldenDataset[] {
  if (cache) return cache;
  let files: string[];
  try {
    files = readdirSync(DATASET_DIR).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    throw new Error(`无法读取黄金测试集目录 ${DATASET_DIR}：${(error as Error).message}`);
  }
  if (!files.length) throw new Error('黄金测试集目录为空');
  const datasets = files.map((file) => parseDataset(file, readFileSync(join(DATASET_DIR, file), 'utf8')));
  const ids = new Set(datasets.map((item) => item.datasetId));
  if (ids.size !== datasets.length) throw new Error('黄金测试集 datasetId 重复');
  cache = datasets;
  logger.info('golden_dataset_loaded', { datasets: datasets.length, cases: datasets.reduce((sum, item) => sum + item.cases.length, 0) });
  return datasets;
}

export function listGoldenCases(): GoldenCase[] {
  return loadGoldenDatasets().flatMap((dataset) => dataset.cases);
}

export function getGoldenCase(id: string): GoldenCase | undefined {
  return listGoldenCases().find((item) => item.id === id);
}

export function goldenDatasetSummary(): {
  version: string;
  datasets: Array<{ datasetId: string; genre: string; label: string; cases: number }>;
  totalCases: number;
} {
  const datasets = loadGoldenDatasets();
  return {
    version: GOLDEN_DATASET_VERSION,
    datasets: datasets.map((item) => ({
      datasetId: item.datasetId,
      genre: item.genre.primary,
      label: item.genre.label,
      cases: item.cases.length,
    })),
    totalCases: datasets.reduce((sum, item) => sum + item.cases.length, 0),
  };
}

/** 测试用：清空缓存，便于临时改动目录/数据后重新加载。 */
export function __resetGoldenDatasetCache(): void {
  cache = null;
}
