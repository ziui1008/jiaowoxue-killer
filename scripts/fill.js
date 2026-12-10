/*
 * fill.js —— 页面内填充当前小节（单选 / 填空 / 主观题）
 * 设计：无 sleep（由调用方在页面内等待挂载完成），单次执行 < 2s。
 * 用法：
 *   const F = eval('(' + localStorage.getItem('JX_FILL') + ')');   // 先注入一次
 *   await F();                                                     // 再调用
 * 或直接把本文件内容包成 async 函数 eval 执行。
 */
async function fillSection() {
  const S = ms => new Promise(r => setTimeout(r, ms));
  const Q = new URLSearchParams(location.search);
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}

  const spu = cfg.spu || Q.get('spu_guid');
  const training = cfg.training || Q.get('training_id');
  const group = cfg.group || Q.get('group_id') || Q.get('ag');
  const book = cfg.book || Q.get('ab');
  const company = cfg.company || '136';
  const api = cfg.testpaperApi || 'https://mpf.readoor.cn/api/3.0/mp/v1/b/qbs';

  const tokenKey = cfg.tokenKey || Object.keys(localStorage).find(k => k.startsWith('token_'));
  const token = JSON.parse(localStorage.getItem(tokenKey) || '{}').token;
  if (!token) throw new Error('no token — 先跑 doctor.js');

  // ---------- 1. 取题与答案 ----------
  const P = await fetch(`${api}/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + token },
    body: `book_id=${book}&group_id=${group}&company_id=${company}`,
  }).then(x => x.json());

  const items = [];
  (P.data && P.data.folder || []).forEach(f => (f.small_item || []).forEach(x => items.push(x)));

  const byId = {};
  items.forEach(i => { byId[String(i.test_id)] = i; });

  // ---------- 2. 工具 ----------
  const idxOf = (item, ans) => {
    const keys = Object.keys(item.test_option || {});
    const s = String(ans);
    const pos = keys.indexOf(s);
    if (pos >= 0) return pos;
    if (/^\d+$/.test(s)) { const v = +s; return (v >= 1 && v <= keys.length) ? v - 1 : v; }
    return s.toUpperCase().charCodeAt(0) - 65;
  };

  const setV = (el, v) => {
    const C = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(C.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const visible = el => !!(el.offsetParent || el.getClientRects().length);

  // ---------- 3. 单选 ----------
  const boxes = [...document.querySelectorAll('.test-item .el-radio-group')];
  let mcCount = 0;
  boxes.forEach((g, i) => {
    const item = items[i];
    if (!item || ![1, 2].includes(+item.test_type)) return;
    const arr = Array.isArray(item.test_answer) ? item.test_answer : [];
    if (!arr.length) return;
    const want = idxOf(item, arr[0]);
    const labels = g.querySelectorAll('.el-radio');
    const radio = g.querySelectorAll('input[type=radio]');
    if (want >= 0 && want < labels.length) {
      try { labels[want].querySelector('.el-radio__inner')?.click() || labels[want].click(); } catch (e) { labels[want].click(); }
      if (radio[want] && !radio[want].checked) labels[want].click();
      mcCount++;
    }
  });

  // ---------- 4. 填空（id 里带 test_id 与空位序号） ----------
  let blankFilled = 0, blankTotal = 0;
  [...document.querySelectorAll('input.blank-input')].forEach(el => {
    const m = /blank-input-(\d+)-(\d+)/.exec(el.id || '');
    if (!m) return;
    blankTotal++;
    const it = byId[m[1]];
    const idx = +m[2];
    const ans = it && Array.isArray(it.test_answer) ? it.test_answer[idx] : undefined;
    const val = ans === undefined || ans === null ? '' : String(ans).trim();
    if (val) { setV(el, val); blankFilled++; }
  });

  // ---------- 5. 主观题 textarea ----------
  const tas = [...document.querySelectorAll('.test-item textarea')].filter(visible);
  let taFilled = 0;
  tas.forEach((el, i) => {
    const cur = (el.value || '').trim();
    if (cur) return;
    // 优先按题号顺序对应接口里的 test_comment
    const cand = items.filter(x => x.test_type === 6 && x.test_comment && String(x.test_comment.content || '').trim());
    const src = cand[i];
    let text = '';
    if (src) {
      const tmp = document.createElement('div');
      tmp.innerHTML = String(src.test_comment.content);
      text = (tmp.innerText || tmp.textContent || '').trim();
      if (/^open$/i.test(text)) text = '';       // open = 无参考答案，必须人工原创
    }
    if (!text) return;                            // 留给人工
    setV(el, text);
    taFilled++;
  });

  await S(200);                                  // 让 Vue 完成一次重渲染

  const report = {
    status: 'done',
    group, spu, training,
    plan: { mc: mcCount, blank: basic(blankFilled, blankTotal), textarea: taFilled },
    unfilled: blankTotal - blankFilled,
  };
  localStorage.setItem('JX_LAST', JSON.stringify(report));
  return report;

  function basic(a, b) { return a + '/' + b; }
}
globalThis.JX_FILL = fillSection;
return typeof fillSection === 'function' ? 'JX_FILL ready' : 'load failed';