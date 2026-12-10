/*
 * doctor.js —— 交我学平台作业环境自检（页面内执行）
 * 用法：在已登录、已打开任一作业小节(viewer)的标签页里 eval 本文件内容。
 * 返回：REPORT 对象，最后一行打印 RESULT: PASS / FAIL
 * 依赖：window.location、localStorage、fetch；不需要任何令牌硬编码。
 */
(async () => {
  const R = { checks: [], hints: [] };
  const ok = (name, pass, detail) => R.checks.push({ name, pass: !!pass, detail });

  // ---------- [0] 取出运行时配置：优先 localStorage.JX_CFG，其次 URL 参数 ----------
  const q = new URLSearchParams(location.search);
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}
  const meta = {
    spu_guid:     cfg.spu      || q.get('spu_guid'),
    training_id:  cfg.training || q.get('training_id'),
    group_id:     cfg.group    || q.get('ag') || q.get('group_id'),
    book_id:      cfg.book     || q.get('ab'),
    project_id:   cfg.project  || q.get('project_id'),
    section_guid: q.get('section_guid'),
  };
  R.meta = meta;
  const missing = Object.keys(meta).filter(k => !meta[k]);
  ok('meta', missing.length === 0, missing.length ? 'missing: ' + missing.join(',') : 'all present');

  // ---------- [1] 登录态 / token ----------
  let tokenKey = cfg.tokenKey;
  if (!tokenKey) {
    tokenKey = Object.keys(localStorage).find(k => k.startsWith('token_'));
  }
  let token = null;
  if (tokenKey) {
    try { token = (JSON.parse(localStorage.getItem(tokenKey)) || {}).token || null; } catch (e) {}
  }
  ok('login/token', !!token, tokenKey ? 'key=' + tokenKey + ' token=' + (token ? token.slice(0, 4) + '…' : 'null') : 'no token_* key in localStorage');
  if (!token) R.hints.push('未登录或登录态过期：人工在 Edge 里登录后重跑自检');

  // ---------- [2] 接口：testpaper/info ----------
  const api = cfg.testpaperInfo || 'https://mpf.readoor.cn/api/3.0/mp/v1/b/qbs/testpaper/info';
  const company = cfg.company || '136';
  let items = [];
  try {
    const r = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + token },
      body: `book_id=${meta.book_id}&group_id=${meta.group_id}&company_id=${company}`,
    }).then(x => x.json());
    (r.data && r.data.folder || []).forEach(f => (f.small_item || []).forEach(x => items.push(x)));
    ok('api', items.length > 0, 'items=' + items.length + (r.message ? ' msg=' + r.message : ''));
    if (!items.length) R.hints.push('接口无题目：核对 book_id/group_id 与接口域名；也可能该 group 不属于当前 book');
  } catch (e) {
    ok('api', false, 'fetch error: ' + e.message);
    R.hints.push('接口请求失败：检查网络/代理，或 token 已失效');
  }
  R.itemCount = items.length;
  R.items = items.map(it => ({
    id: it.test_id, type: it.test_type,
    opts: Object.keys(it.test_option || {}).length,
    ans: Array.isArray(it.test_answer) ? it.test_answer : [],
    hasComment: !!(it.test_comment && String(it.test_comment.content || '').trim()),
  }));

  // ---------- [3] DOM：关键节点 ----------
  const nTest = document.querySelectorAll('.test-item').length;
  const sub = document.querySelector('.answer-sheet-submit');
  const viewbox = document.querySelector('.answer-sheet-viewbox');
  const nRadio = document.querySelectorAll('.el-radio').length;
  const nBlank = document.querySelectorAll('input.blank-input').length;
  const nTa = document.querySelectorAll('.test-item textarea').length;
  ok('dom', nTest > 0, `test-item=${nTest} radio=${nRadio} blank=${nBlank} textarea=${nTa}`);
  ok('submit', !!sub && getComputedStyle(sub).display !== 'none', sub ? 'visible' : 'missing');
  if (viewbox) R.viewboxDisplay = getComputedStyle(viewbox).display;
  if (nTest === 0) R.hints.push('页面未挂载：等 3s 重跑；仍为 0 说明这是课件页而非作业小节');

  // ---------- [4] 汇总 ----------
  R.pass = R.checks.every(c => c.pass) && (!viewbox || getComputedStyle(viewbox).display !== 'none');
  R.result = R.pass ? 'RESULT: PASS' : 'RESULT: FAIL';
  if (!R.pass && !R.hints.length) R.hints.push('逐项看 checks 中 pass=false 的项');
  console.log(JSON.stringify(R.checks));
  console.log(R.hints.join(' | '));
  return R.result + ' — ' + R.checks.map(c => `${c.name}:${c.pass ? 'ok' : 'FAIL'}`).join(' ');
})();