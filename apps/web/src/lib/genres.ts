/**
 * 题材预设：新建页下拉选项。
 *
 * value 直接是写进 `books.genre` 的中文题材本身，不是英文 slug ——
 * 它会原样进入生成提示词的【类型】字段（packages/engine/src/prompts.ts），
 * 所以不能拿 id 落库。服务端仍只校验 1–24 字符的自由文本，
 * 因此存量书里的其它题材值不受影响：新建页会把当前值插到选项最前，
 * 并保留「自定义」入口。
 */
export const CUSTOM_GENRE = '__custom__';

export type GenreEngine = 'realistic' | 'speculative' | 'system';

export interface GenreOption {
  value: string;
  hint: string;
  engine?: GenreEngine;
}

export const GENRES: GenreOption[] = [
  { value: '都市校园·系统流', hint: '番茄主流 · 开局金手指 · 打脸节奏', engine: 'system' },
  { value: '都市异能', hint: '现实底色 + 隐藏规则', engine: 'speculative' },
  { value: '都市世情', hint: '贴近现实 · 情绪浓度', engine: 'realistic' },
  { value: '年代·奋斗', hint: '时代红利 · 家长里短', engine: 'realistic' },
  { value: '玄幻·升级流', hint: '体系清晰 · 越阶战斗', engine: 'speculative' },
  { value: '仙侠·修真', hint: '道心与代价 · 长线铺垫', engine: 'speculative' },
  { value: '历史·权谋', hint: '势力博弈 · 步步为营', engine: 'realistic' },
  { value: '科幻·末世', hint: '生存压力 · 资源稀缺', engine: 'speculative' },
  { value: '悬疑·推理', hint: '线索公平 · 反打留钩', engine: 'realistic' },
  { value: '无限流·副本', hint: '规则怪谈 · 副本过关', engine: 'speculative' },
  { value: '游戏·竞技', hint: '赛制升级 · 团队配合', engine: 'speculative' },
  { value: '女频·甜宠', hint: '情绪拉扯 · CP 线', engine: 'realistic' },
  { value: '女频·宅斗', hint: '内宅关系 · 层层反击', engine: 'realistic' },
  { value: '克苏鲁·诡秘', hint: '未知恐惧 · 理智代价', engine: 'speculative' },
];

export function genreHint(value: string): string {
  return GENRES.find((item) => item.value === value)?.hint ?? '自定义题材 · 会作为【类型】写进提示词';
}

export function genreEngineLabel(value: string): string | null {
  switch (GENRES.find((item) => item.value === value)?.engine) {
    case 'realistic': return '现实向 · 无系统';
    case 'speculative': return '幻想向 · 力量体系';
    case 'system': return '系统流 · 允许面板';
    default: return null;
  }
}

/** 不在预设里的题材（存量书或自定义输入）也要能在下拉里显示出来。 */
export function genreOptions(current: string): GenreOption[] {
  if (!current || GENRES.some((item) => item.value === current)) return GENRES;
  return [{ value: current, hint: '当前书本使用的题材' }, ...GENRES];
}