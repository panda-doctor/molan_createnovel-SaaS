/**
 * 演示数据种子：建一个可登录的账号 + 一本已产出 5 章的样书（含 1 章 needs_review）。
 * 幂等：已存在 demo 账号则直接退出。
 */
import { aggregateMetrics, analyzeProse, runQc } from '@novel/engine';
import { exec, now, one, uid } from './db';
import { hashPassword } from './crypto';
import { composeChapter, mockCanon, mockReview } from './mock';
import { castFromCanon } from './mock-cast';

const EMAIL = 'demo@molan.app';
const PASSWORD = 'demo1234';
const BOOK_TITLE = '济世积分：我的开挂次数只剩三次';
const TOPIC =
  '江海大学大二学生陈默觉醒济世积分系统：只有真实帮助他人脱离困境才能获得积分，兑换一次性奖励（单类上限三次），' +
  '积分不足可强制透支，但必须支付不可逆的现实代价。他在校园群像博弈中不断权衡利己与利人、救人与自保。';

const TASKS = [
  '以食堂冲突切入：陈默第一次看见系统面板，必须在三秒内决定是否介入',
  '温柚带着未盖章的合同求助，陈默发现保证金流向私人账户',
  '楼下出现人力公司的面包车，跟踪者开始施压，主角第一次付出代价',
  '匿名警告与旧实验楼的约定，陈默决定留下证据而不是硬碰硬',
  '本卷最高冲突：旧实验楼对峙，关键证人失联，卷末悬念收束',
];

function main(): void {
  const exists = one<{ id: string }>('SELECT id FROM users WHERE email = ?', EMAIL);
  if (exists) {
    console.log(`种子已存在：${EMAIL} / ${PASSWORD}`);
    return;
  }

  const userId = uid();
  exec(
    "INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, 'creator', ?)",
    userId, EMAIL, '林舟', hashPassword(PASSWORD), now(),
  );

  const bookId = uid();
  const totalChapters = 60;
  const volumeSize = 5;
  const wordsPerChapter = 2200;
  const canon = mockCanon(TOPIC, '都市校园·系统流');
  // 样书正文的人名必须与它自己的 canon 一致
  const cast = castFromCanon(canon, TOPIC);
  const totalVolumes = Math.ceil(totalChapters / volumeSize);
  const volumes = {
    volumes: Array.from({ length: totalVolumes }, (_, i) => ({
      volume_index: i + 1,
      title: i === 0 ? '第一卷 暗流' : `第${i + 1}卷`,
      chapter_plan: i === 0
        ? Object.fromEntries(TASKS.map((task, index) => [String(index + 1), task]))
        : {},
    })),
  };

  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, canon_json, volumes_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?)`,
    bookId, userId, BOOK_TITLE, '都市校园·系统流', 'fanqie', TOPIC,
    '现代都市重点大学校园，无超自然力量；系统仅主角可见，能力有明确代价。',
    totalChapters, volumeSize, wordsPerChapter, JSON.stringify(canon), JSON.stringify(volumes), now(), now(),
  );

  const volumeId = uid();
  exec(
    'INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status) VALUES (?, ?, 1, ?, ?, ?, ?, ?)',
    volumeId, bookId, '第一卷 暗流', '从一次兼职骗局切入，建立主角的行动准则',
    '关键证人失联，旧实验楼地下室仍有电', JSON.stringify(Object.fromEntries(TASKS.map((t, i) => [String(i + 1), t]))), 'done',
  );

  for (let index = 1; index <= 5; index += 1) {
    let text = composeChapter(index, cast, '都市校园·系统流');
    if (index === 4) {
      // 故意保留一版"不合格"稿件，用于演示审稿与重写闭环
      text = `我站在走廊里，看着窗外的雨，仿佛一切都与我无关。${text}`.split(cast.hero.name).join('我')
        .replace(/。$/g, '。仿佛命运在低声呢喃。');
    }
    const qc = runQc(text);
    const metrics = analyzeProse(text);
    const pass = !qc.hard;
    const review = {
      ...mockReview(),
      verdict: pass ? 'pass' : 'rewrite',
      issues: pass
        ? mockReview().issues
        : [{ severity: 'P0', location: '开篇', problem: '叙述视角漂移：引号外出现第一人称', suggestion: '统一改为第三人称' }],
    };
    const chapterId = uid();
    exec(
      `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status,
        qc_json, review_json, metrics_json, rounds, human_edited, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      chapterId, bookId, 1, index, `第${index}章 ${['意外的账单', '未盖章的合同', '楼下的面包车', '别多管闲事', '旧实验楼'][index - 1]}`,
      text, qc.wordCount,
      `本章推进第${index}个调查节点：${cast.hero.name}与${cast.partner.name}在图书馆核对账本，逐步确认保证金流向私人账户，并首次遭遇来自校外的施压。`,
      pass ? 'generated' : 'needs_review',
      JSON.stringify(qc), JSON.stringify(review), JSON.stringify(metrics),
      pass ? (index === 3 ? 2 : 1) : 3, now(), now(),
    );
    exec(
      `INSERT INTO chapter_versions (id, chapter_id, version_no, source, content, word_count, note, created_at)
       VALUES (?, ?, 1, 'ai_demo', ?, ?, ?, ?)`,
      uid(), chapterId, text, qc.wordCount, pass ? 'AI 初稿 · 通过' : 'AI 初稿 · 触发重写上限', now(),
    );
  }

  const jobId = uid();
  exec(
    `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message, created_at, updated_at)
     VALUES (?, ?, ?, 'volume', 1, 'succeeded', 5, 5, 0, '完成', '本卷完成：5 章', ?, ?)`,
    jobId, userId, bookId, now(), now(),
  );

  exec(
    'INSERT INTO notifications (id, user_id, kind, title, body, read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    uid(), userId, 'job', '第一卷已完成', '5 章已生成，其中 1 章待复审（第 4 章·视角漂移）', now(),
  );

  const chapters = ['1', '2', '3', '4', '5'].map((index) => analyzeProse(composeChapter(Number(index), cast, '都市校园·系统流')));
  console.log('演示数据已写入：');
  console.log(`  登录：${EMAIL} / ${PASSWORD}`);
  console.log(`  书籍：${BOOK_TITLE}（60 章计划 / 12 卷 / 5 章每卷）`);
  console.log(`  指标基线：平均段长 ${aggregateMetrics(chapters).avgParagraphLength} 字`);
}

main();
