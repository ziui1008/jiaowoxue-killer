/*
 * drive.js —— 队列驱动（页面内执行）
 * 提供：
 *   JX_NEXT()  跳到队列下一节，立即返回（不做等待，绝不超时）
 *   JX_RUN()   等 6s 挂载 → 填充 → 交卷 → 读分，单次 ≈10s
 *   JX_LEDGER() 导出得分台账
 * 队列格式（localStorage.JX_QUEUE，JSON 数组）：
 *   [{ "name": "Unit 1 · Reading 1", "section": "<SECTION_GUID>", "ab": "<BOOK_ID>", "ag": "<GROUP_ID>" }, ...]
 * 索引存在 localStorage.JX_QI。
 */
const JX = (() => {
  const S = ms => new Promise(r => setTimeout(r, ms));
  const J = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const q = new URLSearchParams(location.search);
  let cfg = {}; try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}

  const base = cfg.viewerBase || location.origin + location.pathname;
  const common = {
    spu_guid: cfg.spu || q.get('spu_guid'),
    training_id: cfg.training || q.get('training_id'),
    project_id: cfg.project || q.get('project_id'),
    from: 't',
  };

  function urlFor(it) {
    const u = new URL(base);
    u.searchParams.set('spu_guid', common.spu_guid);
    u.searchParams.set('training_id', common.training_id);
    u.searchParams.set('project_id', common.project_id);
    u.searchParams.set('section_guid', it.section);
    u.searchParams.set('ab', it.ab);
    u.searchParams.set('ag', it.ag);
    u.searchParams.set('from', 't');
    return u.toString();
  }

  async function NEXT() {
    const queue = J('JX_QUEUE') || [];
    let i = +(localStorage.getItem('JX_QI') || 0);
    if (i >= queue.length) return { done: true, total: queue.length };
    const it = queue[i];
    localStorage.setItem('JX_QI', String(i + 1));
    location.href = urlFor(it);
    return { jumped: i + 1, of: queue.length, name: it.name, url: urlFor(it) };
  }

  async function RUN() {
    await S(6000);                       // 挂载等待（务必在页面内）
    const f = globalThis.JX_FILL;
    const s = globalThis.JX_SUBMIT;
    if (!f || !s) return { status: 'not-injected', hint: '先注入 fill.js / submit.js' };
    const fill = await f();
    const sub = await s();
    const q2 = J('JX_QUEUE') || [];
    const idx = +(localStorage.getItem('JX_QI') || 0);
    return { fill, sub, progress: idx + '/' + q2.length, name: (q2[idx - 1] || {}).name };
  }

  return { NEXT, RUN, LEDGER: () => J('JX_SCORES') || {} };
})();
globalThis.JX = JX;
'JX ready: NEXT / RUN / LEDGER';  // eval 安全