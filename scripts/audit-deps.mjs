#!/usr/bin/env node
/**
 * 依赖安全审计：解析 `npm audit --json`，标注每条漏洞落在运行时依赖还是构建期依赖，
 * 高危/严重未豁免时以非零码退出，用于本地与 CI 的防回退检查。
 *
 * 用法：
 *   node scripts/audit-deps.mjs             # critical/high 未豁免即失败
 *   node scripts/audit-deps.mjs --strict    # moderate 的运行时依赖也失败
 *   node scripts/audit-deps.mjs --json      # 输出机器可读结果
 *
 * 豁免：在 scripts/audit-allowlist.json 中登记，格式 [{ "name": "包名", "reason": "理由" }]
 * 注意：npm 的 JSON 输出可能带 UTF-8 BOM，必须先剥离再 JSON.parse。
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const argv = new Set(process.argv.slice(2));
const strict = argv.has('--strict');
const asJson = argv.has('--json');

const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

/** 读取 JSON 文件，自动剥离 BOM（Windows 下 PowerShell 重定向与 npm 输出都会带）。 */
function readJsonSafe(path) {
  const raw = readFileSync(path, 'utf8').replace(/^\uFEFF+/, '');
  return JSON.parse(raw);
}

/** 展开 workspaces 通配符，收集所有子包 package.json 路径。 */
function workspaceManifests() {
  const rootPkg = readJsonSafe(join(root, 'package.json'));
  const patterns = rootPkg.workspaces ?? [];
  const files = [join(root, 'package.json')];
  for (const pattern of patterns) {
    const base = pattern.replace(/\/\*$/, '');
    const dir = join(root, base);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifest = join(dir, entry.name, 'package.json');
      if (existsSync(manifest)) files.push(manifest);
    }
  }
  return files;
}

/** 收集全部「运行时依赖」包名：dependencies 会被打进产物或随服务启动加载。 */
function runtimeDependencySet(manifests) {
  const runtime = new Set();
  for (const file of manifests) {
    const pkg = readJsonSafe(file);
    for (const name of Object.keys(pkg.dependencies ?? {})) runtime.add(name);
  }
  return runtime;
}

function directDevSet(manifests) {
  const dev = new Set();
  for (const file of manifests) {
    const pkg = readJsonSafe(file);
    for (const name of Object.keys(pkg.devDependencies ?? {})) dev.add(name);
  }
  return dev;
}

function loadAllowlist() {
  const path = join(root, 'scripts', 'audit-allowlist.json');
  if (!existsSync(path)) return new Map();
  const entries = readJsonSafe(path);
  if (!Array.isArray(entries)) throw new Error('audit-allowlist.json 必须是数组');
  const map = new Map();
  for (const entry of entries) {
    if (!entry?.name || !entry?.reason) {
      throw new Error(`allowlist 条目缺少 name 或 reason: ${JSON.stringify(entry)}`);
    }
    map.set(entry.name, entry.reason);
  }
  return map;
}

function runNpmAudit() {
  let stdout = '';
  try {
    stdout = execSync('npm audit --json', {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    // 有漏洞时 npm 会以非 0 退出，但 stdout 仍是完整 JSON
    if (typeof error.stdout === 'string' && error.stdout.trim()) stdout = error.stdout;
    else throw new Error(`npm audit 执行失败：${error.message}`);
  }
  const cleaned = stdout.replace(/^\uFEFF+/, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) throw new Error(`npm audit 未返回 JSON：${cleaned.slice(0, 200)}`);
  return JSON.parse(cleaned.slice(start));
}

function viaText(via) {
  return (via ?? [])
    .map((item) => (typeof item === 'string' ? item : `${item.title}${item.range ? ` (${item.range})` : ''}`))
    .join('; ');
}

function fixText(fixAvailable) {
  if (fixAvailable === true) return '可自动修复';
  if (fixAvailable === false) return '无修复方案';
  if (fixAvailable && typeof fixAvailable === 'object') {
    return `${fixAvailable.name}@${fixAvailable.version}${fixAvailable.isSemVerMajor ? '（major）' : ''}`;
  }
  return '未知';
}

function main() {
  const manifests = workspaceManifests();
  const runtimeDeps = runtimeDependencySet(manifests);
  const devDeps = directDevSet(manifests);
  const allowlist = loadAllowlist();

  const report = runNpmAudit();
  if (report.error) throw new Error(`npm audit 返回错误：${report.error.summary ?? report.error.code}`);

  const entries = Object.entries(report.vulnerabilities ?? {})
    .map(([name, vuln]) => {
      const inRuntime = runtimeDeps.has(name);
      const viaRuntime = (vuln.effects ?? []).some((effect) => runtimeDeps.has(effect));
      return {
        name,
        severity: vuln.severity ?? 'unknown',
        range: vuln.range ?? '',
        runtime: inRuntime || viaRuntime,
        direct: runtimeDeps.has(name) || devDeps.has(name),
        via: viaText(vuln.via),
        fix: fixText(vuln.fixAvailable),
        allowed: allowlist.get(name) ?? null,
      };
    })
    .sort((a, b) => (SEVERITY_RANK[b.severity] ?? -1) - (SEVERITY_RANK[a.severity] ?? -1) || a.name.localeCompare(b.name));

  const totals = entries.reduce((acc, item) => {
    acc[item.severity] = (acc[item.severity] ?? 0) + 1;
    return acc;
  }, {});

  const blocking = entries.filter((item) => {
    if (item.allowed) return false;
    const rank = SEVERITY_RANK[item.severity] ?? 0;
    if (rank >= SEVERITY_RANK.high) return true;
    if (strict && item.runtime && rank >= SEVERITY_RANK.moderate) return true;
    return false;
  });

  if (asJson) {
    console.log(JSON.stringify({ totals, blocking: blocking.map((i) => i.name), entries }, null, 2));
  } else {
    console.log(`依赖审计：共 ${entries.length} 条（critical ${totals.critical ?? 0} / high ${totals.high ?? 0} / moderate ${totals.moderate ?? 0} / low ${totals.low ?? 0}）`);
    if (entries.length === 0) console.log('未发现漏洞。');
    for (const item of entries) {
      const scope = item.runtime ? '运行时' : '构建期';
      const cell = item.direct ? '直接' : '传递';
      const mark = item.allowed ? `已豁免：${item.allowed}` : '';
      console.log(`- ${item.name} | ${item.severity} | ${scope}/${cell} | 影响 ${item.range} | 修复 ${item.fix}${mark ? ` | ${mark}` : ''}`);
    }
    if (blocking.length > 0) {
      console.log(`\n存在 ${blocking.length} 条未豁免的高危及以上漏洞：${blocking.map((i) => i.name).join(', ')}`);
      console.log('处理方式：升级依赖，或在 scripts/audit-allowlist.json 中登记理由后豁免。');
    } else {
      console.log('\n无未豁免的高危漏洞。');
    }
  }

  process.exitCode = blocking.length > 0 ? 1 : 0;
}

try {
  main();
} catch (error) {
  console.error(`[audit-deps] ${error.message}`);
  process.exitCode = 2;
}
