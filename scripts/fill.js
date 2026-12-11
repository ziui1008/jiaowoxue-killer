/*
 * fill.js —— 页面内填充当前小节（单选 / 多空填空 / 简答）
 * 依据实测接口结构（2026-12 交我学平台）：
 *   单选   test_type=1  test_option={"1":..,"4":..}  test_answer=["2"]        → 1-based 选项序号
 *   多空   test_type=5  test_option={}               test_answer=[["O"],["E"]…] → 每个空一个字母/词
 *   简答   test_type=6  test_comment="<p>…</p>"      test_answer=[[""]]        → 答案在 test_comment HTML 里
 * 设计：本函数不做长等待（挂载等待交给调用方），单次执行 < 2s。
 */
async function fillSection() {
  const S = ms => new Promise(r => setTimeout(r, ms));
  const Q = new URLSearchParams(location.search);
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}

  const spu = cfg.spu || Q.get('spu_guid');
  const training = cfg.training || Q.get('training_id');
  const group = cfg.group || Q.get('ag') || Q.get('group_id');   // 注意：卷子的 group 是 ag，不是 group_id
  const book = cfg.book || Q.get('ab');
  const company = cfg.company || '136';
  const api = cfg.testpaperInfo || 'https://mpf.readoor.cn/api/3.0/mp/v1/b/qbs/testpaper/info';

  const tokenKey = cfg.tokenKey || Object.keys(localStorage).find(k => k.startsWith('token_'));
  const token = JSON.parse(localStorage.getItem(tokenKey) || '{}').token;
  if (!token) throw new Error('no token — 先跑 doctor.js');

  // ---------- 1. 取题与答案 ----------
  // 兼容两条路：① 页面内取数（需标签页可见，见 SKILL 坑表 #12）
  //             ② 外部注入 globalThis.JX_ANSWERS = { items:[...] }（CLI 在 Node 侧取，后台标签页也能跑）
  const inj = globalThis.JX_ANSWERS;
  let items = [];
  let src = 'page-fetch';
  if (inj && Array.isArray(inj.items) && inj.items.length) {
    items = inj.items;
    src = 'injected';
  } else {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 8000);
    const P = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + token },
      body: `book_id=${book}&group_id=${group}&company_id=${company}`,
      signal: ctl.signal,
    }).then(x => x.json()).finally(() => clearTimeout(to));
    (P.data && P.data.folder || []).forEach(f => (f.small_item || []).forEach(x => items.push(x)));
    if (!items.length) return { status: 'no-items', group, book, source: src, message: P.message || '' };
  }

  const byId = {};
  items.forEach(i => { byId[String(i.test_id)] = i; });

  // ---------- 2. 工具 ----------
  const html2text = h => {
    const d = document.createElement('div');
    d.innerHTML = String(h || '');
    return (d.innerText || d.textContent || '').replace(/\s+/g, ' ').trim();
  };

  const idxOf = (item, ans) => {
    const keys = Object.keys(item.test_option || {});
    const s = String(ans);
    const pos = keys.indexOf(s);
    if (pos >= 0) return pos;                                     // key 直接命中（"2" → 第 2 个）
    if (/^\d+$/.test(s)) { const v = +s; return (v >= 1 && v <= keys.length) ? v - 1 : v; }
    return s.toUpperCase().charCodeAt(0) - 65;                    // "C" → 2
  };

  const setV = (el, v) => {
    const C = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(C.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const visible = el => !!(el.offsetParent || el.getClientRects().length);

  // 每个空的答案：test_answer 可能是 ["x"] 或 [["x"],["y"]] 或空（答案在 test_comment）
  const answerForBlank = (item, i) => {
    if (!item) return '';
    const a = item.test_answer;
    if (Array.isArray(a) && a.length) {
      const v = a[i];
      if (Array.isArray(v)) return String(v[0] == null ? '' : v[0]).trim();
      if (v != null && String(v).trim() !== '') return String(v).trim();
    }
    // 兜底：从 test_comment 里按编号切
    const txt = html2text(item.test_comment && item.test_comment.content);
    if (!txt) return '';
    const parts = txt.split(/(?:^|\s)\d+\s*[).、]\s*/).filter(Boolean);
    const split = +(item.test_split || 1);
    if (split > 1 && parts.length >= split) return (parts[i] || '').trim();
    return i === 0 ? txt : '';
  };

  // ---------- 3. 单选 ----------
  const boxes = [...document.querySelectorAll('.test-item .el-radio-group')];
  let mcFilled = 0, mcTotal = 0, mcMiss = [];
  boxes.forEach((g, i) => {
    const item = items[i];
    if (!item || ![1, 2].includes(+item.test_type)) return;
    const arr = Array.isArray(item.test_answer) ? item.test_answer : [];
    if (!arr.length) { mcMiss.push(item.test_id); return; }
    mcTotal++;
    const want = idxOf(item, Array.isArray(arr[0]) ? arr[0][0] : arr[0]);
    const labels = g.querySelectorAll('.el-radio');
    const radios = g.querySelectorAll('input[type=radio]');
    if (want < 0 || want >= labels.length) { mcMiss.push(item.test_id); return; }
    const opt = labels[want];
    (opt.querySelector('.el-radio__inner') || opt).click();
    if (radios[want] && !radios[want].checked) opt.click();
    mcFilled++;
  });

  // ---------- 4. 填空（id 携带 test_id 与空位序号） ----------
  let blankFilled = 0, blankTotal = 0; const blankMiss = []; const blankExpected = [];
  [...document.querySelectorAll('input.blank-input')].forEach(el => {
    const m = /blank-input-(\d+)-(\d+)/.exec(el.id || '');
    if (!m) return;
    blankTotal++;
    const val = answerForBlank(byId[m[1]], +m[2]);
    if (val) {
      setV(el, val);
      blankFilled++;
      blankExpected.push({ el, key: m[1] + '#' + m[2], val });
    } else blankMiss.push(m[1] + '#' + m[2]);
  });

  // ---------- 5. 简答 textarea ----------
  const taAll = [...document.querySelectorAll('.test-item textarea')];
  // 折叠面板里的 textarea 不可见，但仍是有效输入框：优先可见的，退化为全部
  let tas = taAll.filter(visible);
  if (!tas.length && taAll.length) tas = taAll;
  let taFilled = 0; const taMiss = [];
  let taPrefilled = 0;
  tas.forEach(el => {
    if ((el.value || '').trim()) { taPrefilled++; taFilled++; return; }   // 已有人工作答，不覆盖
    // 用最近的可编辑项的 test_comment 作为答案（依次取还没用过的简答题）
    const item = items.find(it => +it.test_type === 6 && !it.__used && html2text(it.test_comment && it.test_comment.content));
    if (!item) { taMiss.push('no-comment'); return; }
    const text = html2text(item.test_comment.content);
    if (/^open$/i.test(text)) { taMiss.push(item.test_id + ':open'); return; }  // open = 无参考答案，人工原创
    item.__used = true;
    setV(el, text);
    taFilled++;
  });

  await S(350);   // 让 Vue 完成一次重渲染并落定 change

  // 回读校验：防止写入残留/未绑定框后静默丢值
  const blankReadbackMiss = [];
  blankExpected.forEach(({ el, key, val }) => {
    if (String(el.value || '').trim() !== String(val).trim()) blankReadbackMiss.push(key);
  });

  const hasInputs = (mcTotal + blankTotal + tas.length) > 0;
  const report = {
    status: hasInputs ? 'done' : 'empty-dom',
    group, spu, training,
    mc: `${mcFilled}/${mcTotal}`,
    blank: `${blankFilled}/${blankTotal}`,
    textarea: `${taFilled}/${tas.length}`,
    taTotal: tas.length,
    taPrefilled,
    mcMiss, blankMiss, blankReadbackMiss, taMiss,
    ok: hasInputs && (mcFilled === mcTotal) && (blankFilled === blankTotal) && blankReadbackMiss.length === 0 && (taFilled === tas.length) && taMiss.length === 0,
  };
  localStorage.setItem('JX_LAST', JSON.stringify(report));
  return report;
}
globalThis.JX_FILL = fillSection;
'JX_FILL ready';   // eval 安全：不要写顶层 return