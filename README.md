# jiaowoxue-killer

> 教材出版服务平台（交我学 / `sjtus.cn` 阅读平台）在线作业自动化 Skill：读接口拿标准答案 → 浏览器内填答 → 交卷 → 读分 → 逐节推进。
> 只做"把已知答案准确地写进网页"这件事，判断题、写作题、翻译题要么走参考答案，要么由人写原创内容。

## 适用环境（先看这一段，不满足就别装）

| 项目 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 10/11 | 脚本与桥接命令按 Windows 路径写；macOS/Linux 需自行改路径 |
| 浏览器 | Microsoft Edge / Chrome（真实用户配置，已登录） | 依赖 `edge-browser-control` skill 的本地桥接，用你**已登录的会话**，不碰账号密码 |
| 传输层（**必装**） | [agent-edge-bridge](https://github.com/ziui1008/agent-edge-bridge) | 本地桥 `127.0.0.1:9224`(HTTP RPC) / `9223`(WS) + MV3 扩展；用你已登录的 Edge 求值。装了它，DSH 的 `edge_*` MCP 工具才有后端 |
| 宿主（任选） | DeepSeek Harness（DSH）或裸 Node ≥ 18 | DSH 走 `mcp__edge__edge_*`；裸 Node 走 `node scripts/jx.mjs`（自带桥客户端自动探测） |
| 会话 | 已在该平台**登录**且能打开任意小节 | 未登录会在自检第一步失败 |
| 网络 | 可直连 `api3.readoor.cn`、`mpf.readoor.cn`、`sjtus.cn` | 企业代理/校园网拦截时接口会 403/超时 |
| 页面语言 | 中文界面 | 交卷按钮、弹窗文本按中文匹配（`交卷`、`确定`） |

**不适用**：需要上传图片作答的小节、题干在平台上为空的题目、纯听力题（听力请配 `audio-transcribe` skill）。

## 安装依赖：agent-edge-bridge（必装）

```bash
git clone https://github.com/ziui1008/agent-edge-bridge.git
cd agent-edge-bridge && npm start          # 起桥：HTTP 9224 / WS 9223（保持窗口开着）
# Edge → edge://extensions → 开发者模式 → 加载已解压的扩展 → 选 agent-edge-bridge/extension
# 升级 bridge 版本后：先停旧桥进程再重启，并在 edge://extensions 点击扩展上的「重新加载 🔄」；
# 若自写脚本调 v1.6.0 的 client.shot()，注意其返回 { buf: Buffer, ... }，需自行 fs.writeFileSync 落盘。
```

校验（本仓库自带，一条命令）:

```bash
node scripts/jx.mjs health
# {"ok":true,"name":"agent-edge-bridge","version":"1.6.0","httpPort":9224,"wsPort":9223,
#  "extensionConnected":true,"extensionCount":1}
# [PASS] agent-edge-bridge 就绪
```

客户端探测顺序：`$AE_BRIDGE_CLIENT` → `%USERPROFILE%\.agents\skills\edge-browser-control\runtime\bridge\client.mjs` → `~/agent-edge-bridge/bridge/client.mjs`。
本仓库**不修改** agent-edge-bridge，只消费其公开 RPC（`eval` / `tabs.list` / `tab.create` / `tab.activate` / `tab.keepAwake` / `cdp` / `health`）。

## 部署后第一件事：环境自检（必须通过才能继续）

```text
1) 在 DSH 里加载本 skill
2) 打开任意一个作业小节（viewer 页面）
3) 依次执行 scripts/doctor.js（见 SKILL.md 第 0 节）
4) 看到 RESULT: PASS 才继续；FAIL 按提示修，不要跳过
```

自检覆盖：桥接可用性 → 登录态 / localStorage token → 当前小节归属（spu/training/group/project）→ `testpaper/info` 接口返回题目 → 页面关键选择器（`.test-item`、`.answer-sheet-submit`、`input.blank-input`）→ 交卷按钮可点性。

## 本机验证记录（2026-12-10）

以下结果来自真实登录态、真实小节，不是纸面说明：

| 项目 | 结果 |
|---|---|
| `doctor.js` 在小节 `Unit3-Reading1`、`Unit3-Listening1` | `RESULT: PASS`（meta/token/api/dom/submit 全绿，接口返回 10 道题） |
| `fill.js` 在 `Unit3-Listening1` 实跑 | 填空 `10/10`，首空写入 `credit`（`test_answer` 嵌套数组解析正确） |
| 无参考答案题（`test_comment = open`） | 被识别并跳过，`ok=false` 提示人工原创，不会写入垃圾答案 |
| `submit.js` | 已在 30+ 小节生产使用，交卷→读分→台账链路稳定 |
| 已修正的坑 | `b/qbs/testpaper/info` 真实路径、卷子 group 取 `ag` 而非 `group_id`、eval 安全（无顶层 return）、单次 eval < 15s |
| CLI 路径（`jx.mjs`） | `health/tabs/doctor/fill` 实跑通过；`fill` 在 6 个简答题小节返回 `6/6`（`taPrefilled` 识别已有人工作答） |
| 后台标签页兼容性（本次修复） | 修复前：hidden 标签页里页面内 `setTimeout` 不触发 → `RPC 超时 15000ms: cdp`，doctor 直接卡死。修复后：`doctor` 在 `visibility:hidden` 下仍返回结果（页面内跳过 api，改由 Node 侧校验，`nodeApi.items=7`） |

### 与 agent-edge-bridge 的兼容性修复（2026-12-10）

| 问题 | 根因 | 修复（全部在本仓库，未改桥） |
|---|---|---|
| 后台标签页 eval 必超时 | Chrome 对 `hidden` 标签页做深度节流，页面内 `setTimeout` 可能**永不触发**，页面内 `await` 直接挂死 | 取数搬到 Node 侧（`globalThis.JX_ANSWERS` 注入）；`submit.js` 提供无定时器的 `JX_STEP('click'/'ok'/'read')`，等待改在 Node `sleep` |
| 明明窗口开着却 `visibility:hidden` | 窗口最小化/被完全遮挡时 Chrome 判定 occluded，rAF 停、组件不挂载 | `ensureVisible()`：`tab.activate` → `Page.setWebLifecycleState('active')` → `Emulation.setFocusEmulationEnabled(true)` → Win32 `ShowWindowAsync(hwnd, 9)` 恢复窗口 |
| CLI 退出时报 libuv 断言 | 退出时 HTTP 连接池仍开着 | 退出前 `client.closeHttpPool()` |
| 单次 eval 反复重试把 20s 预算吃光 | 桥默认 `retry:2` | CLI 统一 `retry:0` + 短超时（12s） |

## 目录

| 文件 | 作用 |
|---|---|
| `SKILL.md` | 完整 SOP：自检、接口、填充规则、交卷时序、全部踩过的坑 |
| `scripts/doctor.js` | 页面内自检，返回 PASS/FAIL 报告 |
| `scripts/fill.js` | 页面内填充（单选 / 填空 / 主观题），无 sleep，单次调用 < 2s |
| `scripts/submit.js` | 页面内交卷 + 读分 + 推进队列 |
| `scripts/jx.mjs` | **CLI（推荐）**：`health/tabs/open/doctor/fill/submit/run/queue`，Node 侧取数 + 可见性自愈 |
| `scripts/drive.js` | 页面内队列驱动：`NEXT()` 跳下一节、`RUN()` 组合 fill+submit |
| `config.example.json` | 占位配置：接口域名、company_id、spu/training/group/project、token 键名 |

## 快速开始

```bash
# 1. 复制配置并填你自己的值（全部是占位符，仓库里不含任何真实值）
cp config.example.json config.json

# 2. 部署到 DSH 的 skills 目录（Windows）
xcopy /E /I jiaowoxue-killer "%USERPROFILE%\.agents\skills\jiaowoxue-killer"
```

两条路都行：

```bash
# A. CLI（无人值守；自动 focus + Node 侧取数）
node scripts/jx.mjs tabs
node scripts/jx.mjs doctor --tab <TAB_ID> --config config.json
node scripts/jx.mjs run    --tab <TAB_ID> --config config.json   # fill + submit

# B. MCP（在 DSH 会话里逐节交互）
#    edge_eval 执行 scripts/doctor.js → fill.js → submit.js 的内容
```

PASS 后再按 `SKILL.md` 的"三调用流水线"推进。

## 设计原则

1. **先自检，后动手**：环境不通过就停下，避免半途交了一份空白卷。
2. **短调用 + 零定时器**：桥接 eval 有 20 秒硬超时，且后台标签页的定时器会被节流；等待一律放调用方（Node 侧），页面内只做零等待 DOM 操作。
3. **不猜答案**：单选/填空一律取接口里的参考答案；接口没有答案的题（讨论、写作、翻译）由人原创，不用"open""略"之类占位串。
4. **不覆盖更好成绩**：重做前先确认当前分数，避免把 100% 刷成低分。

## 隐私

仓库与 skill 内**不含**：账号、密码、cookie、token、个人 `spu_guid`/`training_id`、带用户 ID 的 URL。所有标识都是占位符，运行时从你自己的登录态读取。

## License

MIT