/**
 * 界面截图采集：登录后依次打开 7 个关键页面，产出可做视觉回归的基线图。
 *
 * 用法：
 *   node scripts/shots.mjs            # 输出到 shots/（当前态，供 visual-diff 比对）
 *   node scripts/shots.mjs --baseline # 输出到 shots/baseline/（修改样式前先跑一次）
 *   BASE_URL=https://... node scripts/shots.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:8787';
const useBaseline = process.argv.includes('--baseline');
const outDir = useBaseline ? 'shots/baseline' : 'shots';

mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text().slice(0, 200));
});
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message.slice(0, 200)}`));

const shot = async (name, fullPage = false) => {
  // animations: 'disabled' 让入场动画与无限循环动画停在终态，否则每次截图都会因帧差异误报
  await page.screenshot({ path: `${outDir}/${name}.png`, fullPage, animations: 'disabled' });
  console.log(`shot ${name}`);
};

await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await shot('01-landing');
await shot('01-landing-full', true);

// 移动端首页单独采一张：375×812 是验收口径里的最小视口，用于检查溢出与文字截断
await page.setViewportSize({ width: 375, height: 812 });
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await shot('01-landing-mobile');
await shot('01-landing-mobile-full', true);
await page.setViewportSize({ width: 1440, height: 900 });

await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await shot('02-login');
await page.fill('#email', 'demo@molan.app');
await page.fill('#password', 'demo1234');
await page.click('button[type=submit]');
await page.waitForURL('**/app', { timeout: 15000 });
await page.waitForTimeout(1200);
await shot('03-bookshelf');

await page.click('a[href^="/app/books/"]:not([href="/app/books/new"])');
await page.waitForTimeout(1200);
await shot('04-book');

const chapterLink = page.locator('a[href^="/app/chapters/"]').first();
if (await chapterLink.count()) {
  await chapterLink.click();
  await page.waitForTimeout(1500);
  await shot('05-workbench');
}

await page.goto(`${BASE}/app/books/new`, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await shot('06-newbook');

await page.goto(`${BASE}/app/settings`, { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await shot('07-settings');

// 登录页会先打一次 /api/me 拿到 401，属于预期；这里把 401 单列，其余错误视为异常
const noisy = errors.filter((text) => !text.includes('401'));
console.log(JSON.stringify({ outDir, errors: errors.slice(0, 10), unexpected: noisy.slice(0, 10) }, null, 2));
await browser.close();

if (noisy.length > 0) process.exitCode = 1;
