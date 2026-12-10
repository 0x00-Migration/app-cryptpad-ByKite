# CryptPad for Dopame OS

将开源端到端加密协同办公套件 CryptPad（`2026.5.1`）迁移到 Dopame OS。应用以单进程本地后端运行，所有加密文档、账户数据、配置与备份全部保存在 `ACDE_APP_DATA`，支持账户登录、富文本、电子表格、看板、双窗口实时同步、系统 Agent 语义与 13 个动作调用，并在顶部工作台新增四个办公辅助工具。

## 安装与构建

需要 Bun 1.4.5 和 acdev 1.2.3-ces.11。克隆仓库时同步拉取 `upstream` 子模块：

```bash
git clone --recurse-submodules --shallow-submodules https://github.com/0x00-Migration/app-cryptpad-ByKite.git
cd app-cryptpad-ByKite
bun install --frozen-lockfile
acdev check --platform linux
acdev build
```

`bun install` 会自动执行 `postinstall` 脚本（`scripts/prepare-cryptpad.ts`）：整理 `upstream/` 前后端资源到 `.dopame-build/`，下载并按 SHA-512 校验 OnlyOffice `v9.2.0.119+5` 压缩包（缓存在 `~/.cache/cryptpad-dopame/`，也可用 `CRYPTPAD_OO_ZIP` 指定本地缓存路径），裁剪非必需资源后打入 Dopame 适配补丁并打包工作台脚本。常用开发与验证命令：

```bash
acdev dev                          # 启动本地开发窗口
bun test ./tests/backend.test.ts   # 后端加密仓库、书签、模板、快照与诊断单元测试
acdev test e2e/cryptpad.e2e.ts     # 端到端测试（5 项核心功能、4 项新功能、13 个动作、冷重启与双轮复用）
```

## 原项目

- 办公套件主项目：<https://github.com/cryptpad/cryptpad>（版本 `2026.5.1`，`upstream/` 子模块固定在 commit `3b3bb6b28d570f747e03920d720fef152b8d26d4`）
- 电子表格引擎：<https://github.com/cryptpad/onlyoffice-editor>（`v9.2.0.119+5`，构建阶段校验 SHA-512 后解压）
- 许可证：AGPL-3.0-or-later（根目录 [LICENSE](LICENSE) 原样保留）

## 改了什么

所有上游源码补丁集中在 `scripts/prepare-cryptpad.ts`，`upstream/` 子模块保持只读。主要改动包括：

1. 单进程本地后端、跨进程 Netflux 同步与全量持久化（`src/app.ts`、`src/server.ts`、`src/dopame-api.ts`）
   - 将 HTTP 静态服务、Netflux WebSocket 协同信道与工作台接口合并到同一 Express 进程，监听 `127.0.0.1:3000`。
   - 原版通过 `child_process.fork` 拉起 `db-worker`，打包后易出现路径与生命周期问题；迁移后改为同进程加载，并将 `datastore`、`block`、`pins`、`blob`、`data` 以及工作台书签、快照目录全部映射到 `ACDE_APP_DATA`，安装目录零写入。
   - 在 `src/app.ts` 与 `lib/api.js` 之间加入跨进程 Netflux 消息中转（经 `ACDE_APP_DATA/dopame/.netflux-relay.jsonl` 广播，并同步清理 `channel_cache` 索引），确保宿主为多窗口分别启动独立后端进程时，富文本与看板仍能不刷新实时同步。
   - 在 `customize/application_config.js` 关闭外部问卷、隐私外链与远程版本检查，离线运行无外网报错。
2. 同源 WebView 沙箱与编辑器兼容补丁（`scripts/prepare-cryptpad.ts`）
   - 适配本地同源 `http://acde.local`：调整 `sframe-boot.js`、`sframe-common-outer.js` 与 `bounce/main.js` 的框架校验和页面跳转。
   - 将富文本编辑器 CKEditor 4 切为 `divarea` 模式并修正滚动容器，避免 WebView 内编辑区失焦或高度塌陷。
   - 为 OnlyOffice v9 补齐缺失格式图标并适配本地路径，保证 `/sheet/` 表格编辑与公式计算正常加载。
   - 将 `pad/links.js`、`common/inner/share.js`、`common/inner/sidebar-layout.js` 与 `sframe-common-outer.js` 中的 `window.open()` 替换为同窗口跳转或 `acde:open` 多窗口请求。
   - 修复新用户注册查重时 `common/common-login.js` 对预期 404 的冗余报错，以及 `sframe-common-outer.js` 对不存在的 `/<type>/templates.js` 发起 404 加载的问题。
   - 将 `kanban/app-kanban.less` 中空列拖放区域最小高度从 38px 提升至 64px，并在 `kanban/inner.js` 暴露受控桥接对象。
3. 顶部工作台与 `acde:actions` 桥接（`src/client-extensions/dopameShell.ts`、`dopameHub.ts`、`dopameActions.ts`、`inner-a11y.js`）
   - 挂载跟随 CryptPad 明暗主题（`CRYPTPAD_STORE|colortheme`）的顶部轻量工作台，并修正按钮与待插入模板提示栏的窄宽防折行样式。
   - 通过同源 `postMessage` 与 `#sbox-iframe` 内部编辑器通信：读取文档、看板与网盘状态，等待富文本 ChainPad 解锁后再注入内容，并实现全部 13 个 `acde:actions`。

### 已知限制

- 同源沙箱提示：本地容器使用单一源 `http://acde.local`，主窗口与编辑器 iframe 同源，`/checkup/` 页面会按上游检查规则提示同源沙箱告警，属于离线单源运行的架构限制。
- Office 格式转换（`x2t`）：明文 `http://acde.local` 不提供 `SharedArrayBuffer`，基于 WASM 的 `.xlsx`/`.docx`/`.pptx` 转换无法启用，文档与表格使用 CryptPad 原生加密格式保存与导入导出。
- OnlyOffice 资源裁剪：构建阶段移除了帮助动图、非英语词典及无法运行的 `x2t` 二进制；表格编辑、公式计算与保存不受影响。
- 多窗口能力依赖：「New Window」按钮和 `open_new_window` 动作依赖可选的 `open` 能力，单窗口模式下会提示当前环境不支持打开新窗口。

## 服务

- 应用内置后端：`src/server.ts`（Express + Netflux WebSocket + 本地加密仓库与工作台接口，监听端口 `3000`，由 Dopame OS 代理到 `http://acde.local`，生命周期 `app`）。
- 额外后台服务：`acde.config.jsonc` 中 `services` 为空，不依赖外部数据库、反向代理或独立 worker 进程。

## 核心功能怎么验

1. 注册、登出再登录并验证网盘留存
   - 在首页点击「Sign up」进入 `/register/`，填写用户名与密码并注册，确认密钥备份提示后进入 `/drive/`。
   - 新建文档存入 CryptDrive，点击右上角头像「Log out」，再到 `/login/` 用同一账号重新登录。
   - 预期：`/drive/` 中已存文档仍在；在 `/settings/#style` 切换深色主题并冷重启应用后，登录态和深色主题均保留。
2. 富文本排版与冷重启持久化
   - 点击顶部工作台「Rich Text」新建文档，输入正文并应用加粗（Bold）和项目符号列表（Bulleted List），点击右下角「STORE」存入 CryptDrive。
   - 冷重启应用后从 `/drive/` 重新打开。
   - 预期：文字内容、加粗样式和列表结构完整保留。
3. 同一文档双窗口实时同步
   - 在富文本文档页点击顶部右侧「New Window」（授权 `open` 能力）打开第二窗口。
   - 在窗口 1 输入新内容。
   - 预期：窗口 2 无需刷新，实时出现新增内容。
4. 电子表格数值与 `=SUM(...)` 公式持久化
   - 点击顶部工作台「Sheet」新建表格，在 `A1`、`A2`、`A3` 填入 `10`、`20`、`30`，在 `A4` 输入 `=SUM(A1:A3)` 回车显示 `60`。
   - 保存后冷重启应用并重新打开该表格。
   - 预期：`A1:A3` 数值与 `A4` 的 `=SUM(A1:A3)` 公式及结果 `60` 全部保留。
5. 看板新增列、新增卡片并跨列拖拽同步
   - 点击顶部工作台「Kanban」新建看板，点击「New Window」在第二窗口打开同一看板。
   - 在窗口 1 点击 `+` 新增一列，在 `To Do` 列新增卡片，并用鼠标把卡片拖拽到 `In progress` 列。
   - 预期：窗口 2 无需刷新，实时同步新列、新卡片和卡片所在列位置。

## 新功能

以下四个功能位于顶部工作台右侧按钮对应的抽屉面板（前端见 `src/client-extensions/dopameHub.ts`，后端见 `src/dopame-api.ts`）：

1. 文档书签与多窗口切换器（Docs）
   - 作用：桌面容器无浏览器地址栏，回找含长加密哈希的临时或匿名文档不便。该面板自动记录最近访问文档，支持固定书签、当前窗口打开或新窗口打开，索引保存在 `ACDE_APP_DATA`。
   - 怎么验：打开富文本或看板后点击顶部「Docs」并点「Pin Current Page」；切到其他页面后再点「Open Here」或「New Window」回到该文档。
2. 文档启动模板库（Templates）
   - 作用：内置 7 套常用模板（3 套富文本、2 套看板、2 套带 `=SUM` 公式表格），选中后打开对应编辑器并在右下角弹出待插入横幅：富文本和看板可一键写入结构化骨架，表格可一键复制制表符内容直接粘贴。
   - 怎么验：点击顶部「Templates」，选择 `Meeting Notes & Action Items` 或 `Sprint Delivery Board`；进入编辑器后点击右下角「Insert into Document」或「Insert into Board」，确认内容写入并同步。
3. 本地加密仓库快照与一键回滚（Vault Backup）
   - 作用：将 `ACDE_APP_DATA` 下全部加密仓库目录（`datastore`、`block`、`pins`、`blob`、`data`）打包为带 SHA-256 校验的时间点快照；恢复前自动先生成一份安全备份，防止误操作覆盖。
   - 怎么验：点击顶部「Vault Backup」，输入名称点击「Create Snapshot」查看文件数、体积与 SHA-256 摘要；点击「Restore」确认恢复，列表自动多出一条恢复前安全备份。
4. 存储与实时同步诊断面板（Health）
   - 作用：展示 WebSocket 连接状态与活跃信道数、OnlyOffice 引擎版本及 `ACDE_APP_DATA` 分桶文件数与占用空间，便于确认本地运行状态。
   - 怎么验：点击顶部「Health」，核对 Realtime WS 为 `Connected`、OnlyOffice Engine 为 `v9` 以及各存储桶统计，点击「Refresh Diagnostics」刷新数据。

## 总管

### 界面语义与可访问性

通过 `scripts/prepare-cryptpad.ts` 注入的 `inner-a11y.js`、`kanban/inner.js` 补丁以及顶部工作台语义标记，补齐了上游纯图标按钮的可访问名称：

- 为 `#sbox-iframe` 内部无文字按钮按图标类补充 `aria-label`（涵盖保存、分享、权限、菜单、新建、搜索、关闭、看板加列与视图切换）。
- 顶部工作台使用标准 `banner`、`navigation`、`toolbar`、`dialog` 与 `region` 地标，所有按钮均有明确可读名称。

### 声明的 `acde:actions`（共 13 个）

所有动作均在 `acde.config.jsonc` 声明，由 `src/client-extensions/dopameActions.ts` 注册。各动作与核心任务、测试数据及预期结果对应如下：

| 动作名 | 对应核心任务 / 场景 | 测试数据（JSON） | 预期结果 | 风险级别 |
| :--- | :--- | :--- | :--- | :--- |
| `get_workspace_status` | 读取当前视图、登录态与实时诊断（核心任务 1） | `{}` | 返回 `{ ok: true, output: { state, innerState, diagnostics } }`，含当前路径、文档类型与登录状态 | `readOnly` |
| `inspect_diagnostics` | 检查本地加密仓库、WebSocket 与 OnlyOffice 状态（新功能 4） | `{}` | 返回 WS 连接数、活跃信道、OnlyOffice `v9` 状态及 `ACDE_APP_DATA` 分桶字节数 | `readOnly` |
| `navigate_app` | 在主窗口切换至网盘、富文本、表格、看板或指定文档路径（核心任务 1–5） | `{"target": "pad"}` | 返回 `{ ok: true, output: { navigatedTo: "pad" } }`，窗口跳转至目标视图 | `risky` |
| `open_new_window` | 打开第二窗口实现双窗口协同（核心任务 3/5） | `{}` | 通过 `acde:open` 拉起指向当前加密文档的第二窗口，返回 `{ openedVia: "acde:open", path }` | `risky` |
| `list_bookmarks` | 读取已固定书签与最近访问文档（新功能 1） | `{}` | 返回 `{ ok: true, output: { bookmarks: [...] } }`，列出已保存文档路径与标题 | `readOnly` |
| `save_bookmark` | 固定当前加密文档到书签索引（新功能 1） | `{"title": "Q4 Launch Plan", "pinned": true}` | 持久化书签到 `ACDE_APP_DATA` 并返回新建 `bookmark` 对象 | `risky` |
| `list_templates` | 列出内置富文本、看板与表格模板（新功能 2） | `{"appType": "pad"}` | 返回 `{ ok: true, output: { templates: [...] } }`，包含 `pad-meeting-notes` 等模板定义 | `readOnly` |
| `launch_template` | 暂存指定模板并打开对应编辑器（新功能 2） | `{"templateId": "pad-meeting-notes", "navigate": true}` | 跳转目标编辑器并在右下角弹出待插入横幅，返回 `{ template, launchedPath }` | `risky` |
| `edit_rich_text` | 向当前富文本文档写入标题、加粗和项目符号列表并同步（核心任务 2/3） | `{"heading": "Weekly Sync", "text": "Synced across windows.", "boldText": "Action items", "bulletItems": ["Review budget", "Ship release"]}` | 文档正文写入格式化内容并通过 Netflux 同步至已打开的其他窗口 | `risky` |
| `manage_kanban` | 在当前看板新增列、新增卡片或跨列移动卡片（核心任务 5） | `{"operation": "add_card", "columnTitle": "To Do", "cardTitle": "Verify sync"}` | 目标列新增对应卡片（或执行加列/移卡），另一窗口无需刷新实时同步 | `risky` |
| `create_vault_snapshot` | 创建带 SHA-256 校验的加密仓库快照（新功能 3） | `{"label": "before-edit", "note": "checkpoint"}` | 打包本地加密仓库并返回含 `snapshotId`、文件数、大小和 `sha256` 的记录 | `risky` |
| `list_vault_snapshots` | 列出全部本地加密仓库快照（新功能 3） | `{}` | 返回 `{ ok: true, output: { snapshots: [...] } }`，按时间列出已保存快照 | `readOnly` |
| `restore_vault_snapshot` | 回滚指定加密仓库快照（高风险，先生成安全备份）（新功能 3） | `{"snapshotId": "<create_vault_snapshot 返回的 snapshotId>"}` | 触发系统破坏性操作审批；确认后自动生成安全备份并将仓库恢复至指定快照 | `risky`（`destructive: true`） |

可通过 `acdev test e2e/cryptpad.e2e.ts` 或在运行期执行 `acdev action cryptpad <action_name> '<json>'` 验证全部动作。

## AI 工具

本次迁移的架构改造、同源与跨进程同步方案、虚拟机真机排查及最终验收由开发者本人主导，期间借助 Gemini 辅助进行上游代码分析、局部补丁与测试样板编写以及文档整理。
