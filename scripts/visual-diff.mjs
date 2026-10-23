/**
 * 视觉回归比对：把 shots/baseline/ 与 shots/ 下的同名截图逐张做像素比对。
 *
 * 用法：
 *   node scripts/visual-diff.mjs                  # 默认阈值 0.3%
 *   node scripts/visual-diff.mjs --threshold 1    # 允许 1% 差异
 *   node scripts/visual-diff.mjs --write-diff     # 额外输出差异图到 shots/diff/
 *
 * 实现说明：不引入新依赖，借助 Playwright 打开空白页，用 canvas 做像素比对。
 * 单像素任一通道差值超过 SENSITIVITY 才算“变化”，避免抗锯齿噪声误报。
 */
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const SENSITIVITY = 12;
const baselineDir = 'shots/baseline';
const currentDir = 'shots';
const diffDir = 'shots/diff';

const argv = process.argv.slice(2);
const thresholdIndex = argv.indexOf('--threshold');
const threshold = thresholdIndex >= 0 ? Number(argv[thresholdIndex + 1]) : 0.3;
const writeDiff = argv.includes('--write-diff');

if (!existsSync(baselineDir)) {
  console.error(`缺少基线目录 ${baselineDir}，请先执行：node scripts/shots.mjs --baseline`);
  process.exit(2);
}

const baselineFiles = readdirSync(baselineDir).filter((file) => file.endsWith('.png')).sort();
if (baselineFiles.length === 0) {
  console.error(`${baselineDir} 中没有 PNG 基线图`);
  process.exit(2);
}

if (writeDiff) mkdirSync(diffDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.goto('about:blank');

let failed = 0;
const rows = [];

for (const file of baselineFiles) {
  const currentPath = `${currentDir}/${file}`;
  if (!existsSync(currentPath)) {
    rows.push({ file, status: '缺少当前图', ratio: null });
    failed += 1;
    continue;
  }

  const baseline = readFileSync(`${baselineDir}/${file}`).toString('base64');
  const current = readFileSync(currentPath).toString('base64');

  const result = await page.evaluate(
    async ({ baselineB64, currentB64, sensitivity }) => {
      const load = async (b64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        return bitmap;
      };
      const a = await load(baselineB64);
      const b = await load(currentB64);
      if (a.width !== b.width || a.height !== b.height) {
        return { sizeMismatch: true, a: [a.width, a.height], b: [b.width, b.height] };
      }
      const canvasA = new OffscreenCanvas(a.width, a.height);
      const canvasB = new OffscreenCanvas(b.width, b.height);
      const ctxA = canvasA.getContext('2d');
      const ctxB = canvasB.getContext('2d');
      ctxA.drawImage(a, 0, 0);
      ctxB.drawImage(b, 0, 0);
      const dataA = ctxA.getImageData(0, 0, a.width, a.height).data;
      const dataB = ctxB.getImageData(0, 0, b.width, b.height).data;

      let changed = 0;
      const diffCanvas = new OffscreenCanvas(a.width, a.height);
      const diffCtx = diffCanvas.getContext('2d');
      const diffImage = diffCtx.createImageData(a.width, a.height);
      for (let index = 0; index < dataA.length; index += 4) {
        const delta =
          Math.abs(dataA[index] - dataB[index]) +
          Math.abs(dataA[index + 1] - dataB[index + 1]) +
          Math.abs(dataA[index + 2] - dataB[index + 2]);
        if (delta > sensitivity) {
          changed += 1;
          diffImage.data[index] = 255;
          diffImage.data[index + 1] = 0;
          diffImage.data[index + 2] = 0;
          diffImage.data[index + 3] = 255;
        } else {
          diffImage.data[index] = dataA[index];
          diffImage.data[index + 1] = dataA[index + 1];
          diffImage.data[index + 2] = dataA[index + 2];
          diffImage.data[index + 3] = 40;
        }
      }
      diffCtx.putImageData(diffImage, 0, 0);
      const blob = await diffCanvas.convertToBlob({ type: 'image/png' });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // 分块转换，直接展开大数组会触发 Maximum call stack size exceeded
      let binary = '';
      const chunk = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunk));
      }
      const base64 = btoa(binary);
      return { sizeMismatch: false, ratio: changed / (a.width * a.height), diffPng: base64 };
    },
    { baselineB64: baseline, currentB64: current, sensitivity: SENSITIVITY },
  );

  if (result.sizeMismatch) {
    rows.push({ file, status: `尺寸不一致 ${result.a} → ${result.b}`, ratio: null });
    failed += 1;
    continue;
  }

  const ratio = result.ratio * 100;
  const ok = ratio <= threshold;
  if (!ok) failed += 1;
  rows.push({ file, status: ok ? '通过' : '超出阈值', ratio });
  if (writeDiff && !ok) writeFileSync(`${diffDir}/${file}`, Buffer.from(result.diffPng, 'base64'));
}

await browser.close();

console.log(`视觉回归：${rows.length} 张，阈值 ${threshold}%，敏感度 ${SENSITIVITY}`);
for (const row of rows) {
  const ratio = row.ratio === null ? '-' : `${row.ratio.toFixed(3)}%`;
  console.log(`- ${row.file.padEnd(22)} ${row.status} ${ratio}`);
}
console.log(`\n${rows.length - failed}/${rows.length} 通过`);
if (failed > 0 && writeDiff) console.log(`差异图已写入 ${diffDir}/`);

process.exitCode = failed > 0 ? 1 : 0;
