# CryptPad for Dopame OS

把开源端到端加密协同办公套件 CryptPad（`2026.5.1`）迁移到 Dopame OS。应用以单进程本地后端运行，所有加密文档、账户数据、配置与备份都存放在 `ACDE_APP_DATA`，支持账户登录、富文本、电子表格、看板、双窗口实时同步、系统 Agent 语义与动作调用，并在顶部工作台新增四个常用办公辅助工具。

## 安装与构建

需要 Bun 1.4.5 和 acdev 1.2.3。克隆仓库时同步拉取 `upstream` 子模块：

```bash
git clone --recurse-submodules --shallow-submodules https://github.com/0x00-Migration/app-cryptpad-ByKite.git
cd app-cryptpad-ByKite
bun install --frozen-lockfile
acdev check --platform linux
acdev build
```

`bun install` 会自动运行 `postinstall` 脚本（`scripts/prepare-cryptpad.ts`）：把 `upstream/` 静态页面与后端库整理到 `.dopame-build/`，下载并按 SHA-512 校验 OnlyOffice `v9.2.0.119+5` 压缩包（缓存于 `~/.cache/cryptpad-dopame/`，也可通过环境变量 `CRYPTPAD_OO_ZIP` 指定本地缓存路径），裁剪多余体积后打入 Dopame 适配补丁并打包顶部工作台脚本。日常开发与测试命令：

```bash
acdev dev                          # 启动本地开发窗口
bun test ./tests/backend.test.ts   # 后端加密仓库、书签、模板、快照与诊断接口单测
acdev test e2e/cryptpad.e2e.ts     # 全流程端到端测试（5 项核心功能、4 项新功能、13 个动作、冷重启、双轮复用）
```

## 原项目

- 办公套件主项目：<https://github.com/cryptpad/cryptpad>（版本 `2026.5.1`，`upstream/` 子模块固定在 commit `3b3bb6b28d570f747e03920d720fef152b8d26d4`）
- 电子表格编辑引擎：<https://github.com/cryptpad/onlyoffice-editor>（`v9.2.0.119+5`，构建阶段校验 SHA-512 后按需解压）
- 许可证：AGPL-3.0-or-later（根目录 [LICENSE](LICENSE) 原样保留）

## 改了什么

所有上游代码补丁集中在 `scripts/prepare-cryptpad.ts`，`upstream/` 子模块保持只读未改动。主要改动包括：

1. 单进程本地后端与全量持久化（`src/app.ts`、`src/server.ts`、`src/dopame-api.ts`）
   - 将 CryptPad HTTP 静态服务、Netflux WebSocket 协同信道以及 Dopame 工作台接口统一运行在同一个 Express 进程内，监听 `127.0.0.1:3000`。
   - 原版通过 `child_process.fork` 启动 `db-worker`，在打包环境容易出现子进程路径和生命周期异常；迁移后改为同进程加载，并把 `datastore`、`block`、`pins`、`blob`、`data` 以及工作台书签、快照目录全部映射到 `ACDE_APP_DATA`，安装目录零写入。
   - 在 `customize/application_config.js` 关闭外部问卷、隐私政策外链和远程版本探测，保证本地离线运行不产生多余外网报错。
2. 同源 WebView 沙箱与编辑器兼容补丁（`scripts/prepare-cryptpad.ts`）
   - 适配 Dopame OS 本地同源地址 `http://acde.local`：调整 `sframe-boot.js`、`sframe-common-outer.js` 与 `bounce/main.js` 的框架校验和页面跳转，消除嵌套 iframe 加载阻塞。
   - 将富文本编辑器 CKEditor 4 切换为 `divarea` 模式并修正滚动容器，避免在本地 WebView 中出现嵌套编辑区失焦或高度塌陷。
   - 为 OnlyOffice v9 补齐缺失的格式图标资源并适配本地加载路径，确保 `/sheet/` 表格编辑与公式求值正常启动。
   - 替换 `pad/links.js`、`common/inner/share.js`、`common/inner/sidebar-layout.js` 与 `sframe-common-outer.js` 中的 `window.open()` 调用，统一改为同窗口导航或 `acde:open` 多窗口请求。
   - 修复两处上游在无害探测阶段触发的浏览器 `console.error`：新用户注册查重时 `common/common-login.js` 对预期 404 的错误打印，以及 `sframe-common-outer.js` 对不存在的 `/<type>/templates.js` 发起 404 脚本加载。
   - 调整 `kanban/app-kanban.less` 中空列拖放区域最小高度（38px 提升至 64px），并在 `kanban/inner.js` 暴露受控桥接对象，降低跨列拖拽落空概率。
3. 顶部工作台与 `acde:actions` 桥接（`src/client-extensions/dopameShell.ts`、`dopameHub.ts`、`dopameActions.ts`、`inner-a11y.js`）
   - 在外层页面挂载轻量工作台导航栏，自动跟随 CryptPad 明暗主题（`CRYPTPAD_STORE|colortheme`）切换配色，并随页面跳转记录最近文档。
   - 通过同源 `postMessage` 与 `#sbox-iframe` 内部编辑器通信：读取当前文档/看板/网盘状态、等待富文本 ChainPad 解锁（`contenteditable="true"`）后再注入模板或正文，并实现全部 13 个 `acde:actions`。

### 已知限制

- 同源运行沙箱提示：Dopame 本地容器使用单一源 `http://acde.local`，主窗口与编辑器 iframe 同源，`/checkup/` 页面会按上游安全检查规则给出同源沙箱警告，这是离线本地桌面运行的架构限制。
- Office 格式转换（`x2t`）：明文 `http://acde.local` 不提供 `SharedArrayBuffer`，上游基于 WASM 的 `.xlsx`/`.docx`/`.pptx` 导入导出转换无法启用，表格与文档使用 CryptPad 原生 `.bin` 格式持久化与导入导出。
- OnlyOffice 资源裁剪：为控制安装包体积，构建脚本移除了 OnlyOffice 帮助动图、非英语词典及无法运行的 `x2t` 二进制；表格编辑、公式计算与保存不受影响。
- 多窗口能力依赖：顶部「New Window」按钮和 `open_new_window` 动作依赖可选的 `open` 能力，在支持多窗口的 Dopame 桌面环境可直接打开第二窗口，单窗口模式下会提示当前环境不支持打开新窗口。

## 服务

- 应用内置后端：`src/server.ts`（Express + Netflux WebSocket + 本地加密仓库与工作台接口，监听端口 `3000`，由 Dopame OS 代理到 `http://acde.local`，生命周期 `app`）。
- 额外后台服务：`acde.config.jsonc` 中 `services` 为空，不依赖外部数据库、反向代理或独立 worker 进程。

## 核心功能怎么验

1. 注册账户并登录，退出后重新登录，网盘文档保留
   - 在首页点击「Sign up」进入 `/register/`，填写用户名和密码，勾选条款并点击注册，在密钥备份提示框确认后进入 `/drive/`。
   - 创建任意文档并存入 CryptDrive，然后点击右上角用户头像选择「Log out」，进入 `/login/` 使用同一用户名和密码重新登录。
   - 预期：登录后重新进入 `/drive/`，之前存入的文档仍在列表中；若在 `/settings/#style` 修改了深色主题，完整关闭并冷重启应用后登录态与主题设置同样保留。
2. 创建富文本文档并应用加粗与项目符号列表，重启后从网盘重新打开仍完整保留
   - 点击顶部工作台「Rich Text」（或从网盘新建 Rich text），在文档中输入正文，选中文字应用加粗（Bold）并插入项目符号列表（Bulleted List），点击右下角「STORE」存入 CryptDrive。
   - 完全关闭应用并重新启动，从 `/drive/` 打开该文档。
   - 预期：文档文字、加粗样式和列表结构完整保留。
3. 同一账号双窗口打开同一文档，一侧输入另一侧实时出现
   - 在已打开的富文本文档中点击顶部右侧「New Window」（首次授权 `open` 能力），第二个窗口自动打开同一文档。
   - 在窗口 1 继续输入文字。
   - 预期：窗口 2 无需刷新，实时显示新输入的文字。
4. 创建电子表格输入数字与 `=SUM(...)` 公式，重启后数据与计算结果保留
   - 点击顶部工作台「Sheet」新建电子表格，在 `A1`、`A2`、`A3` 依次输入 `10`、`20`、`30`，在 `A4` 输入 `=SUM(A1:A3)` 回车确认显示 `60`。
   - 等待保存完成后记下链接或存入网盘，完全关闭应用冷重启后重新打开该表格。
   - 预期：`A1:A3` 原始数值以及 `A4` 的 `=SUM(A1:A3)` 公式与结果 `60` 均保留。
5. 创建看板新增列和卡片并跨列拖拽，第二窗口实时同步
   - 点击顶部工作台「Kanban」新建看板，点击「New Window」在第二窗口打开同一看板。
   - 在窗口 1 点击 `+` 新增一列，在 `To Do` 列新增一张卡片，再用鼠标把一张卡片拖拽到 `In progress` 列。
   - 预期：窗口 2 无需刷新，实时看到新增列、新增卡片以及拖拽后的新列归属。

## 新功能

以下四个功能集中在顶部工作台右侧按钮对应的侧拉抽屉内（前端实现见 `src/client-extensions/dopameHub.ts`，后端接口见 `src/dopame-api.ts`）：

1. 文档书签与多窗口切换器（Docs）
   - 作用：CryptPad 文档链接包含长加密哈希，在桌面应用无地址栏的界面下再次找回匿名/临时文档或并排打开第二个窗口不够方便。本功能自动记录最近访问文档，支持一键固定书签、当前窗口打开或在第二窗口打开，书签索引保存在 `ACDE_APP_DATA`。
   - 怎么验：打开任意富文本或看板文档后点击顶部「Docs」，点击「Pin Current Page」固定当前文档；切换到其他页面后再打开「Docs」，点击「Open Here」或「New Window」回到该文档。
2. 文档启动模板库（Templates）
   - 作用：新建空白会议纪要、设计评审 RFC、迭代看板或预算表时每次都要重复搭骨架。本功能内置 7 套常用模板（3 套富文本、2 套看板、2 套带 `=SUM` 公式的表格），点击后跳转目标编辑器并在右下角弹出待插入横幅：富文本与看板可一键写入结构化内容，表格可一键复制制表符内容直接粘贴。
   - 怎么验：点击顶部「Templates」，选择 `Meeting Notes & Action Items` 或 `Sprint Delivery Board` 打开；进入编辑器后点击右下角悬浮横幅中的「Insert into Document」或「Insert into Board」，验证结构化内容直接写入文档并同步。
3. 本地加密仓库快照与一键回滚（Vault Backup）
   - 作用：端到端加密文档一旦误删或误改难以从服务端恢复。本功能可将 `ACDE_APP_DATA` 下全部加密仓库目录（`datastore`、`block`、`pins`、`blob`、`data`）打包为带 SHA-256 摘要校验的时间点快照；执行恢复前会自动先生成一份安全备份，避免误操作覆盖当前数据。
   - 怎么验：点击顶部「Vault Backup」，填写快照名称后点击「Create Snapshot」，列表中显示文件数、大小和 SHA-256 摘要；点击已有快照旁的「Restore」并确认，验证恢复成功且列表自动多出一条恢复前安全备份。
4. 存储与实时同步诊断面板（Health）
   - 作用：本地运行加密办公套件时，用户和排障人员难以直观确认 WebSocket 协同连接、OnlyOffice 引擎状态及磁盘占用。本面板实时展示 WebSocket 连接数与活跃信道数、OnlyOffice 可用版本、`ACDE_APP_DATA` 分目录文件数与字节数，以及本地运行模式说明。
   - 怎么验：点击顶部「Health」，核对 Realtime WS 显示 `Connected`、OnlyOffice Engine 显示 `v9` 以及 `ACDE_APP_DATA` 目录下各桶的统计数值，点击「Refresh Diagnostics」刷新实时数据。

## 总管

### 界面语义与可访问性

通过 `scripts/prepare-cryptpad.ts` 注入的 `inner-a11y.js`、`kanban/inner.js` 补丁以及顶部工作台语义标记，补齐了上游纯图标控件的可访问名称：

- 为 `#sbox-iframe` 内部无文字按钮按 FontAwesome/CryptPad 图标类自动补充 `aria-label`（包括保存、分享、权限、菜单、新建、搜索、关闭、看板加列与紧凑/展开视图切换等）。
- 顶部工作台使用标准 `banner`、`navigation`、`toolbar`、`dialog` 与 `region` 地标，所有操作按钮均具备明确可读名称，已通过 `acdev` 语义树快照和 DOM 无障碍检查。

### 声明的 `acde:actions`（共 13 个）

所有动作均在 `acde.config.jsonc` 声明，并在 `src/client-extensions/dopameActions.ts` 通过 `acde:actions` 的 `handle()` 注册：

- 状态与诊断：`get_workspace_status`、`inspect_diagnostics`
- 导航与多窗口：`navigate_app`、`open_new_window`
- 书签与模板：`list_bookmarks`、`save_bookmark`、`list_templates`、`launch_template`
- 编辑器直写操作：`edit_rich_text`、`manage_kanban`
- 加密仓库快照：`create_vault_snapshot`、`list_vault_snapshots`、`restore_vault_snapshot`

可通过 `acdev test e2e/cryptpad.e2e.ts` 或 `acdev action cryptpad <action_name>` 验证全部动作。

## AI 工具

本次迁移使用 Antigravity（基于 Gemini 模型）辅助完成 CryptPad 单进程后端改造、同源 WebView 与 CKEditor/OnlyOffice 兼容补丁、顶部工作台四个新功能开发、无障碍语义与 `acde:actions` 接入、界面视觉排查以及全流程端到端测试编写。
