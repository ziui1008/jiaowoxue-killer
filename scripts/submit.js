/*
 * submit.js —— 交卷 + 读分 + 写台账（页面内执行，单次 ≈2.6s）
 * 前置：fill.js 已跑，或人工确认已作答。
 * 返回：{ group, score, kind, phase }
 */
async function submitSection() {
  const S = ms => new Promise(r => setTimeout(r, ms));
  const Q = new URLSearchParams(location.search);
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}
  const group = cfg.group || Q.get('ag') || Q.get('group_id');

  const btn = document.querySelector('.answer-sheet-submit');
  if (!btn) return { status: 'no-submit-button' };

  // 若抽屉未挂载，点击无效——先自检
  const viewbox = document.querySelector('.answer-sheet-viewbox');
  if (viewbox && getComputedStyle(viewbox).display === 'none') {
    return { status: 'not-mounted', hint: '页面组件未挂载：等 3s 重跑，或重新导航本小节' };
  }

  btn.click();
  await S(650);

  const clickOk = () => {
    const cands = [...document.querySelectorAll('.el-message-box__btns button, .el-dialog__footer button, button')]
      .filter(b => /确定|确认|交卷$/.test((b.innerText || '').trim()) && b.offsetParent !== null);
    if (!cands.length) return false;
    cands[cands.length - 1].click();
    return true;
  };

  clickOk();
  await S(850);
  clickOk();
  await S(1100);

  // ---------- 读分 ----------
  const t = document.body.innerText || '';
  let kind = 'unknown', score = null;
  const iCorrect = t.indexOf('正确率');
  const iFinish = t.indexOf('完成率');
  const iAi = t.indexOf('待Ai评分') >= 0 ? t.indexOf('待Ai评分') : t.indexOf('AI评分中');
  const pick = (i) => t.slice(i, i + 14).replace(/[^0-9.]/g, '');

  if (iCorrect >= 0) { kind = '正确率'; score = pick(iCorrect); }
  else if (iFinish >= 0) { kind = '完成率'; score = pick(iFinish); }
  else if (iAi >= 0) { kind = '待AI评分'; score = 'PENDING'; }
  else { kind = 'no-score'; score = 'UNKNOWN'; }

  // ---------- 台账 ----------
  let ledger = {};
  try { ledger = JSON.parse(localStorage.getItem('JX_SCORES') || '{}'); } catch (e) {}
  const k = String(group);
  const prev = ledger[k];
  const better = prev === undefined || score === 'PENDING' ||
    (prev !== 'PENDING' && prev !== 'UNKNOWN' && parseFloat(score) >= parseFloat(prev));
  if (better) ledger[k] = score;
  localStorage.setItem('JX_SCORES', JSON.stringify(ledger));

  const out = { status: 'submitted', group: k, kind, score, prev: prev ?? null, kept: better ? 'new' : 'previous' };
  localStorage.setItem('JX_LAST_SUBMIT', JSON.stringify(out));
  return out;
}
globalThis.JX_SUBMIT = submitSection;
'JX_SUBMIT ready';  // eval 安全：不要写顶层 return