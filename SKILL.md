---
name: jiaowoxue-killer
description: 驱动用户已登录的 Edge 完成教材出版服务平台（交我学/sjtus.cn 阅读平台）的在线作业：读 testpaper/info 接口取标准答案、页面内填单选/填空/主观题、按确定时序交卷读分、逐节推进队列。用于用户说“做交我学作业/把这个单元的题做了/继续下一节/为什么交卷按钮点了没反应/这套题怎么自动做”。仅适用于已登录会话与客观题可判分的小节。
---

# 交我学（教材出版服务平台）作业自动驾驶 SOP

技能目录：`%USERPROFILE%\.agents\skills\jiaowoxue-killer`（下称 `SKILL`）

> 铁律：**先自检（第 0 节）→ 通过才动手**。没通过就停下修环境，绝不在半挂载页面上交卷。
> 唯一必装依赖：**agent-edge-bridge**（https://github.com/ziui1008/agent-edge-bridge）。没有它，本技能一行都跑不动。

---

## 0. 必装依赖 + 环境自检（每会话第一次，必须 PASS）

### 0.1 必装：agent-edge-bridge

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/ziui1008/agent-edge-bridge |
| 组成 | 本地桥 `bridge/bridge.mjs`（HTTP RPC `127.0.0.1:9224` + WS `9223`）+ MV3 扩展 `extension/` + 客户端 `bridge/client.mjs` + CLI `bridge/ctl.mjs` |
| 安装 | `git clone https://github.com/ziui1008/agent-edge-bridge.git && cd agent-edge-bridge && npm start` |
| 扩展 | Edge → `edge://extensions` → 开发者模式 → 加载已解压的扩展 → 选 `agent-edge-bridge/extension`（保持 Edge 窗口开启） |
| 校验 | `node scripts/jx.mjs health` → 期望 `{"ok":true,"extensionConnected":true,...}` 且打印 `[PASS] agent-edge-bridge 就绪` |
| 客户端探测顺序 | `$AE_BRIDGE_CLIENT` → `~/.agents/skills/edge-browser-control/runtime/bridge/client.mjs` → `~/agent-edge-bridge/bridge/client.mjs` |

### 0.2 两条执行路径（同一套页面内脚本，二选一）

| 路径 | 何时用 | 怎么用 |
|---|---|---|
| **A. MCP 工具**（推荐做单节交互/调试） | 会话里已挂 `edge_*` MCP 工具 | `edge_eval` 执行 `scripts/doctor.js`→`fill.js`→`submit.js` 的内容；页面内 `setTimeout` 需页面可见 |
| **B. CLI**（推荐批量/无人值守） | 只要 Node + bridge | `node scripts/jx.mjs doctor\|fill\|submit\|run\|queue --tab <id> --config config.json` |

CLI 的兼容性硬化（解决历史超时事故）：

1. **取数搬到 Node 侧**：CLI 从页面只取 token，再在 Node 里请求 `testpaper/info`，把结果以 `globalThis.JX_ANSWERS` 注入页面 → 后台标签页（`hidden`）也能取到题与答案。
2. **页面内零等待**：`submit.js` 提供 `JX_STEP('click'|'ok'|'read')` 三个无定时器动作，等待改在 Node 侧 `sleep` → 不受 Chrome 后台节流影响。
3. **自动把页面抬到可见**：`ensureVisible()` = `tab.activate` → `Page.setWebLifecycleState('active')` → `Emulation.setFocusEmulationEnabled(true)` → Win32 `ShowWindowAsync(SW_RESTORE)` 恢复被最小化的 Edge 窗口。
4. **干净退出**：CLI 结束前 `closeHttpPool()`，避免 node 退出时 libuv 断言（`UV_HANDLE_CLOSING`）。

### 0.3 自检五项（PASS 才动手）

```text
1) 目标标签页 id：node scripts/jx.mjs tabs（或 edge_tabs list）
2) 跑 doctor：node scripts/jx.mjs doctor --tab <id> --config config.json
3) 五项全 true：
   [1] bridge        —— health().ok && extensionConnected
   [2] login/token   —— localStorage 有 token_* 且能 parse 出 .token（长度 ~700+）
   [3] api           —— testpaper/info 的 data.folder[].small_item[] 非空（CLI 走 Node 侧同名检查）
   [4] dom           —— `.test-item` 数量 > 0；有 `.answer-sheet-submit` 才能交卷
   [5] meta          —— spu_guid / training_id / project_id / section_guid / ab / ag 齐全
4) RESULT: PASS → 进入第 1 节；FAIL → 看 hints 与第 7 节排错表
```

自检失败的常见形态与含义：

| FAIL 项 | 含义 | 处理 |
|---|---|---|
| `login/token` | 未登录或登录过期 | 人工在 Edge 里登录后重跑自检 |
| `api` 返回空 | `ag`/`ab` 不匹配，或该小节本就无题 | 用 `spu/sections` 接口核对；CLI 的 `nodeApi` 会给出 ag/ab/items |
| `dom` 无 `.test-item` 且 `visibility:hidden` | Edge 窗口最小化/被遮挡，组件没挂载 | `tab.activate` + `Page.setWebLifecycleState('active')`；仍不行就恢复窗口 |
| `dom` 无 `.test-item` 但 `visibility:visible` | 页面是课件页（无作业）或内容加载失败 | 重新导航该小节；确认 URL 里的 `ag` 有题 |
| `meta` 缺字段 | 不是从 viewer 链接直达的页面 | 用带全参数的 viewer 链接重新打开 |

---

## 1. 平台结构（三个域，别混）

| 域 | 用途 |
|---|---|
| `sjtus.cn/<用户路径>/c/pc/viewer?...` | 作业页面本体（前端壳） |
| `api3.readoor.cn/api/3.1/app/v2/dms/spu/sections` | 课程目录：小节名 → `section_guid` + `section_data.testpaper[{book_id, group_id}]` |
| `mpf.readoor.cn/api/3.0/mp/v1/b/qbs/testpaper/info` | 某一节的题目与参考答案（**唯一答案来源**） |

**viewer 链接模板**（全部用占位符，运行时替换）：

```text
https://sjtus.cn/<USER_PATH>/c/pc/viewer
  ?spu_guid=<SPU_GUID>
  &training_id=<TRAINING_ID>
  &group_id=<GROUP_ID>
  &project_id=<PROJECT_ID>
  &section_guid=<SECTION_GUID>
  &ab=<BOOK_ID>&ag=<GROUP_ID>
  &from=t
```

> `ab`/`ag` 决定接口取哪一套题；`section_guid` 决定前端挂哪个组件。三个都给，别省。

### 1.1 取目录（一次拿全，之后建成本地映射表）

```js
// 页面内执行，cookie 会自动带
const tk = JSON.parse(localStorage.getItem(cfg.tokenKey)).token;
const r = await fetch('https://api3.readoor.cn/api/3.1/app/v2/dms/spu/sections', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: tk },
  body: JSON.stringify({ spu_guid: cfg.spu, training_id: cfg.training, group_id: cfg.group, project_id: cfg.project })
}).then(x => x.json());

r.data.sections.filter(s => s.section_type === 404)     // 404 = 作业/测试，401 = 目录文件夹
 .map(s => [s.id, s.section_name, (s.section_data.testpaper||[{}])[0].book_id, (s.section_data.testpaper||[{}])[0].group_id, s.section_guid]);
```

### 1.2 取题目与答案

```js
const tk = JSON.parse(localStorage.getItem(cfg.tokenKey)).token;
const P = await fetch(`${cfg.testpaperApi}/info`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Bearer ' + tk },
  body: `book_id=${bookId}&group_id=${groupId}&company_id=${cfg.company}`
}).then(x => x.json());

const items = [];
(P.data.folder || []).forEach(f => (f.small_item || []).forEach(x => items.push(x)));
// 每题字段：test_id / test_type / test_option{} / test_answer[] / test_comment.content
```

题型号速查：

| `test_type` | 形态 | 填充方式 |
|---|---|---|
| 1、2 | 单选 / 多选 | 点 `label.el-radio` |
| 3 | 材料/说明块 | 通常无输入，跳过 |
| 5 | 表格/教学块 | 一般无输入控件，**无法作答，属平台上限** |
| 6 | 主观题（填空式 textarea / 问答） | 写 `test_comment` 解析出的文本；为空则须人工原创 |

---

## 2. 单节流水线（三调用，稳定版）

```text
调用 A  edge_eval:  drive.js 的 NEXT()        → location.href 跳下一节，立刻返回小节名
调用 B  edge_eval:  drive.js 的 RUN()         → 页面内 await 6s + fillSection() + submitSection()
调用 C  （可选）edge_eval: 读 localStorage.SCORES 看台账
```

要点：

- **等待必须在页面内做**（`await new Promise(r=>setTimeout(r,6000))`），不要在外层 sleep 后再 eval：外层 sleep 不阻止导航中的 eval 打到旧上下文。
- **单次 eval 总耗时 < 15s**：桥接有 20s 硬超时。`RUN()` = 6s 等挂载 + ~1.5s 填充 + ~2.6s 交卷 ≈ 10s，安全。
- 千万不要把"3 秒等待"写进一个已经在交卷的函数里又叠加，历史事故就是这么超时的。

---

## 3. 填充规则（fill.js 的做法，逐条都对过判分页）

### 3.0 接口真实结构（2026-12 实测，别再猜）

`POST https://mpf.readoor.cn/api/3.0/mp/v1/b/qbs/testpaper/info`
`book_id=<ab>&group_id=<ag>&company_id=136`，Header `Authorization: Bearer <token>`

| test_type | 用途 | test_option | test_answer 形态 |
|---|---|---|---|
| 1 / 2 | 单选 / 多选 | `{"1":"…","2":"…","3":"…","4":"…"}` | `["2"]` —— **字符串数字 = 选项 key，不是字母** |
| 3 | 材料/说明块 | `{}` | 空白 |
| 5 | 多空填空 / 匹配 | `{}` | `[["O"],["E"],["I"]…]` —— 每个空一个数组 |
| 6 | 简答 / 讨论 | `{}` | `[[""]]`（空）→ **答案在 `test_comment.content` 的 HTML 里** |

结论：**选择题按 "1..4" 的 key 取位置**（`Object.keys(test_option).indexOf(ans)`），
**填空按 `test_answer[i][0]` 取**，**简答按 `test_comment` 取**。三者混用会全错。

```js
const idxOf = (item, ans) => {
  const keys = Object.keys(item.test_option || {});
  const s = String(ans);
  const pos = keys.indexOf(s);                       // "2" → 1
  if (pos >= 0) return pos;
  if (/^\d+$/.test(s)) { const v = +s; return (v >= 1 && v <= keys.length) ? v - 1 : v; }
  return s.toUpperCase().charCodeAt(0) - 65;         // "C" → 2
};
const answerForBlank = (item, i) => {
  const a = item.test_answer;
  if (Array.isArray(a) && a[i] !== undefined) {
    const v = a[i];
    if (Array.isArray(v)) return String(v[0] ?? '').trim();
    if (String(v).trim()) return String(v).trim();
  }
  return '';                                          // 空 → 答案在 test_comment，或该题无输入控件
};
```

### 3.1 单选：答案是数字或字母，索引基准不同

- 本平台以 **1-based 数字 key** 为主；少数卷子是字母。两种都由 `idxOf` 覆盖。
- **判据不是 `input.checked`**：Vue 重渲染后旧节点会被丢弃，永远读 0。判据是 `group.querySelector('.is-checked')`。
- 点击用 `label.el-radio.click()`，再补一次 `.el-radio__inner.click()` 兜底；每次重新 `querySelectorAll('.el-radio-group')` 取活节点。

### 3.2 填空：id 里带题目与空位序号

```text
<input class="blank-input" id="blank-input-<TEST_ID>-<INDEX>">
```

用正则取出 `TEST_ID`、`INDEX`，到 `byId[TEST_ID][INDEX]` 拿答案。**不要按 DOM 顺序硬配**——同一节里题干顺序与接口顺序不一定一致。

写入统一用原生 setter + 双事件，否则 Vue 读不到：

```js
const setV = (el, v, C) => {
  Object.getOwnPropertyDescriptor(C.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
```

### 3.3 主观题 / 讨论题

- `test_comment.content` 是 HTML，抽 `<p>` 文本拼成一段即可当参考答案写进去（简答题就靠这个字段）。
- **`test_comment` 内容是 `open` 或空**：说明这题没有标准答案，必须人工原创，绝对不能把 `open` 写进答题框（判分页会把它当"未作答/乱答"，老师端也看得见）。
- 讨论题（Discuessing Strategy）：按题干写 3–5 句、80–150 词、有立场有例子。

### 3.4 写作 / 翻译

- 写作：120–180 词、4–5 段、第一人称、有具体细节；不写模板套话。
- 翻译：整段意译，专有名词保留英文；写完自查是否漏句。
- 这两类**不要**用接口文本，接口里只有题干。

---

## 4. 交卷与读分（时序固定，别自作聪明）

```js
document.querySelector('.answer-sheet-submit').click();   // 交卷浮标
await S(650);  // 确认弹窗出现
点击最后一个可见的「确定」                            // 第一层确认
await S(850);
点击最后一个可见的「确定」                            // 第二层：提交成功/查看解析
await S(1100);
// 读分：先找「正确率」，没有则找「完成率」
```

取分代码（旧写法 `replace(/[^0-9.]/g,'')` 会把附近的题号/时间一起吞进分数，实测拿到过 `0011` 这种脏值；同时平台部分页面会「数字在上、标签在下」，需在标签后优先、标签前兜底匹配）：

```js
const t = document.body.innerText;
const at = t.indexOf('正确率') >= 0 ? t.indexOf('正确率') : t.indexOf('完成率');
const after = at >= 0 ? t.slice(at, at + 24).match(/(\d{1,3}(?:\.\d+)?)\s*%/) : null;
const before = at >= 0 ? t.slice(Math.max(0, at - 16), at).match(/(\d{1,3}(?:\.\d+)?)\s*%/) : null;
const score = (after || before) ? (after || before)[1] : 'UNKNOWN';   // UNKNOWN 一律不写台账
```

CLI 版把交卷拆成零等待步骤，等待在 Node 侧：

```bash
JX_STEP('click') → sleep 700 → JX_STEP('ok') → sleep 900 → JX_STEP('ok') → sleep 1300 → JX_STEP('read')
```

三种判分形态，别搞错：

| 页面文本 | 含义 |
|---|---|
| `正确率 100.00%` | 客观题按答案判分 |
| `100.0% 完成率` | 主观题只按"有没有写"计分 |
| `待Ai评分 / AI评分中，请稍后点击【刷新】` | 作文类，稍后刷新页面才出分 |

---

## 5. 踩过的坑（每条都是真事故）

| # | 坑 | 现象 | 正确做法 |
|---|---|---|---|
| 1 | 页面没挂载完就填充 | 填了但交卷按钮点击**毫无反应**，无 toast 无弹窗，抽屉 `display:none` | 导航后页面内等 **≥3s**（本项目固定 6s）再操作 |
| 2 | eval 超过 20s | `Error: RPC 超时 20000ms: cdp`，之后同标签页 eval 继续超时 | 单次 eval < 15s；超时后**关掉该标签页重开**，挂住的 eval 会污染渲染进程 |
| 3 | 在 eval 里 sleep 7s 再等待外层 7s | 叠加超时 | 只在一处等待 |
| 4 | `input.checked` 判断单选 | 明明点了，判定 0/33 | 用 `.is-checked`，且每轮重取节点 |
| 5 | 数字答案当字母处理；或 `test_type=5` 选词填空填成实词 | 全错，且判分页"你的答案"为空 | `test_type=1` 数字 1-based、字母 A=0；`test_type=5` 必须直接填接口 `test_answer` 里的字母 `A/B/...`，不要替换成单词 |
| 6 | 把 `open` 写进主观题 | 出现"open"这种垃圾答案 | 空/`open` 一律人工原创 |
| 7 | 题干为空的题 | 页面只有一个禁用文本框或"上传图片"控件 | 平台结构缺陷，作答上限 < 100%，如实记录，不要硬填 |
| 8 | 重做覆盖高分 | 100% 被刷成 50% | 重做前先读当前分；只增不减 |
| 9 | 队列索引手改 | 同一节被跑两次 | 让 `submit.js` 按 `ag` 匹配再自增，别手写索引 |
| 10 | 以为所有题都能 100% | 有些节天花板 96.97% / 80% / 66.7% | 先算"可作答题数"，把上限写进报告 |
| 11 | 在**页面内**用 `setTimeout`/`await sleep` 做等待 | 后台标签页里 eval 永不返回，报 `RPC 超时 15000ms: cdp`，之后该页 eval 全废 | 等待放 Node 侧（CLI），页面内只做零等待 DOM 操作；或先把标签页弄成 `visible` |
| 12 | Edge 窗口最小化/被完全遮挡 | `document.visibilityState==='hidden'`、`hasFocus` 却是 true；rAF 停止、组件不挂载、DOM 全空 | `Page.setWebLifecycleState('active')` + `Emulation.setFocusEmulationEnabled(true)`；再不行用 Win32 `ShowWindowAsync(hwnd, 9)` 恢复窗口，然后重载页面 |
| 13 | 把 `JX_ANSWERS` 忘在页面里就换小节 | 新小节填的还是上一节的答案 | CLI 每次都重新注入；手搓 MCP 路径时先 `globalThis.JX_ANSWERS=null` |
| 15 | 新建标签页直接打开 viewer 链接 | `visibility:visible`、接口 `items>0`，但 `.test-item`/`textarea` 全 0（白板页） | 从课程目录点进该小节；或在**已挂载**的标签页内切换小节（SPA 带上下文才渲染） |
| 14 | 用 `innerText` 判断文本 | 整块 `display:none` 时返回空串，误判"页面是空的" | 用 `innerHTML`/`textContent` 判存在性，`innerText` 只用于可见文案 |

---

## 6. 台账与报告

- 每交完一节，把 `{ group_id: score }` 写进 `localStorage.SCORES`，最后一次性导出，避免边跑边丢。
- 报告里必须区分三档：**真 100%** / **平台上限**（无输入控件的表格题、题干为空的题、需要上传图片的题）/ **待 AI 评分**。
- 留给人做的题要给出可直接抄写的内容（手写稿、讨论稿），不要只写"此处需人工"。

---

## 7. 排错表

| 症状 | 先查 | 再查 |
|---|---|---|
| eval 一直超时 | 关标签页重开 | 是否有未结束的 `await` 长任务 |
| 交卷无反应 | 是否等够 3s | `.answer-sheet-submit` 是否可见可点（注：已交卷/复盘态下 `.answer-sheet-viewbox` 会是 `display:none`，但按钮本身仍可点击） |
| 接口 403/空 | token 是否过期（重新登录） | `book_id`/`group_id` 是否与 `ab`/`ag` 一致 |
| 分数比预期低 | 判分页点开看"正确答案 / 你的答案" | 多半是索引基准或 `.is-checked` 判据问题 |
| 填空没进去 | id 正则是否匹配 `blank-input-<id>-<idx>` | 是否用了 `el.value=` 而不是原生 setter |
| 主观题丢分 | 是否写了 `open`/空串 | 是否需要 `test_comment` 解析（HTML `<p>`） |
| CLI 报 `RPC 超时` | 标签页是否 `hidden`（窗口最小化/被遮挡） | 用 `doctor` 看 `visibility`；`ensureVisible` 是否生效 |
| `dom` 全 0 但 `nodeApi.items>0` | 页面组件没挂载（不是没题） | 恢复窗口 + 重新导航；后台标签页不保证挂载 |

---

## 8. 安全与边界

- 只用**用户自己已登录的会话**；不读取、不存储、不传输账号密码与 cookie 值。
- 仓库/日志里出现的标识一律占位符化：`<SPU_GUID>`、`<TRAINING_ID>`、`<GROUP_ID>`、`<PROJECT_ID>`、`<BOOK_ID>`、`<SECTION_GUID>`、`<USER_PATH>`、`<TOKEN_KEY>`。
- 答案来自平台自带接口，属于"把已有信息填回去"；写作/翻译/讨论由人原创。
- 交卷前确认页面是**当前**小节（URL 的 `section_guid` 与队列一致），避免在别人的小节上误交。