/**
 * 提示词段运维 CLI（P0）。
 *
 *   npm run prompt -- list
 *   npm run prompt -- show   --key canon.skeleton [--version 2]
 *   npm run prompt -- diff   --key canon.skeleton --from 1 [--to 2]
 *   npm run prompt -- set    --key canon.skeleton --file new.txt [--note "说明"] --actor ops --apply
 *   npm run prompt -- rollback --key canon.skeleton --to 1 --actor ops --apply
 *   npm run prompt -- verify
 *
 * 安全约定：
 *   - 默认 **dry-run**，必须显式 `--apply` 才写库（与 compliance-purge 一致）
 *   - 写入前强制内容过审（S4）与结构校验（白名单/占位符/长度，S3）
 *   - 不提供 HTTP 管理端点：提示词是核心资产，不为此扩大攻击面（S5）
 *
 * 为什么用 tsx（.ts）而不是 .mjs：需要复用 crypto.ts 的信封加密与 engine 的占位符校验。
 * 在脚本里重写一份加密逻辑属于安全债，宁可让脚本跑在 tsx 上。
 */
import { readFileSync } from 'node:fs';
import { config } from '../apps/api/src/config';
import { assertContentAllowed } from '../apps/api/src/moderation';
import {
  activateSegment, auditSegmentChange, isOverridable, listSegments,
  saveSegment, segmentBody, segmentDefault, segmentKeys, verifySegments,
} from '../apps/api/src/prompt-store';

const OPS_ACTOR = 'system:ops';

interface Args {
  command: string;
  key?: string;
  version?: number;
  from?: number;
  to?: number;
  file?: string;
  note?: string;
  actor?: string;
  apply: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { command: argv[0] ?? 'help', apply: false };
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    switch (token) {
      case '--key': args.key = next; index += 1; break;
      case '--version': args.version = Number(next); index += 1; break;
      case '--from': args.from = Number(next); index += 1; break;
      case '--to': args.to = Number(next); index += 1; break;
      case '--file': args.file = next; index += 1; break;
      case '--note': args.note = next; index += 1; break;
      case '--actor': args.actor = next; index += 1; break;
      case '--apply': args.apply = true; break;
      default: break;
    }
  }
  return args;
}

const short = (hash: string) => hash.slice(0, 12);
const line = (text = '') => process.stdout.write(`${text}\n`);

function requireKey(args: Args): string {
  if (!args.key) throw new Error('缺少 --key');
  if (!isOverridable(args.key)) {
    throw new Error(`提示词段 ${args.key} 不在可覆盖白名单内。可用：${segmentKeys().join('、')}`);
  }
  return args.key;
}

/** 极简行级 diff：去掉公共前后缀后，直接展示"旧"与"新"的差异块（不引入依赖）。 */
function renderDiff(fromText: string, toText: string): string {
  if (fromText === toText) return '（两个版本内容相同）';
  const fromLines = fromText.split('\n');
  const toLines = toText.split('\n');
  let head = 0;
  while (head < fromLines.length && head < toLines.length && fromLines[head] === toLines[head]) head += 1;
  let tail = 0;
  while (
    tail < fromLines.length - head
    && tail < toLines.length - head
    && fromLines[fromLines.length - 1 - tail] === toLines[toLines.length - 1 - tail]
  ) tail += 1;

  const out: string[] = [`  公共前缀 ${head} 行，公共后缀 ${tail} 行`];
  for (const text of fromLines.slice(head, fromLines.length - tail)) out.push(`  - ${text}`);
  for (const text of toLines.slice(head, toLines.length - tail)) out.push(`  + ${text}`);
  return out.join('\n');
}

function printActive(args: Args): void {
  const key = requireKey(args);
  const version = args.version ?? listSegments().find((item) => item.key === key && item.isActive)?.version;
  if (!version) {
    line(`[${key}] 没有覆盖，生成时使用代码默认值（${segmentDefault(key).length} 字符）`);
    return;
  }
  const active = listSegments().find((item) => item.key === key && item.isActive)?.version;
  line(`[${key}] v${version}${version === active ? '（当前激活）' : '（历史版本）'}`);
  line('─'.repeat(60));
  line(segmentBody(key, version));
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const actor = args.actor ?? OPS_ACTOR;
  line(`数据库：${config.dbPath}`);

  switch (args.command) {
    case 'keys': {
      for (const key of segmentKeys()) {
        const active = listSegments().find((item) => item.key === key && item.isActive);
        line(`${key.padEnd(24)} ${active ? `覆盖 v${active.version}（${active.chars} 字符）` : `代码默认（${segmentDefault(key).length} 字符）`}`);
      }
      return 0;
    }

    case 'list': {
      const rows = listSegments();
      if (!rows.length) {
        line('没有任何覆盖：所有提示词段都在使用代码默认值（与改造前逐字一致）。');
        return 0;
      }
      line('key'.padEnd(24) + 'ver'.padEnd(6) + '激活'.padEnd(6) + '字符'.padEnd(8) + 'sha256'.padEnd(14) + 'actor'.padEnd(12) + 'note');
      for (const row of rows) {
        line(
          row.key.padEnd(24) + String(row.version).padEnd(6) + (row.isActive ? '是' : '').padEnd(6)
          + String(row.chars).padEnd(8) + short(row.bodySha256).padEnd(14) + row.actor.padEnd(12) + row.note,
        );
      }
      return 0;
    }

    case 'show': {
      printActive(args);
      return 0;
    }

    case 'diff': {
      const key = requireKey(args);
      // 注意用 === undefined 判断：--from 0 表示"与代码默认值对比"，是合法取值
      if (args.from === undefined) throw new Error('缺少 --from（0 表示代码默认值）');
      const activeVersion = listSegments().find((item) => item.key === key && item.isActive)?.version;
      const toVersion = args.to ?? activeVersion;
      const fromText = args.from === 0 ? segmentDefault(key) : segmentBody(key, args.from);
      const toText = toVersion ? segmentBody(key, toVersion) : segmentDefault(key);
      line(`[${key}] v${args.from === 0 ? '0(代码默认)' : args.from} → ${toVersion ? `v${toVersion}` : '代码默认'}`);
      line(renderDiff(fromText, toText));
      return 0;
    }

    case 'set': {
      const key = requireKey(args);
      if (!args.file) throw new Error('缺少 --file');
      const body = readFileSync(args.file, 'utf8');
      line(`[${key}] 待写入 ${body.length} 字符，来自 ${args.file}`);
      if (!args.apply) {
        line('dry-run：未写库。确认无误后加 --apply。');
        line('─'.repeat(60));
        line(body);
        return 0;
      }
      // S4：覆盖文本入库前必须过审
      const verdict = await assertContentAllowed({ text: body, scene: 'prompt_override', userId: OPS_ACTOR });
      line(`内容审核：${verdict.decision}（${verdict.provider}${verdict.degraded ? '，降级' : ''}）`);
      if (verdict.decision !== 'pass') {
        line('审核未通过，拒绝写入。');
        return 1;
      }
      const saved = saveSegment(key, body, { note: args.note ?? '', actor });
      auditSegmentChange(actor, 'saved', { key, version: saved.version, chars: body.length, sha256: saved.sha256, note: args.note ?? '' });
      line(`已写入并激活 [${key}] v${saved.version}，sha256=${short(saved.sha256)}`);
      line('生效时间：生成侧缓存 TTL 60 秒内，或重启后立即生效。');
      return 0;
    }

    case 'rollback': {
      const key = requireKey(args);
      if (!args.to) throw new Error('缺少 --to（目标版本号）');
      if (!args.apply) {
        line(`dry-run：将把 [${key}] 回滚到 v${args.to}。加 --apply 执行。`);
        return 0;
      }
      activateSegment(key, args.to, actor);
      auditSegmentChange(actor, 'activated', { key, version: args.to });
      line(`已回滚 [${key}] → v${args.to}`);
      return 0;
    }

    case 'verify': {
      const results = verifySegments(actor);
      if (!results.length) {
        line('没有覆盖需要校验：全部使用代码默认值。');
        return 0;
      }
      let failed = 0;
      for (const item of results) {
        if (!item.ok) failed += 1;
        line(`${item.ok ? 'OK  ' : '失败'} ${item.key} v${item.version}${item.ok ? '' : `：${item.issue}`}`);
      }
      line(failed ? `不通过 ${failed} 项——这些段会让生成任务失败（S2），请回滚或修复。` : '全部通过。');
      return failed ? 1 : 0;
    }

    default:
      line('用法：prompt <keys|list|show|diff|set|rollback|verify> [选项]');
      line('  keys                             列出可覆盖段与当前状态');
      line('  list                             列出所有已写入版本');
      line('  show   --key K [--version N]     打印某个版本明文（默认激活版本）');
      line('  diff   --key K --from N [--to M] 对比版本（--from 0 = 代码默认）');
      line('  set    --key K --file F [--note S] [--actor A] --apply');
      line('  rollback --key K --to N [--actor A] --apply');
      line('  verify                           校验全部版本可解密且占位符合法');
      return args.command === 'help' ? 0 : 1;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`错误：${(error as Error).message}\n`);
    process.exit(1);
  });