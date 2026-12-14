import { wrapWithGate } from '../destructive.js';
const KNOWLEDGE_BASE = {
    overview: `### 🧭 DSH GitHub Flow 工具箱全景导航

本插件提供面向 DeepSeek Harness 的原生 GitHub 协作与智能体基础设施工具矩阵：

| 工具名称 | 核心职责 | 典型调用场景 |
| :--- | :--- | :--- |
| \`github_pr\` | Pull Request 管理、审查与本地检出 | 查看 PR 列表/详情、比对 diff、本地检出代码验证、检查 CI 状态、执行带确认合并 |
| \`github_issue\` | Issue 任务追踪与分支开发关联 | 筛选待办议题、追加评论、编辑标题/标签、从 Issue 一键切出关联开发分支 |
| \`github_run\` | Actions 构建排查与工作流管理 | 查看构建列表、提取失败日志 (log_failed)、重新触发、手动触发 workflow_dispatch、启停工作流、下载构建产物 |
| \`github_repo\` | 仓库元数据、Fork 同步与全局检索 | 查看仓库与 topics、一键拉平 Fork (sync)、检索代码/仓库/Issue/PR/提交、免 clone 读取任意文件与目录 |
| \`github_api\` | 原生 GitHub REST/GraphQL 逃生门 | 调用任意端点、获取原始文件字节 (raw)、支持自动翻页 (paginate) |
| \`github_release\` | 版本发布与构建资产交付 | 查看发版历史、自动生成 Release Notes、上传 .tgz 等构建产物 |
| \`github_secret\` | CI/CD 密钥与变量管理 | 查看 NPM_TOKEN 等密钥清单、经 stdin 安全写入密文、删除密钥；kind:'variable' 管理明文变量（set/get/delete） |
| \`github_skill\` | 跨 Agent 开源 Skills 生态发现与维护 | 检索/预览/安装 GitHub 上的 Agent Skills（gh preview 特性）；\`publish\` 规范自检与发布、\`update\` 检查并同步更新已安装技能 |
| \`github_label\` | 标签体系管理与跨仓库克隆 | 查看标签列表、创建/编辑标签、从源仓库一键 clone 标签体系、删除标签（需 confirm） |
| \`github_ruleset\` | 分支保护规则与策略诊断 | 检查分支适用的合并策略规则 (check)、查看规则集列表与详情，权威回答“PR 为何无法合并” |
| \`github_cache\` | Actions 构建缓存盘点与安全清理 | 查看缓存列表与体积占用、按 ID/Key 删除指定缓存、删除缓存（三态均需 confirm） |
| \`github_gist\` | 代码片段与调试日志分享治理 | 查看 Gist 列表与代码正文、创建 Secret/Public 代码片段、编辑与物理删除（需 confirm） |
| \`github_status\` | 跨仓库待办与动态聚合看板 | 账号维度汇总指派给我的 Issue/PR、等待评审、被 @提及 以及订阅仓库近期动态 |
| \`github_agent_task\` | 云端智能体编码任务会话治理 | 查阅已分派任务列表、检视任务状态与会话日志、向云端 Agent 发起新编码重构任务 |
| \`github_discussion\` | 团队技术讨论与开源社区 RFC 闭环 | 浏览讨论列表、检视正文与评论楼层、发起新讨论、编辑正文与追加回复 |
| \`github_project\` | Projects v2 项目看板与任务规划 | 查阅项目列表/详情、浏览看板条目 (Items)、添加 Issue/PR 到看板、创建草稿任务与删除条目 |
| \`github_codespace\` | 云端远程开发环境管控 (MVP) | 查阅运行中实例、检视机器规格配置、停机防计费 (stop)、安全销毁环境 (delete，需 confirm) |
| \`github_task\` | **任务级原语**（一次调用完成一件完整的事） | 审一个 PR（元数据 + diff + CI + 仓库规则，可选写回行级评注）、诊断一次 CI 失败（定位 job/step + 日志锚点）、准备一次发版（Conventional Commits 归类 + SemVer + notes 草稿）；默认只读 |
| \`github_help\` | 路由导航、官方语法速查与故障自愈 | 遇到不确定的操作、搜索语法或接口报错时查询用法与诊断配方；\`topic:'audit'\` 查写操作审核与本地操作记录的全部规则 |

💡 **使用准则**：优先调用高层语义工具（pr / issue / run / repo / release / secret）；当高层工具无法满足特殊接口需求时，再降级使用 \`github_api\`。
🛡️ **写操作会被审核拦住**：\`github_pr\` / \`github_issue\` 的写操作（共 21 个写 action）可能先弹 DSH 官方审核窗，用户批准才真正执行；被拒绝时工具当场失败并把「先确认意图、不要重试」交回给你。\`confirm: true\` **不豁免**审核。每一次写操作还会在本地留一条可查、可删、可导出的记录（含当时提交的正文原文）。档位 / 规则 / 记录位置见 \`github_help(topic: 'audit')\`。
📄 **长正文走文件，别塞进 body**：正文/发版说明/请求体/prompt 若已经写成本地 md 文件，直接用 \`body_file\` / \`notes_file\` / \`input_file\` / \`prompt_file\` 指向它，不要把全文内联——插件读文件、正文经 stdin 交给 gh，既不占模型上下文，也不会撞上 Windows 的命令行长度上限。
📊 **规模口径**：19 个工具 / 107 个业务 action（不含 \`github_help\` 的 23 个查询主题与 \`github_api\` 的 4 个 HTTP method——它们不是业务动作）。
🔐 **面板访问边界（0.9.0 起）**：面板的 HTTP 路由只接受已认证的 DSH 所有者（\`owner\`）——这是 DSH 的身份，不是 GitHub 仓库 owner。新宿主复用 WebServer 已认证的 Peer；旧宿主由插件调用 \`connection.admit\`。无法认证时 401/503，越权 403；拒绝发生在读取请求体与调用 \`gh\` 之前。最低 DSH 版本 \`0.2.2-rc.5\`；CLI / TUI 不依赖 Web 服务。
🧱 **写入口只有工具**：创建 PR / Issue 请走 \`github_pr\` / \`github_issue\`；旧面板的 \`create_pr\` / \`create_issue\` HTTP 快捷请求已移除。\`read_only\` 除了在工具层剪掉写 action，还会禁止面板切分支、修改默认仓库。
💬 **人类指令**：聊天框支持 \`/gh status\`（大盘看板）、\`/gh upgrade\`（一键升级插件）、\`/gh help\`（快捷帮助）。
🖥️ **可视化工作台**：最左侧 Octocat 图标打开全景驾驶舱（5 标签：本地工作区 / 我的仓库 / Pull Requests / 待办 Issues / 组织（只读））；每个会话右侧栏有 5 个 Tab（Git / 未提交 / PR / Issues / Actions）。PR、Issue、Actions 三类卡片点击均可在线查看详情（Actions 为 job / step 树 + 按需失败日志），无需跳浏览器；提交详情里的「文件变更统计」与未提交清单里的文件均可弹窗预览该文件的 Unified Diff（整包补丁按文件切分、重命名路径自动归一、超长补丁按文件边界截断）。
🗺️ **命令对照**：不确定某 gh 命令对应哪个工具？\`github_help(topic: 'mapping')\` 查询完整映射表（含未覆盖域的 API 引导）。`,
    pr: `### 🔀 github_pr 详细操作指南

- **查看列表**: \`github_pr(action: 'list', state: 'open' | 'closed' | 'merged' | 'all', limit: 20, author: '@me')\`
- **下载并查看 PR 图片**: \`github_pr(action: 'view_images', pr_number: 123)\`
  - 提取范围覆盖 PR 正文 + 评论，经 gh api 下载（UI 变更对比图、复现截图等）到本地并以图片内容块返回，Agent 审查时可直接看图；魔数校验 + 字节护栏与 Issue 侧一致。
  - **按 URL 精准获取**: 附加 \`image_urls: [...]\` 只下载指定图片；触达目录上限时返回 remaining 清单可分批续传（与 Issue 侧用法完全一致）。
- **本地检出代码**: \`github_pr(action: 'checkout', pr_number: 123)\`
  - 自动切换到本地分支并拉取最新提交，非常适用于 Agent 在本地沙箱中跑单元测试验证 PR 改动。
- **差异比对**: \`github_pr(action: 'diff', pr_number: 123, stat_only: true)\`
  - 对于大 PR，强烈建议先开启 \`stat_only: true\` 查看改动文件概览，防止超大 diff 触发截断或撑爆上下文。
- **检查冲突状态**: \`github_pr(action: 'status')\`
  - 查看当前分支关联 PR 的 merge conflict 状态。
- **安全合并**: \`github_pr(action: 'merge', pr_number: 123, confirm: true, merge_method: 'squash', delete_branch: false)\`
  - 高危操作必须显式附带 \`confirm: true\`；若未传将返回拦截警告与待合并影响报告。
- **Draft 切换**: \`github_pr(action: 'ready', pr_number: 123)\`；反向转回 Draft 附加 \`undo: true\`
- **反向提交**: \`github_pr(action: 'revert', pr_number: 123, confirm: true)\`
  - 在远端创建反向提交与新 PR（非本地操作），需 confirm。
- **分支落后自愈**: \`github_pr(action: 'update_branch', pr_number: 123)\`
  - 将基准分支最新提交同步进 PR 分支，解决「分支落后需更新」的 CI 门禁失败。
- **上传本地附件/图片**: \`github_pr(action: 'create', title: 'UI 重构', body: '对比图如下', attach_images: ['./before.png', './after.png'])\`
  - 需 gh ≥ 2.99；支持 create/edit/comment 动作，单批上限 50 个文件，禁止网络 URL，与 view_images 对称闭环。
- **长正文走本地文件**: \`github_pr(action: 'create', title: '重构方案', body_file: './PR_BODY.md')\`
  - \`body_file\` 与 \`body\` 二选一，适用于 create/edit/comment/review 四个动作（review 的行级评注走 REST，正文同样可由文件提供）；相对路径按当前工作区解析，文件必须是合法 UTF-8（GBK/ANSI 会明确报错），正文上限 65,536 字符；插件读文件后经 \`--body-file -\` 走 stdin，正文不进模型上下文。
- **追加评论与编辑**: \`github_pr(action: 'comment', pr_number: 123, body: 'LGTM'); github_pr(action: 'edit', pr_number: 123, body: '更新后的描述')\`
  - 两者同样支持 \`attach_images\` 附件通道。`,
    issue: `### 🎯 github_issue 详细操作指南

- **筛选 Issue**: \`github_issue(action: 'list', state: 'open' | 'closed' | 'all', labels: ['bug'], assignees: ['octocat'], limit: 20)\`
- **查看 Issue 附带截图**: \`github_issue(action: 'view', issue_number: 42)\`
  - 返回正文中的图片 URL 清单（用户拖拽上传的报障截图等）；需要"看图"时执行下方 view_images。
- **下载并查看 Issue 图片**: \`github_issue(action: 'view_images', issue_number: 42)\`
  - 经 gh api 下载正文+评论图片到本地（~/.dsh/data/dsh-github-flow/images/，内容寻址去重），以图片内容块返回，Agent 可直接查看用户报障截图；魔数校验 + 字节护栏（单图 5MB、目录 15MB）。
  - **按 URL 精准获取**: 附加 \`image_urls: ['<view 返回清单中的 URL>']\` 只下载指定图片（可单张可批量）；传入 URL 必须在清单内（防任意下载）。
  - 触达目录上限时返回 \`remaining\` 结构化清单，直接作为下一批 image_urls 续传即可。
- **上传本地附件/图片**: \`github_issue(action: 'comment', issue_number: 42, body: '复现证据', attach_images: ['./bug.png'])\`
  - 需 gh ≥ 2.99；支持 create/edit/comment 动作，单批上限 50 个本地文件（绝对路径或工作区相对路径，禁止网络 URL）。
- **长正文走本地文件**: \`github_issue(action: 'create', title: '周报：本周修复清单', body_file: './report.md')\`
  - \`body_file\` 与 \`body\` 二选一（同时给出会直接报错，不做静默优先级）；相对路径按当前工作区解析，文件必须是合法 UTF-8（GBK/ANSI 会明确报错），正文上限 65,536 字符；插件读文件后经 \`--body-file -\` 走 stdin，正文不进模型上下文。
- **关联开发分支**: \`github_issue(action: 'develop', issue_number: 42, branch_name: 'fix-login-bug')\`
  - 自动在远端和本地创建带有官方关联关系的开发分支并切换过去，实现“读需求 -> 开分支写代码”的无缝衔接。
- **编辑 Issue**: \`github_issue(action: 'edit', issue_number: 42, title: '新标题', add_labels: ['p1'], remove_labels: ['triage'])\`
- **追加讨论**: \`github_issue(action: 'comment', issue_number: 42, body: '定位到问题原因...')\`
- **安全关闭**: \`github_issue(action: 'close', issue_number: 42, confirm: true)\`
  - 关闭操作必须附带 \`confirm: true\`。
- **物理删除**: \`github_issue(action: 'delete', issue_number: 42, confirm: true)\`
  - 与 close 有本质区别：编号永久消失、评论湮灭、GraphQL 层无法恢复——拦截级别高于 close。
- **跨仓库迁移**: \`github_issue(action: 'transfer', issue_number: 42, target_repo: 'other/repo', confirm: true)\`
  - 原 URL 301 重定向，归属改变不可静默撤回。
- **置顶**: \`github_issue(action: 'pin'/'unpin', issue_number: 42)\`（可逆状态位）
- **锁定对话**: \`github_issue(action: 'lock', issue_number: 42, lock_reason: 'resolved')\`
  - reason 合法值：off_topic / resolved / spam / too_heated；解锁用 \`action: 'unlock'\`（独立命令）。
- **我的分配议题**: \`github_issue(action: 'status')\`（账号维度面板）`,
    run: `### 🚀 github_run 详细操作指南

- **过滤构建记录**: \`github_run(action: 'list', branch: 'main', status: 'failure', limit: 10)\`
  - 快速定位失败的 CI 构建，排查报错首选 \`status: 'failure'\`。
- **提取失败步骤日志**: \`github_run(action: 'log_failed', run_id: '12345678')\`
  - 专为 Agent 优化的失败信息提取能力，直接定位报错位置；若无失败步骤则优雅提示。
- **主动触发工作流**: \`github_run(action: 'trigger', workflow: 'pr-check.yml', ref: 'main', inputs: { env: 'staging' })\`
  - 提交代码修复后，主动触发远端 CI/CD 验证。
- **重新执行失败任务**: \`github_run(action: 'rerun', run_id: '12345678')\`
- **工作流查询**: \`github_run(action: 'workflow_list', all: true)\`
  - 默认仅 active；\`all: true\` 含 disabled（排查「工作流为何不跑」时 disabled 本身就是答案）。
- **工作流详情**: \`github_run(action: 'workflow_view', workflow: 'npm-publish.yml')\`（名称/ID/文件名均可定位）
- **启停工作流**: \`github_run(action: 'workflow_enable'/'workflow_disable', workflow: '…')\`
  - disable 后 trigger 将静默失败，直至重新 enable——输出会显式警告这一点。
- **下载构建产物**: \`github_run(action: 'download', run_id: '12345678', name: '构建产物名'?)\`
  - 落盘目录由插件固定管理（\`~/.dsh/data/dsh-github-flow/artifacts/\` 下按仓库与 run 隔离），返回文件清单。
- **看单次运行的 job / step 结构**: \`github_run(action: 'view', run_id: '12345678')\`
  - 返回 run 元数据 + jobs 树（每个 job 的 conclusion、起止时间、url，以及 steps 的 number/name/conclusion）；这是「挂在第几步」最快的入口。
- **人类侧在线查看（不是工具调用）**: 右侧栏 Actions Tab 点击任一卡片 → job / step 树 + 失败步骤高亮 + 按需日志锚点（一次最多 3 个失败 job、服务端批次预算 90 秒）。
  - Agent 侧的等价快捷方式是 \`github_task(action: 'diagnose_ci', run_id: '12345678')\`：定位失败 job/step → 萃取日志锚点 → 汇总疑似相关文件，一次返回结论包。`,
    repo: `### 📦 github_repo 详细操作指南

- **查看元数据与标签**: \`github_repo(action: 'view')\`
  - 返回仓库基本信息、默认分支、Star 计数、许可证以及 \`repositoryTopics\`（用于 DSH 插件合规审查）。
- **读取 README 及截图**: \`github_repo(action: 'readme', repo: 'owner/repo')\`
  - 返回 README 原文与图片 URL 清单（仓库内相对路径自动解析为 raw 链接；默认过滤徽章小图标，\`include_badges: true\` 保留）。
  - **下载图片查看**: 附加 \`image_urls: [...]\` 精准下载指定图（留空下载全部截图）；护栏与 Issue/PR 图片一致，触顶返回 remaining 可续传。
- **一键拉平 Fork 主干 (防止 Stale)**: \`github_repo(action: 'sync', branch: 'main')\`
  - 解决开源项目贡献中因本地 Fork 落后导致上游 CI 门禁失败的顽疾。
- **代码检索**: \`github_repo(action: 'search_code', query: 'filename:package.json dsh.bundle')\`
- **Issue/PR/Commit 检索**: \`github_repo(action: 'search_issues'/'search_prs'/'search_commits', query: 'repo:o/r state:open')\`
  - 限定符直接写进 query（gh 惯例）；注意 commits 必须含搜索文本，纯限定符会被 gh 拒绝。
- **免 clone 读单文件**: \`github_repo(action: 'read_file', path: 'src/index.ts', ref: 'dev'?)\`
  - gh ≥2.95 直连；低版本自动降级 contents API（输出带降级标注）。二进制文件会被拒绝并引导 github_api。
- **免 clone 列目录**: \`github_repo(action: 'read_dir', path: '.github/workflows'?)\`
  - 返回目录清单（dir 置顶 + 大小），降级链路同上。`,
    api: `### ⚡ github_api 底层逃生门指南

- **标准 GET 请求带参数**:
  \`github_api(endpoint: 'repos/owner/repo/pulls', fields: { state: 'closed', per_page: 5 })\`
  - 插件会自动追加 \`-X GET\`，将 fields 作为 URL Query String 传递，杜绝被 gh 自动改写为 POST。
- **读取仓库原始文件字节**:
  \`github_api(endpoint: 'repos/owner/repo/contents/path/to/file.yml', raw: true)\`
  - 附加 \`Accept: application/vnd.github.raw\`，返回纯文本而非 base64 包装。
- **全量聚合翻页**:
  \`github_api(endpoint: 'repos/owner/repo/commits', paginate: true)\`
- **长请求体走本地文件**:
  \`github_api(endpoint: 'repos/owner/repo/issues', method: 'POST', input_file: './payload.json')\`
  - 映射 \`--input -\`（插件读文件后经 stdin 交给 gh，省去把 JSON 塞进参数）；与 \`fields\` **不互斥**：两者同时给出时 \`fields\` 作为 URL 查询参数、文件内容作为请求体；请求体不是 GitHub 正文，不受 65,536 字符的正文口径约束。
- **GraphQL 请求**:
  \`github_api(endpoint: 'graphql', fields: { query: 'query { viewer { login } }' })\``,
    release: `### 🏷️ github_release 版本发布指南

- **查看发版历史**: \`github_release(action: 'list', limit: 10)\`
- **查看某个版本详情**: \`github_release(action: 'view', tag: 'v0.1.9')\`（留空 tag 查看最新）
- **创建 Release（自动生成说明）**:
  \`github_release(action: 'create', tag: 'v0.1.9', generate_notes: true, prerelease: false)\`
  - 若远端尚无该 Tag，gh 会自动从 target 分支（默认主分支）最新提交打 Tag。
- **用本地 md 作为发版说明**: \`github_release(action: 'create', tag: 'v0.1.9', notes_file: './RELEASE_NOTES.md')\`
  - \`notes_file\` 与 \`notes\` 二选一（映射 \`--notes-file -\`）；相对路径按当前工作区解析，文件必须是合法 UTF-8、不超过 4MB；**发版说明不套用正文的 65,536 字符口径**（GitHub 对 Release 说明的上限宽得多），长说明写进文件即可，不必先读进上下文再原样回填。
- **上传构建资产**:
  \`github_release(action: 'upload', tag: 'v0.1.9', assets: ['./dsh-github-flow-0.1.9.tgz'])\`
  - 覆盖同名旧资产必须附加 \`clobber: true, confirm: true\`（旧资产删除后不可恢复）。
- **下载资产**: \`github_release(action: 'download', tag: 'v0.1.9', pattern: '*.tgz', dir: './dist')\`
- **删除 Release**: \`github_release(action: 'delete', tag: 'v0.1.9', confirm: true)\`
  - 高危不可逆操作，必须显式确认。`,
    secret: `### 🔐 github_secret 密钥与变量管理指南

支持两类对象（kind 分流）：**Secret**（密文，默认）与 **Variable**（CI 明文变量）。

- **查看密钥清单**: \`github_secret(action: 'list')\`
  - 仅返回名称、可见性与更新时间；GitHub API 设计上就不允许读取密文。
- **设置/更新密钥（安全通道）**:
  \`github_secret(action: 'set', name: 'NPM_TOKEN', value: 'npm_xxxx')\`
  - 密文经子进程标准输入传递，绝不出现在命令行参数（防 ps 窃取），输出永不回显。
  - gh 在本地用仓库公钥加密后才上传，明文不落盘。
- **组织/环境级密钥**: 附加 \`org: 'my-org'\` 或 \`env: 'production'\` 参数切换作用域。
- **删除密钥**: \`github_secret(action: 'delete', name: 'NPM_TOKEN', confirm: true)\`
  - 删除后引用该密钥的 CI 工作流会立即失败，务必先确认无工作流依赖。
- **变量操作（CI 明文）**: 附加 \`kind: 'variable'\`
  - \`github_secret(action: 'set', kind: 'variable', name: 'DEPLOY_ENV', value: 'staging')\`——经 -b 直传（明文无 stdin 红线）。
  - \`github_secret(action: 'get', kind: 'variable', name: 'DEPLOY_ENV')\`——可回显值（这正是变量与密钥的设计区别：secret 写入后 GitHub 侧加密，物理不可读取）。
  - list/delete 与 secret 同形（delete 需 confirm）。`,
    skill: `### 🧠 github_skill Agent Skills 生态指南

基于 GitHub CLI 的 \`gh skill\` preview 特性（需 gh >= 2.9x），跨仓库发现与安装开源 Agent Skills：

- **检索 Skills**: \`github_skill(action: 'search', query: 'code-review', limit: 15)\`
  - 可附加 \`owner: 'github'\` 限定作者组织。
- **预览 Skill 内容**: \`github_skill(action: 'preview', repository: 'github/awesome-copilot', skill_name: 'code-review')\`
  - 只读不落盘，适合安装前审阅 SKILL.md 行为约束。
- **安装 Skill**:
  \`github_skill(action: 'install', repository: 'github/awesome-copilot', skill_name: 'code-review', agent: 'claude-code', scope: 'project', confirm: true)\`
  - install 会写本地磁盘，必须 \`confirm: true\`；scope 默认 project（当前 git 仓库）。
  - 支持的 agent 值：claude-code / cursor / github-copilot / codex / gemini-cli 等。
- **查看已安装**: \`github_skill(action: 'list')\`
- **规范自检与发布**:
  - \`github_skill(action: 'publish')\` —— 默认 \`--dry-run\` 模式，对本地技能目录进行 agentskills.io 合规性检查（命名规范、目录匹配、必需 frontmatter 字段等），零副作用安全自检。
  - \`github_skill(action: 'publish', fix: true)\` —— 自动清洗并剥离残留的安装元数据（\`metadata.github-*\`），修改本地文件但不发布。
  - \`github_skill(action: 'publish', tag: 'v1.0.0', dry_run: false, confirm: true)\` —— 正式发布，强制要求指定 \`tag\` 并附带 \`confirm: true\`（防无头挂起与误发布），自动创建 GitHub Release。
- ⚠️ 若报「unknown command」，说明宿主机 gh 版本过低，需升级到 2.9x 以上。

- **检查并同步更新已安装技能**:
  - \`github_skill(action: 'update')\` —— **默认 dry-run**，只检查哪些技能有新版本，零副作用。
  - \`github_skill(action: 'update', dry_run: false)\` —— 真正执行同步更新。
  - \`github_skill(action: 'update', all: true)\` —— 更新全部已安装技能（否则只处理 \`skill_names\` 指定项）。
  - \`github_skill(action: 'update', skill_names: ['code-review', 'devops'])\` —— 定向更新指定技能。`,
    label: `### 🏷️ github_label 详细操作指南

- **查看标签列表**: \`github_label(action: 'list', limit: 30, search: 'bug')\`
  - 支持按名称或描述模糊检索，支持 \`sort: 'created' | 'name'\` 与 \`order: 'asc' | 'desc'\`。
- **创建标签**: \`github_label(action: 'create', name: 'priority/p0', color: 'd73a4a', description: '最高优先级缺陷')\`
  - 颜色自动去除前导 \`#\` 并校验 6 位十六进制；已存在时可附加 \`force: true\` 强制覆盖更新。
- **编辑标签**: \`github_label(action: 'edit', name: 'old-name', new_name: 'new-name', color: '0075ca')\`
  - 支持修改描述、色值以及重命名标签（\`new_name\`）。
- **删除标签**: \`github_label(action: 'delete', name: 'deprecated', confirm: true)\`
  - 高危破坏性操作：会导致所有关联 Issue/PR 自动解绑该标记，必须显式附加 \`confirm: true\`；底层自动传 \`--yes\` 杜绝无头交互挂起。
- **跨仓库克隆标签**: \`github_label(action: 'clone', source_repo: 'cli/cli', force: true)\`
  - 将源仓库的标准标签体系一键同步到当前仓库（或指定的 \`repo\`），新仓库初始化刚需。`,
    ruleset: `### 🛡️ github_ruleset 详细操作指南

- **检查分支合并策略约束**: \`github_ruleset(action: 'check', branch: 'master')\`
  - **PR 无法合并的策略视角权威答案**：输出指定分支匹配到的全部硬性规则约束（必审人数、指定 CI、禁止 force push 等）。
  - 若无规则约束，输出排障引导，建议联动 \`github_pr(action: 'checks')\` 检查 CI 执行状态。
  - 检查默认分支可附加 \`default_branch: true\`。
- **查看规则集列表**: \`github_ruleset(action: 'list', limit: 30)\`
  - 默认包含上级组织继承规则；附加 \`no_parents: true\` 仅查看仓库自身规则集；支持 \`org: 'org-name'\` 查看组织级规则集（需 \`admin:org\` 权限）。
- **查看规则集详情**: \`github_ruleset(action: 'view', ruleset_id: '4898070')\`
  - 查看具体 Ruleset 详细配置规则与适用范围，\`ruleset_id\` 必填。`,
    cache: `### ⚡ github_cache 详细操作指南

- **查看缓存列表与体积**: \`github_cache(action: 'list', limit: 30, sort: 'size_in_bytes', order: 'desc')\`
  - 返回仓库 Actions 构建缓存清单、占用体积（自动换算为 KB/MB/GB）、关联 Git Ref 以及最后访问时间。
  - 可附加 \`key: 'npm-cache'\` 过滤特定前缀，或通过 \`ref: 'refs/heads/main'\` 限定分支。
- **精准删除单条缓存**:
  - 按数字 ID 删除: \`github_cache(action: 'delete', cache_id: '12345678', confirm: true)\`
  - 按 Key 键名删除: \`github_cache(action: 'delete', key: 'Linux-npm-18-abcd1234', confirm: true)\`
- **全量清空仓库缓存**:
  \`github_cache(action: 'delete', all: true, confirm: true)\`
  - 批量破坏性操作：会导致后续流水线构建重新拉取依赖，必须显式附加 \`confirm: true\`；底层自动注入 \`--succeed-on-no-caches\` 保证幂等执行。`,
    gist: `### 📝 github_gist 详细操作指南

- **查看我的 Gist 列表**: \`github_gist(action: 'list', limit: 10)\`
  - 默认查看全部；可附加 \`public: true\` 仅看公开、\`public: false\` 仅看私密；支持 \`filter: 'regex'\` 正则过滤。
- **检视代码片段正文**: \`github_gist(action: 'view', gist_id: '5b0e0062eb8e9654adad7bb1d81cc75f')\`
  - 直接输出原始代码正文，\`gist_id\` 必填（防交互挂起）；可选 \`filename: 'main.py'\` 限定文件。
- **创建 Gist 代码片段**:
  - 直接传文本内容: \`github_gist(action: 'create', content: 'console.log("hello");', filename: 'demo.ts', description: '排错测试片段')\`
  - 传本地文件列表: \`github_gist(action: 'create', files: ['./build.log', './error.txt'], description: 'CI 失败排错日志')\`
  - 默认创建 Secret Gist（Unlisted 弱保密，拥有链接者可访问）；若要公开需显式附加 \`public: true\`。
  - ⚠️ **安全须知**: 切勿将敏感凭据、API Token 存入 Gist。
- **编辑 Gist**: \`github_gist(action: 'edit', gist_id: '...', description: '新描述', filename: 'patch.diff')\`
- **删除 Gist**: \`github_gist(action: 'delete', gist_id: '...', confirm: true)\`
  - 物理删除不可逆，必须显式附加 \`confirm: true\`；底层自动注入 \`--yes\` 杜绝交互式卡死。`,
    status: `### 🧭 github_status 详细操作指南

- **查看个人待办与动态大盘**: \`github_status()\` 或 \`github_status(action: 'view')\`
  - 账号维度一站式汇总：指派给我的 Issues、指派给我的 PR、等待我评审的 PR、近期 @提及 以及订阅仓库最新动态。
- **限定组织**: \`github_status(org: 'my-org')\`
  - 仅汇报指定组织内部的待办事项与动态。
- **排除噪音仓库**: \`github_status(exclude: ['owner/noisy-repo'])\`
  - 过滤高频刷屏但无需关注的仓库活动。
- **查看工具链运行时健康度**: \`github_status(action: 'health')\`
  - 审计当前会话 19 大工具矩阵的综合健康分、API 降级率、安全防线拦截频次与针对性自愈建议。`,
    agent_task: `### 🤖 github_agent_task 智能体任务指南

管理与调度 GitHub Copilot Coding Agent 云端智能体会话：
- **查看任务列表**: \`github_agent_task(action: 'list', limit: 30)\`
  - 账号全局任务全景列表（注：上游 gh CLI 原生不接收 -R/--repo 限制，默认列出当前用户所有活跃会话）。
- **检视任务会话与日志**: \`github_agent_task(action: 'view', task_id: 'e2fa49d2-...', log: true)\`
  - 必须提供 \`task_id\`（支持 Session ID、PR 编号或 URL），支持 \`repo: 'owner/repo'\`，附加 \`log: true\` 可完整拉取任务执行过程日志。
- **派发新编码任务**: \`github_agent_task(action: 'create', prompt: '为用户模块补全单元测试', base_branch: 'main', repo: 'owner/repo')\`
  - 支持附加 \`custom_agent: 'my-agent'\` 指定仓库预设的智能体定义，支持 \`repo\` 定向派发。`,
    discussion: `### 💬 github_discussion 讨论区操作指南

基于 GitHub CLI 的 \`gh discussion\` preview 特性，支持团队架构探讨、RFC 与社区互动：
- **查看讨论列表**: \`github_discussion(action: 'list', category: 'General', state: 'open', limit: 30)\`
  - 支持按 \`category\`（分类）、\`state\`（open/closed/all）、\`labels\` 以及 \`search\`（关键词）过滤；状态自动结构化映射为 OPEN / CLOSED / ANSWERED。
- **检视讨论正文与回复楼层**: \`github_discussion(action: 'view', discussion_number: 123, comments: true)\`
- **发起新讨论**: \`github_discussion(action: 'create', title: 'RFC: 架构演进方案', category: 'Ideas', body: '详细方案...')\`
  - \`title\`、\`category\` 与 \`body\` 均为必填项。
- **长正文走本地文件**: \`github_discussion(action: 'create', title: 'RFC: 架构演进方案', category: 'Ideas', body_file: './rfc.md')\`
  - \`body_file\` 与 \`body\` 二选一（\`title\` / \`category\` 仍必填，映射 \`--body-file -\`）；相对路径按当前工作区解析，文件必须是合法 UTF-8，正文上限 65,536 字符；RFC 动辄数千字，写进文件比塞进参数更省上下文。
- **编辑讨论**: \`github_discussion(action: 'edit', discussion_number: 123, title: '新标题', body: '修正后的正文')\`
- **发表讨论回复**: \`github_discussion(action: 'comment', discussion_number: 123, body: '赞同该方案！')\`
- 💡 **提示**：若报错「discussions disabled」，说明目标仓库未在 GitHub 仓库「Settings -> General -> Features」中启用 Discussions 社区功能。`,
    project: `### 📋 github_project 项目看板与规划指南

基于 GitHub Projects v2，支持项目看板与任务全生命周期管理：
- **查看项目列表**: \`github_project(action: 'list', owner: '@me', closed: false)\`
  - 缺省 owner 为 \`@me\`（当前用户），可指定组织或用户名称。
- **查看项目详情**: \`github_project(action: 'view', project_number: 1)\`
- **浏览看板条目 (Items)**: \`github_project(action: 'item-list', project_number: 1, query: 'is:open')\`
- **添加现有 Issue/PR 到看板**: \`github_project(action: 'item-add', project_number: 1, url: 'https://github.com/owner/repo/issues/10')\`
- **创建草稿条目**: \`github_project(action: 'item-create', project_number: 1, title: '待调研技术方案', body: '方案说明...')\`
- **删除看板条目**: \`github_project(action: 'item-delete', item_id: 'PVTI_...', confirm: true)\`
  - 必须附加 \`confirm: true\`；仅解除条目与看板的关联，不删除 Issue/PR 原型。
- 🔑 若报缺少权限，在终端执行单行自愈授权命令：\`gh auth refresh -s read:project\``,
    codespace: `### ☁️ github_codespace 云端开发环境指南

管理 GitHub Codespaces 云端远程工作区（精选高频实用 MVP）：
- **查看云端环境列表**: \`github_codespace(action: 'list', limit: 30)\`
- **检视实例配置与状态**: \`github_codespace(action: 'view', codespace: 'fuzzy-spoon-69vj')\`
  - 必须显式提供 \`codespace\` 名称，杜绝交互式挂起。
- **停止运行环境 (防计费)**: \`github_codespace(action: 'stop', codespace: 'fuzzy-spoon-69vj')\`
  - 立即向云端实例发送停机信号，防止持续扣除计算核时配额。
- **安全销毁实例**: \`github_codespace(action: 'delete', codespace: 'fuzzy-spoon-69vj', confirm: true)\`
  - 物理销毁不可逆，必须附加 \`confirm: true\`。
- 🔑 若报缺少权限，在终端执行单行自愈授权命令：\`gh auth refresh -h github.com -s codespace\``,
    task: `### 🎯 github_task 任务级原语指南

\`github_task\` 把「一件完整的事」封装成一次调用，返回**已裁剪、可直接执行**的结论包：
\`summary\`（结论）+ \`facts\`（结构化事实）+ \`nextActions\`（下一步）+ \`cost\`（字符数 / gh 调用数 / 耗时）。

- **审一个 PR**: \`github_task(action: 'review_pr', pr_number: 123)\`
  - 一次拿齐：PR 元数据 + head SHA + 变动文件 diff（按 \`budget_chars\` 裁剪）+ CI 结论 + 仓库 \`AGENTS.md\` 审查规则 + 既有行级评论数。
  - \`focus: 'security' | 'correctness' | 'perf' | 'style'\` 只影响 summary 的提示语，不改变取数。
  - **写回**（默认关闭）: \`github_task(action: 'review_pr', pr_number: 123, write: true, confirm: true, body: '…', comments: [{path, line, body}])\`，字段语义与 \`github_pr(action: 'review')\` 完全一致；整体审阅说明若已写成本地 md，改用 \`body_file\`（与 \`body\` 二选一，写回走 REST 请求体）。
- **诊断一次 CI 失败**: \`github_task(action: 'diagnose_ci', run_id: 456)\` 或 \`github_task(action: 'diagnose_ci', pr_number: 123)\`
  - 定位失败 job/step → 萃取失败日志锚点（pytest / node / Go / tsc / npm）→ 汇总疑似相关文件。
  - 日志被截断时 \`truncated.totalUnknown = true\`：**不要据此判断「就这些失败」**。
- **准备一次发版**: \`github_task(action: 'prepare_release', bump: 'auto')\`
  - 读最近 tag 以来的提交 → 按 Conventional Commits 归类 → 推导 SemVer（breaking→major / feat→minor / 其余→patch）→ 生成 notes 草稿 + 发版体检（工作区干净 / 同步远端 / CI 绿）。
  - **本原语不会打 tag、不会 push、不会创建 Release**：发版是人的决定，它只把「该发什么版本、notes 长什么样」准备好，并在 \`nextActions\` 里给出可直接执行的命令。

> 需要细粒度控制时，用对应的原子工具：\`github_pr\` / \`github_run\` / \`github_release\`。原语是快捷方式，不是唯一入口。
`,
    audit: `### 🛡️ 执行前人工审核 · 本地操作记录

这一节不是工具，而是**横在所有 PR / Issue 写操作前面的两道护栏**——你需要知道它们，否则会误判「工具怎么失败了」或者「为什么我加 confirm 还被拦」。

#### 一、作用域（先记住这条，能解释一半的困惑）
- **只有 \`github_pr\` 与 \`github_issue\` 的写操作**（共 21 个写 action）经过审核与记录。
- 读操作（\`list\` / \`view\` / \`diff\` / \`checks\` / \`status\`）任何档位下都不问、也不记录。
- **其余 17 个 GitHub 工具不经过这里**，它们保留各自的 \`confirm: true\` 闸门（\`release delete\`、\`secret set\`、\`cache delete\` 等照旧）。

#### 二、审核档位（用户可在 设置 →「🕘 操作记录与审核」改）
| 档位 | 覆盖范围 |
| :--- | :--- |
| \`off\` | 从不弹窗，只记录 |
| \`destructive\`（默认） | 6 条：PR merge / revert / checkout(**force: true** 才拦)、Issue close / delete / transfer |
| \`all-writes\` | 上述 21 个写 action 全部 |

#### 三、按仓库 / 按操作覆盖（用户的规则框）
- 格式 \`维度:值=档位\`，每行一条；维度可用 \`repo\` / \`action\` / \`tool\`；多维用 \`|\` 连接表示**同时满足**。
- 例：\`repo:owner/name=off\`、\`action:github_issue:comment=off\`、\`repo:acme/prod|action:github_pr:merge=off\`。
- \`action\` 两种写法都认：\`action:github_issue:comment\`（精确到工具）与 \`action:comment\`（跨所有工具的该 action）。
- **规则之间首条匹配即生效**，不是取最严格；一条都不命中才用上面的档位。
- 写错的行会被忽略，并在规则框下方显式回显「解析出 N 条，忽略 M 条：哪一行、为什么」。

#### 四、几条会让你误判的边界
- **\`danger-full-access\` 预设下审核整体不生效**：宿主把审批策略固定成 \`never\`，派发前直接判拒绝，插件拦不住。此时高危操作退回原有 \`confirm: true\`。
- **\`read_only\` 优先级更高**：它在注册期就把写 action 从工具枚举里剪掉了，规则根本没机会跑——「配了 all-writes 却不弹窗」多半是这个原因。面板的切分支、修改默认仓库同样会被 403 拒绝；需要写时由所有者显式关闭只读档位。
- **\`confirm: true\` 不豁免审核**：否则模型只要每次带上 confirm 就能永久绕过弹窗。反过来，**审核批准后会旁路工具体的 \`confirm\`**，一次操作不会问两遍。

#### 五、被拒绝时该怎么反应（给 Agent 的行为准则）
1. **不要重试同一个动作**——用户明确说了不。
2. 先向用户确认意图：是要换参数（例如改成 squash、不删分支），还是这件事根本不该做。
3. 若只是想核对现状，改用只读接口：\`github_pr(action:'view'/'diff'/'checks'/'status')\`、\`github_issue(action:'view'/'list')\`。
4. 想让某类操作以后少打扰，**请用户去写规则**（显式、可审计、可回滚），不要在参数里反复试探。

#### 六、操作记录（事后可查、可带走）
- **在哪**：\`~/.dsh/data/dsh-github-flow/audit/\` 下，**每进程一个段文件**（\`audit.<pid>-<时间>-<序号>.jsonl\`），读取时按时间合并。desktop 与 cli 两个实例同时写也不会互相吃掉对方的行；旧版单文件 \`audit.jsonl\` 会在升级后首次启动时自动迁入。
- **记什么**：时间、人话摘要、仓库、工作区、风险等级、成败、人工审核结论，以及**当时提交的参数快照**（标题 / 正文原文）。这一点很关键：**被拒绝的操作在 GitHub 上根本不存在**，远端也还会腐烂（PR 删除、仓库改名），所以内容必须存本地。
- **保留预算**：默认 8 MB（可设 1–64 MB），超预算先整段丢弃最旧的段，最后才在段内按行淘汰；段数上限 8 只是「最多几个进程写过」的护栏。
- **条数与占用怎么读**：界面上的「N 条」是**折叠后的记录数**（一次写操作一条）；磁盘上一条占 2–3 行 JSONL（intent / result 各一行，走过人工审核再多一行结论），所以 health 看板里的「N 行」一定比条数大，两者不是一回事。占用不足 1 MB 时按 KB 显示（早先一律按 MB 保留一位小数，10 KB 会显示成 \`0.0 MB\`，看着像"记了也不涨"）。设置页显示**全部**记录数；从右侧栏工作区入口打开时只看本工作区。
- **自愈**：断电留下半行是常态——坏行跳过而不是整份报废；坏行比例 >5%（且总行数 >50）时自动重写该段，只保留能解析的行。
- **导出**：操作记录窗口底栏「⬇ 导出 MD / JSON」。Markdown 的决策列**显式区分「已批准 / 已拒绝 / 无客户端（没有可用的审核端）」**——事后对账时这三者含义完全不同。
- **删除与清空**：删除是真删磁盘字节（先写墓碑保证崩溃可读，再整体压实）。清空要删多个进程的段，抢不到互斥锁时只能清本段并如实返回 \`partial\`，界面会提示「另有 N 个来自其他进程的段未被清空」——**不会假装删干净**。

#### 七、人类侧的等价入口
- 驾驶舱「🕘 操作记录」= 全局（本机所有工作区）；右侧栏标题栏的「🕘」= 当前工作区（按路径精确匹配，子目录不算）。
- 设置 →「🕘 操作记录与审核」：记录开关、保留预算、审核三档、规则框，改完**立刻生效、无需重启**。
- \`/gh status\` 的 health 看板会多一行「审核（近 7 天）：N 次待决 · 批准 x / 拒绝 y / 无客户端 z · 平均等待 Ns」。`,
    mapping: `### 🗺️ gh 命令 ↔ 插件工具映射总表

#### 一、已覆盖域映射（语义化 action 精确对照）

**PR（github_pr，15 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh pr list/view/create/diff/edit/comment\` | \`github_pr(action:'list'/'view'/'create'/'diff'/'edit'/'comment')\` | 高频基础操作；edit/comment 支持 attach_images |
| （PR 图片查看，gh 无对应命令） | \`github_pr(action:'view_images', pr_number:n)\` | 插件独有：正文+评论图片下载并转为可读图像块 |
| \`gh pr close\` | 暂无专用 action——用 \`github_pr(action:'edit')\` 或 \`github_api(endpoint:'repos/{o}/{r}/pulls/{n}', method:'PATCH', fields:{state:'closed'})\` | 插件侧未覆盖 |
| \`gh pr checks\` | \`github_pr(action:'checks', pr_number:n)\` | CI 状态药丸 |
| \`gh pr review\` | \`github_pr(action:'review', review_decision:'APPROVE'…)\` | |
| \`gh pr merge\` | \`github_pr(action:'merge', confirm:true)\` | 高危确认 |
| \`gh pr checkout\` | \`github_pr(action:'checkout')\` | 本地检出 |
| \`gh pr status\` | \`github_pr(action:'status')\` | 当前分支关联 PR |
| \`gh pr ready [--undo]\` | \`github_pr(action:'ready', undo:true?)\` | Draft↔Ready 可逆 |
| \`gh pr revert\` | \`github_pr(action:'revert', confirm:true)\` | 远端创建反向 PR |
| \`gh pr update-branch\` | \`github_pr(action:'update_branch')\` | 分支落后自愈 |

**Issue（github_issue，16 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh issue list/view/create/comment/close/reopen/edit\` | \`github_issue(action:…)\` | 基础操作 |
| （Issue 图片查看，gh 无对应命令） | \`github_issue(action:'view_images', issue_number:n)\` | 插件独有：报障截图转图像块 |
| \`gh issue develop\` | \`github_issue(action:'develop', branch_name:…)\` | 关联开发分支 |
| \`gh issue delete\` | \`github_issue(action:'delete', confirm:true)\` | 物理删除（非 close） |
| \`gh issue transfer\` | \`github_issue(action:'transfer', target_repo:…, confirm:true)\` | 跨仓库迁移 |
| \`gh issue pin/unpin\` | \`github_issue(action:'pin'/'unpin')\` | 置顶状态位 |
| \`gh issue lock/unlock\` | \`github_issue(action:'lock', lock_reason:'resolved'…)\` | reason 四枚举 |
| \`gh issue status\` | \`github_issue(action:'status')\` | 我的分配议题面板 |

**Actions（github_run，11 action）——注意 workflow 域也在此工具**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh run list/view/rerun/cancel\` | \`github_run(action:…)\` | |
| \`gh run view --log-failed\` | \`github_run(action:'log_failed', run_id:…)\` | 失败日志提取 |
| \`gh run download\` | \`github_run(action:'download', run_id:…)\` | 落盘插件管理目录 |
| \`gh workflow run\` | \`github_run(action:'trigger', workflow:…)\` | workflow_dispatch |
| \`gh workflow list/view\` | \`github_run(action:'workflow_list'/'workflow_view')\` | all:true 含 disabled |
| \`gh workflow enable/disable\` | \`github_run(action:'workflow_enable'/'workflow_disable')\` | disable 后 trigger 静默失败 |

**Repo（github_repo，11 action）——注意 search 域与本地仓库发现也在此工具**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| （本地仓库发现，gh 无对应命令） | \`github_repo(action:'list_local')\` | 父目录工作区下有哪些本地仓库、各自分支/未提交/远端（插件独有，零 gh 调用、不需要登录） |
| \`gh repo view\` | \`github_repo(action:'view')\` | 元数据 |
| （README 读取，gh 无专用命令） | \`github_repo(action:'readme', repo:…)\` | 原文 + 图片清单/下载（插件独有） |
| \`gh repo sync\` | \`github_repo(action:'sync', force:true?)\` | Fork 对齐 |
| \`gh repo read-file\` | \`github_repo(action:'read_file', path:…)\` | 免 clone 读文件，gh<2.95 自动降级 API |
| \`gh repo read-dir\` | \`github_repo(action:'read_dir', path:?)\` | 目录清单，同上降级 |
| \`gh search code/repos\` | \`github_repo(action:'search_code'/'search_repos')\` | |
| \`gh search issues/prs/commits\` | \`github_repo(action:'search_issues'/'search_prs'/'search_commits')\` | 限定符写进 query |

**Release（github_release，6 action）**
\`gh release list/view/create/upload/download/delete\` → \`github_release(action:…)\`；delete/clobber 需 confirm。

**Secret 与 Variable（github_secret，kind 分流）——注意 variable 域也在此工具**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh secret list/set/delete\` | \`github_secret(action:…)\` | 密文走 stdin，永不回显 |
| \`gh variable list/set/get/delete\` | \`github_secret(action:…, kind:'variable')\` | CI 明文：-b 直传、get 可回显 |
| （gh secret get 不存在） | — | GitHub 侧加密存储，物理不可读取 |

**Skill（github_skill，6 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh skill search/preview/install/list/publish\` | \`github_skill(action:…)\` | install 需 confirm（写磁盘）；publish 默认 dry-run 安全自检，正式发布需 tag 与 confirm |
| \`gh skill update\` | \`github_skill(action:'update')\` | 默认 dry-run 检查；\`all:true\` 或 \`skill_names\` 定向；\`dry_run:false\` 才真正更新 |

**Label（github_label，5 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh label list\` | \`github_label(action:'list')\` | 支持搜索与排序 |
| \`gh label create\` | \`github_label(action:'create', name:…, color:…)\` | 颜色十六进制校验 |
| \`gh label edit\` | \`github_label(action:'edit', name:…, new_name:…)\` | 支持重命名 |
| \`gh label delete\` | \`github_label(action:'delete', name:…, confirm:true)\` | 高危解绑，需 confirm |
| \`gh label clone\` | \`github_label(action:'clone', source_repo:…)\` | 跨仓库一键克隆 |

**Ruleset（github_ruleset，3 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh ruleset check\` | \`github_ruleset(action:'check', branch:…)\` | PR 策略排障核心 |
| \`gh ruleset list\` | \`github_ruleset(action:'list')\` | 规则集概览 |
| \`gh ruleset view\` | \`github_ruleset(action:'view', ruleset_id:…)\` | 规则详情，ID 必填 |

**Cache（github_cache，2 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh cache list\` | \`github_cache(action:'list')\` | 缓存盘点与过滤 |
| \`gh cache delete\` | \`github_cache(action:'delete', cache_id:…, confirm:true)\` | 三态均需 confirm |

**Gist（github_gist，5 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh gist list/view\` | \`github_gist(action:'list'/'view')\` | 代码正文检视 |
| \`gh gist create\` | \`github_gist(action:'create', content:…)\` | 默认 secret 弱保密 |
| \`gh gist edit\` | \`github_gist(action:'edit', gist_id:…)\` | 描述与文件修改 |
| \`gh gist delete\` | \`github_gist(action:'delete', gist_id:…, confirm:true)\` | 物理删除，需 confirm |

**Task（github_task，3 action）**

| gh 命令 | 插件调用 | 说明 |
| :--- | :--- | :--- |
| \`gh pr view\` + \`gh pr diff\` + \`gh pr checks\` | \`github_task(action:'review_pr')\` | 一次拿齐审阅上下文（可选写回行级评注） |
| \`gh run view --json jobs\` + \`--log-failed\` | \`github_task(action:'diagnose_ci')\` | 定位失败 job/step 并萃取日志锚点 |
| \`git describe\` + \`git log\` | \`github_task(action:'prepare_release')\` | 推导版本 + 生成 notes 草稿（不发版） |

**Status（github_status，2 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh status\` | \`github_status(action:'view')\` | 跨仓待办大盘与动态 |
| — | \`github_status(action:'health')\` | 工具链健康度与降级率审计 |

**Agent Task（github_agent_task，3 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh agent-task list\` | \`github_agent_task(action:'list')\` | 智能体编码任务列表 |
| \`gh agent-task view\` | \`github_agent_task(action:'view', task_id:…)\` | 任务状态与日志，ID 必填 |
| \`gh agent-task create\` | \`github_agent_task(action:'create', prompt:…)\` | 向云端 Agent 派发任务 |

**Discussion（github_discussion，5 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh discussion list\` | \`github_discussion(action:'list')\` | 社区与团队讨论列表 |
| \`gh discussion view\` | \`github_discussion(action:'view', discussion_number:…)\` | 讨论正文与回复楼层 |
| \`gh discussion create\` | \`github_discussion(action:'create', title:…, category:…, body:…)\` | 发起新讨论，三项必填 |
| \`gh discussion edit\` | \`github_discussion(action:'edit', discussion_number:…)\` | 修改讨论标题或正文 |
| \`gh discussion comment\` | \`github_discussion(action:'comment', discussion_number:…, body:…)\` | 追加讨论评论 |

**Project（github_project，6 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh project list\` | \`github_project(action:'list')\` | 项目看板列表，默认 @me |
| \`gh project view\` | \`github_project(action:'view', project_number:…)\` | 项目元数据与描述 |
| \`gh project item-list\` | \`github_project(action:'item-list', project_number:…)\` | 任务条目看板 |
| \`gh project item-add\` | \`github_project(action:'item-add', project_number:…, url:…)\` | 关联 Issue/PR 到看板 |
| \`gh project item-create\` | \`github_project(action:'item-create', project_number:…, title:…)\` | 创建草稿条目 |
| \`gh project item-delete\` | \`github_project(action:'item-delete', item_id:…, confirm:true)\` | 移除条目，需 confirm |

**Codespace（github_codespace，4 action）**
| gh 命令 | 插件调用 | 备注 |
| :--- | :--- | :--- |
| \`gh codespace list\` | \`github_codespace(action:'list')\` | 云端开发环境列表 |
| \`gh codespace view\` | \`github_codespace(action:'view', codespace:…)\` | 实例详情，名称必填 |
| \`gh codespace stop\` | \`github_codespace(action:'stop', codespace:…)\` | 关机防计费 |
| \`gh codespace delete\` | \`github_codespace(action:'delete', codespace:…, confirm:true)\` | 销毁实例，需 confirm |

#### 二、归属提示（命令域与工具名不同构）

- \`gh workflow …\` / \`gh search …\` / \`gh variable …\` 分别归 **github_run / github_repo / github_secret**（不是独立工具）
- \`gh api\` 的等价物是 \`github_api\`（全端点逃生门，支持 raw/paginate/jq）
- 人类侧在线查看（PR / Issue / Actions Run 详情弹窗）由插件 HTTP 路由提供（\`/api/github/pr-detail\`、\`/api/github/issue-detail\`、\`/api/github/run-detail\`、\`/api/github/run-logs\`），**不是工具 action**；Agent 侧对应能力分别是 \`github_pr(action:'view')\`、\`github_issue(action:'view')\`、\`github_run(action:'view')\`
- 图片查看：\`github_issue\`/\`github_pr\` 的 \`view_images\`、\`github_repo\` 的 \`readme\` + image_urls（插件独有能力，gh 无对应命令）
- 附件上传：\`github_issue\`/\`github_pr\` 的 \`attach_images\` 映射 gh ≥2.99 原生可重复 \`--attach\` flag（支持 create/edit/comment）
- 本地文件正文：\`gh issue create -F report.md\` 的等价写法是 \`github_issue(action:'create', body_file:'report.md')\`——「本地 md → Issue/PR/讨论/发版说明/请求体/任务 prompt」这条通道已由插件覆盖，文件由插件读取、正文经 stdin 交给 gh，**不经过模型上下文**；对应参数分别是 \`body_file\`（issue / pr / discussion / task）、\`notes_file\`（release）、\`input_file\`（api）、\`prompt_file\`（agent_task），相对路径按当前工作区解析

#### 三、未覆盖域引导（经 github_api 调用）

| gh 域 | 用途 | 推荐 REST 端点 |
| :--- | :--- | :--- |
| \`gh org\` | 组织信息 | \`orgs/{org}\` |
| \`gh auth/config/extension/alias\` | 本机配置类 | 多数无需 API（本机文件/命令） |
| \`gh browse\` | 打开浏览器 | 直接给用户 URL 即可 |
| \`gh attestation/gpg-key/ssh-key\` | 签名与密钥 | \`repos/{o}/{r}/attestations\` 等 |

> 用法示例：\`github_api(endpoint: 'repos/owner/repo/pulls')\`（原有 \`repos/{o}/{r}/labels\` 端点已由原生 \`github_label\` 工具接管）`,
    search_syntax: `### 🔍 GitHub 官方高级检索语法速查手册

在 \`github_repo\`、\`github_api\` 或搜索场景中，请严格遵守 GitHub 官方搜索语法：

1. **日期区间语法 (严格使用两点 .. 表示)**:
   - \`created:2026-10-01..2026-10-12\`（2026年10月1日到10月12日之间）
   - \`created:>2026-10-01\` 或 \`created:<2026-10-12\`
   - ⚠️ **禁忌**：GitHub 搜索**不支持**数字范围 \`6129..6695\`，这会导致静默返回 0 条结果。
2. **状态与类型修饰符**:
   - \`is:pr\`、\`is:issue\`、\`is:open\`、\`is:closed\`、\`is:merged\`、\`is:draft\`
3. **关联者修饰符**:
   - \`author:@me\`、\`author:username\`、\`assignee:@me\`、\`mentions:username\`
4. **CI 状态修饰符**:
   - \`status:success\`、\`status:failure\`、\`status:pending\`
5. **代码搜索范围限制**:
   - \`repo:owner/repo\`、\`path:src/\`、\`filename:package.json\`、\`extension:ts\``,
    troubleshooting: `### 🛠️ 常见故障诊断与自愈配方

1. **报 \`HTTP 422: "base", "head" weren't supplied\`**:
   - *原因*：使用 gh api 传递参数时缺少 \`-X GET\`，导致 gh 隐式将其视作 POST 新建 PR 请求。
   - *解法*：本插件已在底层自动补全 \`-X GET\`；若使用原始端点，确保直接将参数拼接在 URL query 或传递 method: 'GET'。
2. **报 \`HTTP 403: API rate limit exceeded\`**:
   - *原因*：GitHub 账号 API 配额耗尽或短时间内突发高并发被二级风控。
   - *解法*：等待当前小时重置，或减少无意义的循环轮询；使用高层工具的针对性过滤条件减少请求次数。
3. **报 \`Submission gate: stale fork\` 或上游门禁失败**:
   - *原因*：Fork 的仓库落后于主干，合并时带入了过期的配置或删除了近期条目。
   - *解法*：调用 \`github_repo(action: 'sync')\` 自动对齐 upstream 主干代码。
4. **报 \`System cannot find GitHub CLI (gh)\`**:
   - *解法*：宿主机尚未安装 gh。Windows 运行 \`winget install GitHub.cli\`，macOS 运行 \`brew install gh\`，然后执行 \`gh auth login\` 登录。
 5. **报 \`unknown command "skill" for "gh"\`**:
    - *原因*：\`gh skill\` 是 GitHub CLI 2.9x 引入的 preview 特性，宿主机版本过低。
    - *解法*：升级 gh（Windows: \`winget upgrade GitHub.cli\`；macOS: \`brew upgrade gh\`）后重试；升级前可改用 \`github_api\` 检索 \`SKILL.md\` 文件路径作为替代。
 6. **报 \`the token ... needs the '<scope>' scope\` (缺少权限)**:
    - *原因*：GitHub Token 缺少对应操作的最小 Scope 权限（如 Codespaces 需要 \`codespace\` 权限，Projects v2 需要 \`read:project\` 权限）。
    - *解法*：在系统终端执行单行自愈命令完成授权刷新（无需重启插件，即刻生效）：
      - Codespace: \`gh auth refresh -h github.com -s codespace\`
      - Project: \`gh auth refresh -s read:project\`
 7. **报 \`the '...' repository has discussions disabled\`**:
    - *原因*：目标 GitHub 仓库未开启 Discussions 社区功能。
    - *解法*：需管理员前往 GitHub 网页端 \`Settings -> General -> Features\` 勾选开启 \`Discussions\`。
 8. **操作被拦截提示 \`Awaiting confirmation\`**:
    - *原因*：对于高危破坏性操作（如合并 PR、删除分支、物理删除 Issue、清空构建缓存、删除密钥、销毁 Codespace），插件设置了强制安全确认防线，未确认时绝对不触发底层 CLI。
    - *解法*：审阅影响评估报告后，在参数中显式传入 \`confirm: true\` 即可放行。
 9. **\`log_failed\` 拉取很慢 / 报 \`unexpected EOF\` / 连接被重置**:
    - *原因*：GitHub 日志接口是「先打包再下载」，实测单次 4–40 秒，走代理时可能被中途掐断；矩阵构建下日志体量随 job 数线性增长。
    - *解法*：① 先 \`github_run(action:'view')\` 确认到底哪个 job 挂了，只对失败 job 重试；② 换 \`github_task(action:'diagnose_ci')\` 走一次性的结论包（内部同样是锚点萃取，但会顺带汇总相关文件）；③ 仍失败时改用 \`github_api\` 直接拉 job 日志端点，或让用户到 Actions 页面查看完整日志。
 10. **人类侧「提取失败日志」为何只给一小段 / 为什么最多 3 个 job**:
    - *原因*：弹窗内展示的是**锚点萃取后的片段**（失败块 + 上下文，无锚点时回退尾部 200 行），不是完整日志；一次点击最多串行拉 3 个失败 job，服务端总预算 90 秒——这是为了不让一次点击把面板卡住几分钟。
    - *解法*：需要完整日志或更多 job 时，让用户点弹窗右上角「GitHub ↗」，或由 Agent 用 \`github_run(action:'log_failed')\` / \`github_task(action:'diagnose_ci')\` 分批处理。
 11. **写操作没有弹审核窗就执行了 / 反过来每次都被拦住**:
    - *原因（不弹窗）*：① 该 action 不在当前档位范围内（默认 \`destructive\` 只覆盖作用域内 6 条：merge / revert / checkout+force / issue close / delete / transfer）；② 用户配了 \`approvalRules\` 把它放行了；③ DSH 权限预设是 \`danger-full-access\`——宿主把审批策略固定成 \`never\`，派发前直接判拒绝，谁也拦不住；④ 该调用是读操作或不属于 PR / Issue（其余 17 个 GitHub 工具走各自的 \`confirm\` 闸门）；⑤ \`read_only\` 档位在注册期就把写 action 从工具枚举里剪掉了，策略根本没机会跑。
    - *原因（总拦）*：档位是 \`all-writes\`，或者有一条 \`action:…\` / \`repo:…\` 规则把它改成了更严格的档位（**首条匹配即生效**，不是取最严格）。
    - *解法*：让用户到 设置 →「🕘 操作记录与审核」核对档位与规则框；规则框下方会显示「解析出 N 条、忽略 M 条」，写错的行会被点名。**不要靠反复重试去猜**——被拒绝后应先向用户确认意图。
 12. **审核被拒绝后该怎么做**:
    - *原因*：用户点了拒绝，工具当场失败，拒绝理由作为工具结果回到对话里。
    - *解法*：**不要重试同一个动作**。先向用户确认意图（换成什么参数、还是撤销）；若只是想核对现状，改用只读接口（\`view\` / \`list\` / \`diff\` / \`status\` / \`checks\`）。想减少打扰应让用户写规则（见 \`topic:'audit'\`），不要在参数里反复加 \`confirm: true\`——**\`confirm\` 不豁免审核**。
 13. **操作记录里查不到某次操作 / 面板显示「记录已关闭」或「存储不可用」**:
    - *原因*：记录作用域只有 PR / Issue 的**写**操作（读操作与其余 17 个 GitHub 工具本来就不记）；也可能是用户在设置里关掉了「启用操作记录」，或数据目录不可写导致降级。
    - *解法*：先看面板底部那行状态文案。关闭态下不写盘也不加载历史，历史文件仍在本地可清空；降级时窗口会给出具体原因（目录不可写等），此时记录功能停摆但 19 个工具照常工作。另注意记录现为**每进程一个段文件**（\`~/.dsh/data/dsh-github-flow/audit/\` 下 \`audit.<pid>-<时间>-<序号>.jsonl\`），读取时按时间合并，旧版单文件会在首次启动时自动迁入。
 14. **面板请求返回 401 / 403 / 503（响应是纯文本，不是 JSON）**:
    - *原因*：401 = DSH 会话凭据失效或被撤销；403 = 调用者不是 DSH 所有者、当前处于 \`read_only\` 档位，或目录不属于已注册工作区；503 = 宿主的准入服务或工作区注册表暂不可用。这些检查在读取请求体、调用 \`gh\` 之前完成。
    - *解法*：401 重新连接 DSH；403 核对当前是否为 DSH owner、是否开启只读档位、工作区是否仍注册；503 稍后刷新重试。不要通过重试写操作或改用 \`github_api\` 绕过——只读档位下该工具本身也不会注册。
 15. **只读模式下面板切分支 / 修改默认仓库被拒**:
    - *原因*：\`read_only\` 是硬语义，工具层与面板写入口同时生效；面板的 \`switch_branch\`、\`set_default_repo\` 会返回 403。
    - *解法*：确需写操作时，由所有者临时关闭 \`read_only\` 并重载插件，完成后再开启；这不是权限损坏，不需要重新登录或重装。`
};
export function createHelpTool(executor) {
    return wrapWithGate({
        name: 'github_help',
        description: 'GitHub 工具箱使用指南与官方命令手册。当你不确定该用哪个工具、需要特定操作的高级语法与示例、或排查 GitHub 报错时调用。',
        parameters: {
            type: 'object',
            properties: {
                topic: {
                    type: 'string',
                    enum: [
                        'overview',
                        'pr',
                        'issue',
                        'run',
                        'repo',
                        'api',
                        'release',
                        'secret',
                        'skill',
                        'label',
                        'ruleset',
                        'cache',
                        'gist',
                        'status',
                        'agent_task',
                        'discussion',
                        'project',
                        'codespace',
                        'task',
                        'audit',
                        'mapping',
                        'search_syntax',
                        'troubleshooting',
                    ],
                    description: '帮助主题分类。mapping 提供 gh 命令与插件工具的完整对照表（不确定某 gh 命令对应哪个工具时查询）。留空则返回全局工具箱导航。',
                },
                gh_command: {
                    type: 'string',
                    description: '可选：直接查询 GitHub CLI 官方原始命令帮助手册（例如 "pr create"、"search code"、"ruleset"）。',
                },
            },
        },
        output: {
            schema: { type: 'object' },
            render(args, value) {
                if (!value)
                    return [{ type: 'text', text: '无返回内容' }];
                if (typeof value.result === 'string') {
                    return [{ type: 'text', text: value.result }];
                }
                return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
            },
        },
        async execute(args, execContext) {
            const { cwd, sessionId } = executor.resolveExecScope(execContext);
            // 1. 若显式指定了 gh_command，直接透传查询官方离线手册
            if (args.gh_command && typeof args.gh_command === 'string') {
                let parts = args.gh_command.trim().split(/\s+/);
                // 容错调用方输入 "gh pr create" 带有前导 "gh" 的情形
                if (parts[0] === 'gh') {
                    parts.shift();
                }
                const res = await executor.run(['help', ...parts], { cwd, sessionId, rawText: true });
                if (!res.ok) {
                    return {
                        result: `未找到命令「gh ${args.gh_command}」的官方帮助手册：${res.error}\n建议通过 topic 参数查询内置指南。`,
                    };
                }
                return { result: res.rawOutput };
            }
            // 2. 查询内置知识库速查表
            // 类型防护：DSH 网关对 enum 参数的拦截强度依赖实现，Agent 仍可能传非字符串
            // （数字/对象/数组）。`-1 || 'overview'` 真值短路挡不住负数，会炸 toLowerCase。
            // 与上方 gh_command 分支的 typeof 防护保持同一强度。
            const rawTopic = typeof args.topic === 'string' && args.topic.trim() ? args.topic : 'overview';
            const topic = rawTopic.toLowerCase().trim();
            const content = KNOWLEDGE_BASE[topic];
            if (content) {
                return { result: content };
            }
            return {
                result: `未找到主题「${rawTopic}」的指南。可用主题：${Object.keys(KNOWLEDGE_BASE).join(', ')}。`,
            };
        },
    });
}
