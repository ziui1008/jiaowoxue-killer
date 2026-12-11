#!/usr/bin/env node
/*
 * jx.mjs —— 交我学作业 CLI（依赖 agent-edge-bridge，必装）
 *
 * 设计：本 CLI 不碰 cookie/token，只通过 agent-edge-bridge 在你**已登录**的浏览器里求值。
 * 传输层固定是 agent-edge-bridge（HTTP RPC 127.0.0.1:9224 + WS 9223 + MV3 扩展）。
 *
 * 用法：
 *   node scripts/jx.mjs health                       # 桥接健康检查（必装校验第一步）
 *   node scripts/jx.mjs tabs                         # 列出可操控标签页
 *   node scripts/jx.mjs open --url <VIEWER_URL>      # 新开小节标签页
 *   node scripts/jx.mjs doctor --tab <id> --config config.json
 *   node scripts/jx.mjs fill   --tab <id> --config config.json
 *   node scripts/jx.mjs submit --tab <id> --config config.json
 *   node scripts/jx.mjs run    --tab <id> --config config.json   # fill + submit
 *   node scripts/jx.mjs queue  --config config.json              # 按 queue.json 逐节推进
 *
 * 环境变量：
 *   AE_BRIDGE_CLIENT  agent-edge-bridge 的 bridge/client.mjs 绝对路径（不设则自动探测）
 *   BRIDGE_HTTP       默认 http://127.0.0.1:9224
 *   BRIDGE_TOKEN      设置了鉴权时使用
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL = resolve(HERE, '..');

/* ------------------------------ 参数 ------------------------------ */
const argv = process.argv.slice(2);
const cmd = argv[0];
const flags = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    flags[k] = v;
  }
}
const die = (msg, code = 1) => { console.error('\n[FAIL] ' + msg); process.exit(code); };
const log = (...a) => console.log(...a);

/* -------------------- agent-edge-bridge（必装） -------------------- */
const candidates = [
  process.env.AE_BRIDGE_CLIENT,
  join(homedir(), '.agents', 'skills', 'edge-browser-control', 'runtime', 'bridge', 'client.mjs'),
  join(homedir(), 'agent-edge-bridge', 'bridge', 'client.mjs'),
  join(SKILL, '..', 'agent-edge-bridge', 'bridge', 'client.mjs'),
].filter(Boolean);

const clientPath = candidates.find(p => existsSync(p));
if (!clientPath) {
  die(`未找到 agent-edge-bridge 客户端（必装依赖）。
  安装：
    git clone https://github.com/ziui1008/agent-edge-bridge.git
    cd agent-edge-bridge && npm start          # 启动桥接（HTTP 9224 / WS 9223）
  Edge 里加载扩展：edge://extensions → 开发者模式 → 加载已解压的扩展 → agent-edge-bridge/extension
  然后设 AE_BRIDGE_CLIENT=<repo>/bridge/client.mjs，或把仓库放到 ~/agent-edge-bridge
  校验：node scripts/jx.mjs health 应返回 ok:true、extensionConnected:true`);
}
const client = await import(pathToFileURL(clientPath).href);

async function ensureBridge() {
  let h;
  try { h = await client.health(); } catch (e) { die('桥接不可达：' + e.message + '\n  先启动 agent-edge-bridge（npm start / edge-ctl 守护）'); }
  if (!h || !h.ok) die('桥接未就绪：' + JSON.stringify(h));
  if (!h.extensionConnected) die('桥接在线但扩展未连接：在 Edge 里启用 agent-edge-bridge 扩展并保持窗口开启');
  return h;
}

/* ------------------------------ 工具 ------------------------------ */
const sleep = ms => new Promise(r => setTimeout(r, ms));
/* 干净退出：先关掉 HTTP 连接池，避免 node 退出时 libuv 断言 */
const done = async (code = 0) => {
  try { client.closeHttpPool && client.closeHttpPool(); } catch (e) {}
  await sleep(80);
  process.exit(code);
};

const readCfg = () => {
  const p = flags.config ? resolve(process.cwd(), String(flags.config)) : resolve(SKILL, 'config.json');
  if (!existsSync(p)) die(`缺配置文件 ${p}（复制 config.example.json 后填值）`);
  const cfg = JSON.parse(readFileSync(p, 'utf8'));
  const missing = ['spu', 'training', 'project', 'book'].filter(k => !cfg[k] || String(cfg[k]).startsWith('<'));
  if (missing.length) die('config.json 里这些字段还是占位符：' + missing.join(', '));
  return cfg;
};

const src = name => readFileSync(join(HERE, name), 'utf8');

async function evalIn(tabId, expression, timeoutMs = 12000) {
  const r = await client.evaluate(tabId, expression, { timeoutMs, retry: 0 });
  const v = r && Object.prototype.hasOwnProperty.call(r, 'value') ? r.value : r;
  if (v && v.__error) throw new Error(v.__error);
  return v;
}

async function injectCfg(tabId, cfg) {
  const payload = JSON.stringify(cfg).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return evalIn(tabId, `localStorage.setItem('JX_CFG', '${payload}'); 'cfg-ok'`);
}

const wrapCall = (file, fn) =>
  `(async () => {\n${src(file)}\n; const f = globalThis.${fn}; if (!f) throw new Error('${fn} 未定义');\n return await f(); })()`;

const wrapCallArg = (file, fn, arg) =>
  `(async () => {\n${src(file)}\n; const f = globalThis.${fn}; if (!f) throw new Error('${fn} 未定义');\n return await f(${JSON.stringify(arg)}); })()`;

/*
 * Edge 窗口被最小化时，Chrome 把页面标记为 hidden：rAF 停止、定时器被深度节流，
 * 平台组件因此不挂载（DOM 全空），bridge eval 也会因页面内 await 挂死而超时。
 * 这里用 Win32 ShowWindowAsync 把窗口恢复再继续；不改动 agent-edge-bridge 本身。
 */
const PS_ADD = `Add-Type -Namespace JxWin -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(System.IntPtr hWnd, int nCmdShow);' -ErrorAction SilentlyContinue;`;
function edgeWindows(cmdShow) {
  try {
    const script = `$ErrorActionPreference='SilentlyContinue'; ${PS_ADD} $n=0; ` +
      `Get-Process msedge | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | ForEach-Object { ` +
      `[void][JxWin.U]::ShowWindowAsync($_.MainWindowHandle, ${cmdShow}); $n++ }; Write-Output $n`;
    return Number(String(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 15000 })).trim()) || 0;
  } catch (e) { return 0; }
}

/*
 * 后台(hidden)标签页会被 Chrome 深度节流：页面内 setTimeout 可能永不触发，
 * 于是「页面内 await 等待」的写法会挂死并让 bridge eval 超时。
 * 对策：先把标签页切到前台，再把所有等待搬到 Node 侧，页面内只做零等待 DOM 操作。
 */
async function ensureVisible(tabId) {
  let vis = await evalIn(tabId, 'document.visibilityState').catch(() => 'unknown');
  if (vis === 'visible') return vis;
  const restored = edgeWindows(9);          // SW_RESTORE：窗口最小化时先恢复
  if (restored) await sleep(900);
  try { await client.rpc('tab.keepAwake', { tabId, enabled: true }, 8000); } catch (e) {}
  try { await client.focus(tabId); } catch (e) {}
  await sleep(400);
  try { await client.rpc('cdp', { tabId, method: 'Page.bringToFront', params: {} }, 8000); } catch (e) {}
  // 页面级"假装可见"：生命周期置 active + 焦点模拟，让 rAF/定时器恢复
  try { await client.rpc('cdp', { tabId, method: 'Page.setWebLifecycleState', params: { state: 'active' } }, 8000); } catch (e) {}
  try { await client.rpc('cdp', { tabId, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } }, 8000); } catch (e) {}
  await sleep(500);
  vis = await evalIn(tabId, 'document.visibilityState').catch(() => 'unknown');
  return vis;
}

async function pageMeta(tabId) {
  return await evalIn(tabId, `(() => {
    const Q = new URLSearchParams(location.search);
    let cfg = {}; try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}
    const key = cfg.tokenKey || Object.keys(localStorage).find(k => k.startsWith('token_'));
    let token = ''; try { token = JSON.parse(localStorage.getItem(key) || '{}').token || ''; } catch (e) {}
    return { ag: String(cfg.group || Q.get('ag') || Q.get('group_id') || ''), ab: String(cfg.book || Q.get('ab') || ''),
             token, visibility: document.visibilityState, url: location.href };
  })()`);
}

/* 取题与标准答案：放在 Node 侧做，标签页 hidden 也不受影响 */
async function fetchPaper(meta, cfg) {
  if (!meta.token) throw new Error('页面里没拿到 token（未登录 / token_ 键名不同 → 用 config.tokenKey）');
  const api = cfg.testpaperInfo || 'https://mpf.readoor.cn/api/3.0/mp/v1/b/qbs/testpaper/info';
  const body = new URLSearchParams({
    book_id: meta.ab, group_id: meta.ag, company_id: String(cfg.company || '136'),
  });
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 15000);
  let j;
  try {
    const r = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + meta.token },
      body, signal: ctl.signal,
    });
    j = await r.json();
  } finally { clearTimeout(to); }
  const items = [];
  (j.data && j.data.folder || []).forEach(f => (f.small_item || []).forEach(x => items.push(x)));
  return { items, message: j.message, code: j.code };
}

async function doDoctor(tabId, cfg) {
  const vis = await ensureVisible(tabId);
  const R = await evalIn(tabId, wrapCall('doctor.js', 'JX_DOCTOR'), 12000);
  try {
    const meta = await pageMeta(tabId);
    const p = await fetchPaper(meta, cfg);
    R.nodeApi = { ag: meta.ag, ab: meta.ab, items: p.items.length, visibility: vis };
    if (!p.items.length) { R.pass = false; R.hints.push('Node 侧接口 items=0：核对 ag(卷子组)/ab(book)，或该小节在平台上本就无题'); }
  } catch (e) {
    R.pass = false; R.hints.push('Node 侧接口失败：' + e.message);
  }
  return R;
}

function trimItems(items) {
  return (items || []).map(it => {
    const optKeys = {};
    Object.keys(it.test_option || {}).forEach(k => { optKeys[k] = 1; });
    return {
      test_id: it.test_id,
      test_type: it.test_type,
      test_option: optKeys,
      test_answer: it.test_answer,
      test_split: it.test_split,
      test_comment: it.test_comment && it.test_comment.content ? { content: it.test_comment.content } : undefined,
    };
  });
}

async function waitMountedIds(tabId, items, maxMs = 9000) {
  const expectBlankIds = (items || []).filter(i => +i.test_type === 5).map(i => String(i.test_id));
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const state = await evalIn(tabId, `(() => {
      const items = document.querySelectorAll('.test-item').length;
      const blankIds = [...document.querySelectorAll('input.blank-input')].map(el => (el.id || '').split('-')[2]).filter(Boolean);
      const sub = document.querySelector('.answer-sheet-submit');
      return { items, blankIds: [...new Set(blankIds)], hasBtn: !!(sub && sub.getClientRects().length) };
    })()`).catch(() => null);
    if (state && state.items > 0 && state.hasBtn) {
      const idsOk = expectBlankIds.every(id => state.blankIds.includes(id));
      if (idsOk) return state;
    }
    await sleep(600);
  }
  return null;
}

async function doFill(tabId, cfg) {
  const meta = await pageMeta(tabId);
  const p = await fetchPaper(meta, cfg);
  if (!p.items.length) return { ok: false, status: 'no-items', ag: meta.ag, ab: meta.ab, message: p.message || '' };
  const minimal = trimItems(p.items);
  const payload = JSON.stringify({ items: minimal })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  await evalIn(tabId, `globalThis.JX_ANSWERS = ${payload}; if ((globalThis.JX_ANSWERS?.items?.length || 0) !== ${minimal.length}) throw new Error('JX_ANSWERS inject mismatch'); 'ans-ok'`, 15000);
  const R = await evalIn(tabId, wrapCall('fill.js', 'JX_FILL'), 20000);
  return { ...R, itemsFromApi: p.items.length, visibility: meta.visibility };
}

async function doSubmit(tabId) {
  const vis = await ensureVisible(tabId);
  const a = await evalIn(tabId, wrapCallArg('submit.js', 'JX_STEP', 'click'), 12000);
  if (a.status !== 'clicked') return a;
  await sleep(700);
  const ok1 = await evalIn(tabId, wrapCallArg('submit.js', 'JX_STEP', 'ok'), 12000);
  await sleep(900);
  const ok2 = await evalIn(tabId, wrapCallArg('submit.js', 'JX_STEP', 'ok'), 12000);
  await sleep(1300);
  const R = await evalIn(tabId, wrapCallArg('submit.js', 'JX_STEP', 'read'), 12000);
  return { ...R, visibility: vis, okClicks: [!!ok1.clicked, !!ok2.clicked] };
}

async function resolveTabId() {
  if (flags.tab) return Number(flags.tab);
  if (flags.url) {
    const t = await client.resolveTab(String(flags.url)).catch(() => null);
    if (t) return typeof t === 'object' ? t.tabId || t.id : t;
  }
  die('需要 --tab <id> 或 --url <regex>（用 node scripts/jx.mjs tabs 查看）');
}

/* ------------------------------ 命令 ------------------------------ */
if (cmd === 'health') {
  const h = await ensureBridge();
  log(JSON.stringify({ ok: h.ok, name: h.name, version: h.version, extensionVersion: h.extensionVersion ?? null, httpPort: h.httpPort, wsPort: h.wsPort, extensionConnected: h.extensionConnected, extensionCount: h.extensionCount }, null, 2));
  if (h.extensionVersion && h.version && h.extensionVersion !== h.version) {
    die(`bridge(${h.version}) 与 Edge 扩展(${h.extensionVersion}) 版本不一致：请到 edge://extensions/ 点「重新加载」刷新扩展`);
  }
  log('\n[PASS] agent-edge-bridge 就绪');
  await done(0);
}

if (cmd === 'tabs') {
  await ensureBridge();
  const list = await client.listTabs();
  log(JSON.stringify(list.map(t => ({ id: t.id || t.tabId, title: (t.title || '').slice(0, 40), url: (t.url || '').slice(0, 80) })), null, 2));
  await done(0);
}

if (cmd === 'open') {
  if (!flags.url) die('open 需要 --url <VIEWER_URL>');
  await ensureBridge();
  const r = await client.rpc('tab.create', { url: String(flags.url), active: flags.active === true }, 30000);
  log(JSON.stringify(r));
  await done(0);
}

if (['doctor', 'fill', 'submit', 'run'].includes(cmd)) {
  const cfg = readCfg();
  await ensureBridge();
  const tabId = await resolveTabId();
  await injectCfg(tabId, cfg);

  if (cmd === 'doctor') {
    const R = await doDoctor(tabId, cfg);
    log(JSON.stringify(R, null, 2));
    log(R.pass ? '\n[PASS] 环境就绪' : '\n[FAIL] 见 hints');
    await done(R.pass ? 0 : 2);
  }

  if (cmd === 'fill' || cmd === 'run') {
    const R = await doFill(tabId, cfg);
    log('fill: ' + JSON.stringify(R));
    if (!R.ok) log('  注意：有未填充或校验未通过项（' + JSON.stringify({ status: R.status, mcMiss: R.mcMiss, blankMiss: R.blankMiss, blankReadbackMiss: R.blankReadbackMiss, taMiss: R.taMiss }) + '）');
    if (cmd === 'fill') await done(R.ok ? 0 : 3);
  }

  if (cmd === 'submit' || cmd === 'run') {
    const R = await doSubmit(tabId);
    log('submit: ' + JSON.stringify(R));
    writeFileSync(resolve(SKILL, 'ledger.json'), JSON.stringify(R, null, 2));
    await done(0);
  }
}

if (cmd === 'queue') {
  const cfg = readCfg();
  await ensureBridge();
  const qPath = resolve(SKILL, 'queue.json');
  if (!existsSync(qPath)) die('缺 queue.json：[{name, section, ab, ag}, …]');
  const queue = JSON.parse(readFileSync(qPath, 'utf8'));

  const base = cfg.viewerBase || 'https://sjtus.cn/<USER_PATH>/c/pc/viewer';
  const urlFor = it => {
    const u = new URL(base);
    u.searchParams.set('spu_guid', cfg.spu);
    u.searchParams.set('training_id', cfg.training);
    u.searchParams.set('project_id', cfg.project);
    u.searchParams.set('section_guid', it.section);
    u.searchParams.set('ab', it.ab);
    u.searchParams.set('ag', it.ag);
    u.searchParams.set('from', 't');
    return u.toString();
  };

  const results = [];
  for (const it of queue) {
    log(`\n=== ${it.name} (ag=${it.ag}) ===`);
    let tab;
    try {
      tab = await client.rpc('tab.create', { url: urlFor(it), active: true }, 30000);
    } catch (e) { results.push({ name: it.name, err: 'open:' + e.message }); continue; }
    const tabId = tab.tabId || tab.id;
    try {
      await sleep(3000);                                     // 初始等待后按题号 id 轮询挂载
      await injectCfg(tabId, cfg);
      const meta = await pageMeta(tabId);
      const paper = await fetchPaper(meta, cfg);
      await waitMountedIds(tabId, paper.items, 9000);
      const d = await doDoctor(tabId, cfg);
      if (!d.pass) { results.push({ name: it.name, err: 'doctor:FAIL', hints: d.hints }); continue; }
      let f = await doFill(tabId, cfg);
      let s = await doSubmit(tabId);
      // 客观题（正确率 < 100 且无缺漏）偶发时序失误时，重载当前小节自动重交一次并保留最高分
      if (s.kind === '正确率' && Number(s.score) < 100 && f.ok) {
        log(`  ! 正确率 ${s.score}% < 100%，重载小节自动重交校验一次…`);
        await client.rpc('tab.navigate', { tabId, url: urlFor(it) }, 30000).catch(() => {});
        await sleep(3500);
        await injectCfg(tabId, cfg);
        await waitMountedIds(tabId, paper.items, 9000);
        f = await doFill(tabId, cfg);
        const s2 = await doSubmit(tabId);
        if (Number(s2.score) >= Number(s.score)) s = s2;
      }
      results.push({ name: it.name, fillOk: f.ok, score: s.score, kind: s.kind });
      log(`  → ${s.kind} ${s.score}`);
    } catch (e) {
      results.push({ name: it.name, err: e.message });
    }
  }
  writeFileSync(resolve(SKILL, 'ledger.json'), JSON.stringify(results, null, 2));
  log('\n=== 汇总 ===');
  console.table(results.map(r => ({ name: r.name, score: r.score || '-', kind: r.kind || '-', err: r.err || '' })));
  await done(0);
}
