// 浏览器端到端校验（npm run browser:check）：
// 启动 vite preview → 系统 Chrome（WebGL2）打开应用 →
// 1) 应用内解析自检  2) 真实 Web Worker 跑 2000² 反推并读往返指标
// 3) WebGL2 浮点调试通道的 GPU 内壁落点 vs CPU/解析口径 ≤ 0.1mm
// 4) 四个页面截图、FPS、控制台错误收集。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'browser-out');
mkdirSync(outDir, { recursive: true });
const PORT = 4173;
const URL = `http://127.0.0.1:${PORT}/`;

// 确保 dist 是最新构建（校验对象是生产包 + 独立 Worker）
const build = spawnSync('npm', ['run', 'build'], {
  cwd: root, stdio: 'inherit', shell: true,
});
if (build.status !== 0) {
  console.error('构建失败，终止浏览器校验');
  process.exit(build.status ?? 1);
}

const report = { checks: [], consoleErrors: [], pageErrors: [], screenshots: [] };
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail: detail ?? null });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

async function waitForServer(proc, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (proc.exitCode !== null) throw new Error(`preview 进程提前退出 code=${proc.exitCode}`);
    try {
      const r = await fetch(URL, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('preview 服务器等待超时');
}

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--host', '127.0.0.1'], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[preview] ${d}`));

let browser;
try {
  await waitForServer(server);

  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const launchOpts = {
    headless: true,
    args: ['--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
  };
  if (process.env.GPU === 'swift') {
    launchOpts.args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }
  if (existsSync(chromePath)) launchOpts.executablePath = chromePath;
  else launchOpts.channel = 'chrome';

  browser = await chromium.launch(launchOpts);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('console', (msg) => {
    if (msg.type() === 'error') report.consoleErrors.push(msg.text().slice(0, 500));
  });
  page.on('pageerror', (err) => report.pageErrors.push(`${err.message}\n${err.stack ?? ''}`.slice(0, 800)));

  await page.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForFunction(() => !!window.__snuff, { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(outDir, '01-design.png') });
  report.screenshots.push('01-design.png');

  // 1) 应用内解析自检
  await page.evaluate(() => window.__snuff.runSelfCheck());
  await page.waitForTimeout(300);
  const selfCheck = await page.evaluate(() => window.__snuff.app.state.selfCheck);
  check('应用内解析自检 pass', selfCheck?.pass === true, {
    cylinderMaxErrMm: selfCheck?.cylinderMaxErrMm, sphereMaxErrMm: selfCheck?.sphereMaxErrMm,
    cMismatch: selfCheck?.cylinderTirMismatch, sMismatch: selfCheck?.sphereTirMismatch,
  });
  check('圆柱解析误差 < 0.1mm', (selfCheck?.cylinderMaxErrMm ?? 99) < 0.1);
  check('球解析误差 < 0.1mm', (selfCheck?.sphereMaxErrMm ?? 99) < 0.1);

  // 2) 画稿放置页截图
  await page.evaluate(() => window.__snuff.app.navigate('place'));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(outDir, '02-place.png') });
  report.screenshots.push('02-place.png');

  // 3) 真实 Worker 跑 2000² 反推（默认内置山水稿 + 默认圆柱瓶型）
  const reverse = await page.evaluate(async () => {
    const job = await window.__snuff.runReverse(2000);
    return {
      totalMs: job.stats.totalMs,
      gridMs: job.stats.gridMs, warpMs: job.stats.warpMs,
      meanPixelDiff: job.stats.roundtrip?.meanPixelDiff ?? null,
      compared: job.stats.roundtrip?.comparedPixels ?? 0,
      tirFraction: job.stats.tirFraction,
      mappedFraction: job.stats.mappedFraction,
      compression: job.stats.compressionRatio,
      width: job.width, height: job.height,
    };
  }, { timeout: 60000 });
  check('Worker 2000² 反推 < 3000ms', reverse.totalMs < 3000, reverse);
  check('往返平均像素差 < 1', (reverse.meanPixelDiff ?? 99) < 1, reverse.meanPixelDiff);
  check('TIR 区域已标出（占比>1%）', reverse.tirFraction > 0.01, reverse.tirFraction);
  check('映射覆盖率合理（>10%）', reverse.mappedFraction > 0.1, reverse.mappedFraction);

  // 反推页截图（含图表、蒙版、对照图自动生成）
  await page.evaluate(() => window.__snuff.app.navigate('reverse'));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(outDir, '03-reverse.png'), fullPage: true });
  report.screenshots.push('03-reverse.png');

  // 4) 预览页：WebGL2 初始化 + 上传 2000 图表
  await page.evaluate(() => window.__snuff.app.navigate('preview'));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(outDir, '04-preview.png') });
  report.screenshots.push('04-preview.png');

  const glOk = await page.evaluate(() => {
    const c = document.querySelector('canvas.gl');
    return !!(c && c.getContext('webgl2'));
  });
  check('预览画布获取 WebGL2 上下文', glOk);

  // GPU 落点 vs CPU/解析口径
  const parity = await page.evaluate(() => window.__snuff.debugHitParity(320, 240), { timeout: 30000 });
  check('WebGL2 落点 vs CPU 追踪 ≤ 0.1mm', parity.maxErrMm < 0.1, parity);
  check('GPU/CPU TIR 标志一致', parity.tirMismatch === 0, parity);
  check('GPU 对照像素数充足', parity.checked > 1000, parity.checked);

  // 转动后截图（连续性/着色）
  await page.evaluate(() => window.__snuff.app.renderer?.setView({ yaw: 1.15, pitch: 0.12 }));
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(outDir, '05-preview-rotated.png') });
  report.screenshots.push('05-preview-rotated.png');

  // 鼠标拖拽交互
  const stage = await page.$('.preview-stage');
  if (stage) {
    const box = await stage.boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.45, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(outDir, '06-preview-drag.png') });
      report.screenshots.push('06-preview-drag.png');
      check('拖拽旋转无页面错误', report.pageErrors.length === 0);
    }
  }

  // FPS（软件渲染环境仅记录，不作硬阈值；真机应 ≥60）
  await page.evaluate(() => window.__snuff.app.renderer?.setView({ yaw: 0, pitch: 0 }));
  await page.waitForTimeout(2500);
  report.fps = await page.evaluate(() => window.__snuff.getFps());
  console.log(`[info] 实测 FPS（当前浏览器环境）= ${report.fps?.toFixed(1)}`);

  // 切到设计页改参数，确认无报错且剖面重绘
  await page.evaluate(() => { window.__snuff.app.navigate('design'); window.__snuff.app.setParams({ wallT: 4.5, ior: 1.7 }); });
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(outDir, '07-design-thick.png') });
  report.screenshots.push('07-design-thick.png');

  check('控制台无 error 级别日志', report.consoleErrors.length === 0, report.consoleErrors.slice(0, 5));
  check('无未捕获页面异常', report.pageErrors.length === 0, report.pageErrors.slice(0, 3));

  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  const failed = report.checks.filter((c) => !c.ok);
  console.log(`\n浏览器校验完成：${report.checks.length - failed.length}/${report.checks.length} 项通过；截图在 browser-out/`);
  if (failed.length) {
    console.error('失败项：', failed.map((f) => f.name));
    process.exitCode = 1;
  }
} catch (e) {
  console.error('浏览器校验脚本异常：', e);
  report.fatal = String(e && e.stack ? e.stack : e);
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  setTimeout(() => process.exit(process.exitCode ?? 0), 500);
}
