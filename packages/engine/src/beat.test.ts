import { describe, expect, it } from 'vitest';
import {
  beatPromptBlock,
  chapterPlanFromBeats,
  parseBeatSheet,
  repairBeatSheet,
  type ChapterBeat,
} from './beat';

function beat(overrides: Partial<ChapterBeat> = {}): ChapterBeat {
  return {
    task: '陈默在旧楼发现账本',
    relationship_change: { characters: ['陈默', '林小夏'], from: '互相试探', to: '第一次并肩' },
    conflict_level: 1,
    ending: { mode: 'action', note: '他把伞递给林小夏，自己淋雨走开' },
    hook: null,
    ...overrides,
  };
}

function sheet(items: ChapterBeat[], start = 1) {
  return Object.fromEntries(items.map((item, index) => [String(start + index), item]));
}

describe('结构化章节节拍', () => {
  it('合法整卷通过，并派生可读任务串', () => {
    const beats = sheet([
      beat({
        characters: ['陈默', '林小夏', '温柚'],
        clues: ['没盖章的合同', '旧实验楼钥匙'],
      }),
      beat({
        conflict_level: 2,
        ending: { mode: 'object', note: '温柚把没盖章的合同压在水杯下面' },
        hook: { intensity: 1, kind: 'information', note: '合同背面多出一行编号', tied_to: '林小夏与陈默第一次并肩' },
      }),
      beat({
        conflict_level: 4,
        ending: { mode: 'reveal', note: '林小夏把备份钥匙放到桌上' },
        hook: { intensity: 2, kind: 'threat', note: '楼下传来第二个人的脚步声', tied_to: '林小夏不再隐瞒' },
      }),
    ]);
    const result = parseBeatSheet(beats, 1, 3);
    expect(result.issues).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(Object.keys(result.beats)).toEqual(['1', '2', '3']);
    expect(chapterPlanFromBeats(result.beats)['1']).toContain('他把伞递给林小夏');
    expect(beatPromptBlock(result.beats['1'])).toContain('悬念：无');
  });

  it('可选人物/线索/场景格式不对时丢弃字段，不拖垮本章', () => {
    expect(parseBeatSheet(sheet([beat()]), 1, 1).issues).toEqual([]);
    const bad = beat({ characters: ['只有一个人'], clues: ['超过三十个字'.repeat(10)], scenes: ['场景'.repeat(30)] });
    const parsed = parseBeatSheet(sheet([bad]), 1, 1);
    expect(parsed.hardIssues).toEqual([]);
    expect(parsed.issues).toEqual([]);
    expect(parsed.beats['1'].characters).toBeUndefined();
    expect(parsed.beats['1'].clues).toBeUndefined();
    expect(parsed.beats['1'].scenes).toBeUndefined();
  });

  it('缺章、字符串任务、缺关系变化都会被拒绝', () => {
    expect(parseBeatSheet({ '1': beat() }, 1, 3).missing).toEqual([2, 3]);
    expect(parseBeatSheet({ '1': '第一章任务' }, 1, 1).issues[0]).toContain('缺少结构化节拍');

    const noRelation = beat({ relationship_change: { characters: [], from: '', to: '' } });
    expect(parseBeatSheet(sheet([noRelation]), 1, 1).issues.join('；')).toContain('关系变化');
  });

  it('问题式结尾、连续同一种结尾、强钩子过多都会被拒绝', () => {
    const question = beat({ ending: { mode: 'quiet', note: '他问：谁在外面？' } });
    expect(parseBeatSheet(sheet([question]), 1, 1).issues.join('；')).toContain('不允许疑问句');

    const same = sheet([beat(), beat({ ending: { mode: 'action', note: '她把门轻轻带上' } })]);
    expect(parseBeatSheet(same, 1, 2).issues.join('；')).toContain('结尾方式连续相同');

    const strongPair = sheet([
      beat({
        conflict_level: 3,
        ending: { mode: 'object', note: '桌上多了一把钥匙' },
        hook: { intensity: 2, kind: 'information', note: '钥匙不是她的', tied_to: '陈默' },
      }),
      beat({
        conflict_level: 4,
        ending: { mode: 'reveal', note: '门外站着一个陌生人' },
        hook: { intensity: 2, kind: 'threat', note: '陌生人叫出他的名字', tied_to: '林小夏' },
      }),
    ]);
    expect(parseBeatSheet(strongPair, 1, 2).issues.join('；')).toContain('不能');
  });

  it('强钩子必须绑定本章人物、强度匹配冲突等级', () => {
    const mismatch = beat({
      conflict_level: 1,
      ending: { mode: 'reveal', note: '手机屏幕亮了一下' },
      hook: { intensity: 2, kind: 'information', note: '陌生号码发来照片', tied_to: '另一个人' },
    });
    const issues = parseBeatSheet(sheet([mismatch]), 1, 1).issues.join('；');
    expect(issues).toContain('conflict_level ≥ 3');
    expect(issues).toContain('没有绑定');
  });

  it('分布问题归为 soft，修复后强钩子降级且结尾方式轮换', () => {
    const hooked = beat({
      conflict_level: 1,
      ending: { mode: 'action', note: '他把门轻轻带上' },
      hook: { intensity: 2, kind: 'threat', note: '门外有人', tied_to: '另一个人' },
    });
    const sameEnding = beat({
      conflict_level: 2,
      ending: { mode: 'action', note: '她把钥匙放在桌上' },
      hook: null,
    });
    const parsed = parseBeatSheet(sheet([hooked, sameEnding]), 1, 2);
    expect(parsed.hardIssues).toEqual([]);
    expect(parsed.softIssues.length).toBeGreaterThan(0);

    const repaired = repairBeatSheet(parsed.beats, 1, 2);
    expect(repaired['1'].hook).toBeNull();
    expect(repaired['1'].ending.mode).not.toBe(repaired['2'].ending.mode);
  });
});
