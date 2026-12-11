/*
 * doctor.js —— 交我学平台作业环境自检（页面内执行，不阻塞、不超时）
 *
 * 用法（二选一）：
 *   A) 本仓库 CLI：  node scripts/jx.mjs doctor --tab <id> --config config.json
 *   B) 手工：把本文件内容 eval 进页面，再 `await JX_DOCTOR()`，读返回的 R
 *
 * 返回 R = { pass, checks[{n,pass,d}], hints[], meta, itemCount }
 * 只读取、不写入、不交卷，可随时重复跑。
 */
async function jxDoctor() {
  const R = { checks: [], hints: [] };
  const ok = (n, pass, d) => R.checks.push({ n, pass: !!pass, d: d || '' });

  const q = new URLSearchParams(location.search);
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}

  const meta = {
    spu: cfg.spu || q.get('spu_guid'),
    training: cfg.training || q.get('training_id'),
    group: cfg.group || q.get('ag') || q.get('group_id'),   // 卷子 group 是 ag
    book: cfg.book || q.get('ab'),
    project: cfg.project || q.get('project_id'),
    section: q.get('section_guid'),
  };
  R.meta = meta;
  const missing = Object.keys(meta).filter(k => !meta[k]);
  ok('meta', missing.length === 0, missing.length ? 'missing:' + missing.join(',') : 'ok');

  // ---- 登录态 ----
  const tokenKey = cfg.tokenKey || Object.keys(localStorage).find(k => k.startsWith('token_'));
  let token = null;
  if (tokenKey) { try { token = (JSON.parse(localStorage.getItem(tokenKey)) || {}).token || null; } catch (e) {} }
  ok('login/token', !!token, token ? 'len=' + token.length : 'no token_* key');
  if (!token) { R.hints.push('未登录/过期：人工在浏览器里登录后重跑'); R.pass = false; return finish(); }

  // ---- 可见性（hidden 标签页会被 Chrome 深度节流：页面内 setTimeout 可能永不触发）----
  R.visibility = document.visibilityState;
  const hidden = document.visibilityState === 'hidden';
  if (hidden) ok('visibility', false, 'hidden — 定时器被节流；CLI 会先 focus，或把标签页切到前台');

  // ---- 取题接口 ----
  const api = cfg.testpaperInfo || 'https://mpf.readoor.cn/api/3.0/mp/v1/b/qbs/testpaper/info';
  let items = [];
  if (hidden) {
    ok('api', true, 'skipped(hidden)：改由 CLI 在 Node 侧校验接口');
  } else try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 8000);          // 页面内也要有超时，避免整段 eval 被杀
    const r = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + token },
      body: `book_id=${meta.book}&group_id=${meta.group}&company_id=${cfg.company || '136'}`,
      signal: ctl.signal,
    }).then(x => x.json()).finally(() => clearTimeout(to));
    (r.data && r.data.folder || []).forEach(f => (f.small_item || []).forEach(x => items.push(x)));
    const name = (r.data && r.data.info || {}).group_name || '';
    ok('api', items.length > 0, `items=${items.length} name=${name}`);
    if (!items.length) R.hints.push('接口空：核对 book_id/group_id（group 用 ag），或 token 失效');
  } catch (e) {
    ok('api', false, e.message);
    R.hints.push('接口异常：检查网络/代理');
  }
  R.itemCount = items.length;
  R.types = [...new Set(items.map(i => i.test_type))];

  // ---- DOM ----
  const nTest = document.querySelectorAll('.test-item').length;
  const nBlank = document.querySelectorAll('input.blank-input').length;
  const nRadioG = document.querySelectorAll('.test-item .el-radio-group').length;
  const nTa = document.querySelectorAll('.test-item textarea').length;
  const sub = document.querySelector('.answer-sheet-submit');
  const vb = document.querySelector('.answer-sheet-viewbox');
  const subVisible = !!sub && sub.getClientRects().length > 0 && getComputedStyle(sub).display !== 'none';
  ok('dom', nTest > 0, `test-item=${nTest} blank=${nBlank} radioGroup=${nRadioG} textarea=${nTa}`);
  ok('submit', subVisible, subVisible ? 'visible' : (sub ? 'hidden' : 'missing'));
  R.viewbox = vb ? getComputedStyle(vb).display : 'no-viewbox';
  if (nTest === 0) R.hints.push('页面未挂载：等 3s 重跑；仍为 0 说明这是课件页不是作业小节');
  if (nTest === 0 && R.itemCount > 0 && !hidden) {
    R.hints.push('接口有题但页面空白：新标签直达 viewer 时 SPA 常不渲染 → 从课程目录点进该小节，或在已挂载的标签页里切换小节');
  }
  if (R.viewbox === 'none') {
    R.hints.push(subVisible
      ? '交卷抽屉处于复盘/折叠态（display:none），但交卷按钮可见仍可点击'
      : '交卷抽屉未挂载且交卷按钮不可用：重新导航本小节');
  }

  // ---- 与接口对齐：可作答题量 ----
  R.coverage = {
    blanks: `${nBlank}`,
    radioGroups: `${nRadioG}`,
    textareas: `${nTa}`,
    apiItems: items.length,
  };

  return finish();

  function finish() {
    R.pass = R.checks.every(c => c.pass);
    R.result = R.pass ? 'PASS' : 'FAIL';
    return R;
  }
}
globalThis.JX_DOCTOR = jxDoctor;
'JX_DOCTOR ready';   // eval 安全：不要写顶层 return