/*
 * submit.js —— 交卷 + 读分 + 写台账
 * 关键兼容点（SKILL 坑表 #12）：Chrome 对后台(hidden)标签页深度节流，页面内 setTimeout 可能永不触发。
 *   因此交卷拆成三个「零等待」步骤，等待交给外层（CLI 用 Node 侧 sleep，MCP 路径可用 JX_SUBMIT）：
 *     JX_STEP('click') → 等 650ms → JX_STEP('ok') → 等 850ms → JX_STEP('ok') → 等 1100ms → JX_STEP('read')
 *   JX_SUBMIT() 是带页面内 sleep 的便捷版（需可见标签页）。
 */
function jxCfg() {
  const Q = new URLSearchParams(location.search);
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('JX_CFG') || '{}'); } catch (e) {}
  return { cfg, group: String(cfg.group || Q.get('ag') || Q.get('group_id') || '') };
}

function jxClickOk() {
  const cands = [...document.querySelectorAll('.el-message-box__btns button, .el-dialog__footer button, button')]
    .filter(b => /确定|确认|交卷$/.test((b.innerText || '').trim()) && b.offsetParent !== null);
  if (!cands.length) return false;
  cands[cands.length - 1].click();
  return true;
}

function jxReadScore(output) {
  const { group } = jxCfg();
  const t = document.body.innerText || '';
  let kind = 'unknown', score = null;
  const iCorrect = t.indexOf('正确率');
  const iFinish = t.indexOf('完成率');
  const aiMatch = t.match(/待\s*AI\s*评分|AI\s*评分中/i);
  // 兼容「标签后」与「数字在上、标签在下（标签前）」两种排版
  const pick = (i) => {
    const after = t.slice(i, i + 24).match(/(\d{1,3}(?:\.\d+)?)\s*%/);
    if (after) return after[1];
    const before = t.slice(Math.max(0, i - 16), i).match(/(\d{1,3}(?:\.\d+)?)\s*%/);
    return before ? before[1] : 'UNKNOWN';
  };
  if (iCorrect >= 0) { kind = '正确率'; score = pick(iCorrect); }
  else if (iFinish >= 0) { kind = '完成率'; score = pick(iFinish); }
  else if (aiMatch) { kind = '待AI评分'; score = 'PENDING'; }
  else { kind = 'no-score'; score = 'UNKNOWN'; }

  let ledger = {};
  try { ledger = JSON.parse(localStorage.getItem('JX_SCORES') || '{}'); } catch (e) {}
  const k = group;
  const prev = ledger[k];
  const isNum = /^\d{1,3}(?:\.\d+)?$/.test(String(score));
  const better = isNum || score === 'PENDING'
    ? (prev === undefined || score === 'PENDING' ||
       (String(prev) !== 'PENDING' && isNum && parseFloat(score) >= parseFloat(prev)))
    : false;                       // UNKNOWN 一律不写台账，避免脏数据
  if (better) ledger[k] = score;
  localStorage.setItem('JX_SCORES', JSON.stringify(ledger));

  const out = { status: 'submitted', group: k, kind, score, prev: prev ?? null,
                kept: better ? 'new' : 'previous', output: output ?? null };
  localStorage.setItem('JX_LAST_SUBMIT', JSON.stringify(out));
  return out;
}

/* 零等待单步：phase = click | ok | read */
function jxStep(phase) {
  const btn = document.querySelector('.answer-sheet-submit');
  if (phase === 'click') {
    if (!btn) return { status: 'no-submit-button' };
    const btnVisible = btn.getClientRects().length > 0 && getComputedStyle(btn).display !== 'none';
    if (!btnVisible) {
      return { status: 'not-mounted', hint: '交卷按钮不可见：等 3s 重跑，或重新导航本小节' };
    }
    const viewbox = document.querySelector('.answer-sheet-viewbox');
    const viewboxHidden = !!(viewbox && getComputedStyle(viewbox).display === 'none');
    btn.click();
    return { status: 'clicked', viewboxHidden };
  }
  if (phase === 'ok') return { status: 'ok-click', clicked: jxClickOk() };
  if (phase === 'read') return jxReadScore(null);
  return { status: 'bad-phase', phase };
}

/* 便捷版：页面内自带等待，要求标签页可见 */
async function submitSection() {
  const S = ms => new Promise(r => setTimeout(r, ms));
  const a = jxStep('click');
  if (a.status !== 'clicked') return a;
  await S(650);
  jxStep('ok');
  await S(850);
  jxStep('ok');
  await S(1100);
  return jxReadScore(null);
}

globalThis.JX_STEP = jxStep;
globalThis.JX_SUBMIT = submitSection;
'JX_SUBMIT ready';  // eval 安全：不要写顶层 return
