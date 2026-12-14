/**
 * 独立沉浸式指南大窗口组件 (Dedicated Large Reader Modal)
 *
 * 核心设计理由与交互契约：
 * 1. 彻底从设置小窗口剥离，打造 920px 宽屏、85vh 高度的沉浸式阅读视界；
 * 2. 深度适配 DSH 主题系统，全套样式基于 CSS 类与主题变量，支持深色 (data-ds-dark-theme) 与浅色无缝自适应；
 * 3. 拒绝技术自嗨清单，从用户行动视角组织：3分钟快速上手、Agent实战Prompt、双界面图解与常见排错；
 * 4. 宽屏卡片排列，配备 Prompt 一键复制到剪贴板与短暂反馈气泡；
 * 5. 监听键盘 Esc 键与遮罩点击秒关，复制完指令直接回到聊天输入框发送，零打扰、不中断工作流。
 *
 * 【内容与代码同步的纪律】
 * 本文件里出现的工具数量、action 数量、Tab 名称、按钮文案，全部以当前代码为准：
 * 工具矩阵 = src/main.ts 的 19 处 ctx.tools.register；
 * Tab 布局 = src/client.ts 的 TAB_DEFS 与 src/ui/workspace-panel.ts 的五个标签；
 * 若后续增删工具或 Tab，必须同步改这里，否则用户会照着过时说明去找不存在的入口。
 */
export function GithubHelpModal(props) {
    if (!props.isOpen)
        return null;
    var [activeTab, setActiveTab] = React.useState(props.initialTab || "quickstart");
    var [copiedIdx, setCopiedIdx] = React.useState(-1);
    React.useEffect(function () {
        if (props.isOpen && props.initialTab) {
            setActiveTab(props.initialTab);
        }
    }, [props.isOpen, props.initialTab]);
    React.useEffect(function () {
        var onKeyDown = function (e) {
            if (e.key === "Escape" || e.keyCode === 27) {
                props.onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return function () { window.removeEventListener("keydown", onKeyDown); };
    }, [props.onClose]);
    var handleCopy = function (text, idx) {
        if (navigator.clipboard) {
            navigator.clipboard.writeText(text);
            setCopiedIdx(idx);
            setTimeout(function () { setCopiedIdx(-1); }, 2000);
        }
        else {
            prompt("请复制提示词：", text);
        }
    };
    var h = React.createElement;
    // 1. 顶部 Tab 导航项
    var tabs = [
        { id: "quickstart", label: "3分钟极速上手" },
        { id: "prompts", label: "Agent 提示词实战" },
        { id: "panels", label: "两大界面操作图解" },
        { id: "tools", label: "19 大工具速查" },
        { id: "faq", label: "常见自愈排错" },
    ];
    // 2. 渲染各 Tab 独立视图
    var renderContent = function () {
        if (activeTab === "quickstart") {
            return h("div", null, h("div", { className: "dsh-github-help-desc", style: { fontSize: "13px", marginBottom: "16px" } }, "你可以在 GitHub 工作台查看项目，在会话右栏检查当前仓库，也可以让 Agent 处理 PR、Issue 和 CI。按以下三步开始："), [
                {
                    step: "1",
                    title: "确认 GitHub CLI 登录状态",
                    desc: "本插件直接复用宿主机已有的安全登录态，绝不触碰任何明文 Token。",
                    actionText: "操作方式：在 DSH 任意聊天框输入 /gh 直接按回车；或查看右侧栏抽屉顶部的账号徽标。若显示未登录，在系统终端执行单行命令 gh auth login 即可完成授权。",
                },
                {
                    step: "2",
                    title: "打开你的代码仓库",
                    desc: "在 DSH 中打开任何包含 .git 的项目文件夹，插件将自动毫秒级绑定当前仓库上下文。",
                    actionText: "无需每次告诉 Agent 仓库叫什么名字，插件底层已自动完成 CWD 工作区绑定，提单与审查均精准面向当前项目。\n若当前是 Fork 仓库，右侧栏顶部会显示血缘行，可一键在「我的复刻」与「上游主干」之间切换基准仓库。",
                },
                {
                    step: "3",
                    title: "直接向 Agent 下达工作指令",
                    desc: "像和资深研发搭档协作一样，在聊天输入框中直接吩咐 Agent 处理日常 GitHub 任务。",
                    actionText: "初次体验试一试直接对 Agent 说：\n\"查看当前仓库有哪些开放的 PR，总结下改动要点\"",
                },
            ].map(function (s, i) {
                return h("div", { key: i, className: "dsh-github-help-card", style: { display: "flex", gap: "14px", alignItems: "flex-start" } }, h("div", { className: "dsh-github-help-step-badge" }, s.step), h("div", { style: { flex: 1 } }, h("div", { className: "dsh-github-help-title", style: { marginBottom: "4px" } }, s.title), h("div", { className: "dsh-github-help-desc", style: { marginBottom: "6px" } }, s.desc), h("div", { style: { fontSize: "12px", lineHeight: "1.6", whiteSpace: "pre-line", color: "inherit" } }, s.actionText)));
            }), 
            // 能力总览：让用户三秒钟知道这插件到底能干什么，而不是去翻 README
            h("div", { className: "dsh-github-help-card", style: { marginTop: "4px" } }, h("div", { className: "dsh-github-help-title", style: { marginBottom: "8px" } }, "能力总览：19 大工具 · 107 个业务动作 · 2 套可视化工作台 · 写操作审核与本地记录"), h("div", { style: { fontSize: "12px", lineHeight: "1.8", color: "var(--dsw-alias-label-secondary, #8b949e)" } }, "Agent 侧可直接调用 19 个 github_* 工具（PR 审查合并、Issue 任务流转、Actions 排障、免 clone 读文件、发版交付、Secrets 管理、Skills 生态、标签与规则集、构建缓存、Gist、跨仓待办大盘、Copilot 智能体、Discussions、Projects v2、Codespaces、运行时遥测与元指南）。", h("br"), "会话右侧栏有 5 个 Tab（Git / 未提交 / PR / Issues / Actions）。左侧 GitHub 工作台有 5 个标签。点击 PR、Issue 或 Actions 卡片即可查看详情和失败日志。", h("br"), "**写操作前有人把门、事后有账可查**：Agent 对 PR / Issue 的 21 个写操作（合并、关闭、删除、迁移、评论、编辑…）默认在真正执行前弹 DSH 官方审核窗——你点批准它才跑，点拒绝则工具当场失败并把「先确认意图」交回模型。每一次写操作还会在本地留一条可查、可删、可导出的记录，含当时提交的标题与正文原文（被拒绝的操作在 GitHub 上根本不存在，所以内容必须存本地）。两者都可按仓库 / 按 action 精细覆盖，也能整体关闭——详见「两大界面操作图解」第 4 节。", h("br"), "**面板访问边界（0.9.0 起）**：面板与 Agent 工具共享同一个 gh 登录态，但面板只对已认证的 DSH 所有者（owner）开放；401 表示重新连接 DSH，403 表示身份/只读档位/工作区不允许，503 表示准入或工作区服务暂不可用。")));
        }
        if (activeTab === "prompts") {
            var promptCards = [
                {
                    title: "场景一：自动创建 PR 并发起代码审查",
                    desc: "本地写完代码或实现新功能后，无需打开浏览器手动点点点，让 Agent 自主完成端到端提单。",
                    prompt: "帮我把当前分支创建一个 PR，标题简明概括改动要点，附带详细描述",
                    aiAction: "Agent 自动检查本地当前分支、比对与主干的 diff、推送到远程仓库并创建 GitHub PR，附带优雅的改动说明与关联标记。",
                },
                {
                    title: "场景二：CI / Actions 门禁报错秒级排查与自动修复",
                    desc: "构建挂了不用在网页反复翻几十页日志，直接吩咐 Agent 定位报错步骤并就地改代码。",
                    prompt: "检查当前仓库最近一次 CI 失败的原因，精确定位报错步骤并帮我尝试修复代码",
                    aiAction: "Agent 会调 github_task(action:'diagnose_ci') 或 github_run(action:'log_failed')：先定位失败 job/step，再按框架锚点萃取日志（pytest / node / Go / tsc / npm），最后汇总疑似相关文件。日志被截断时它会明确告诉你「总数未知」，不要当成「就这些失败」。",
                },
                {
                    title: "场景三：早会与每日任务待办盘点",
                    desc: "晨会前或开始工作时，一键拉取名下所有关联事项，做到心中有数。",
                    prompt: "帮我看看今天在 GitHub 上分配给我的 Issue 待办与等待我评审的 PR，汇总近期动态",
                    aiAction: "Agent 自动在账号维度跨仓库聚合所有分配给你的议题、等待评审的拉取请求以及提及你的动态，输出整洁紧凑的待办看板。",
                },
                {
                    title: "场景四：代码差异 (Diff) 安全审查与重构建议",
                    desc: "合并前把好最后一关，让大模型充当资深 Tech Lead 开展多维度代码走查。",
                    prompt: "审查当前分支与主干的代码差异 (diff)，检查是否存在潜在 Bug 或安全隐患并给出重构建议",
                    aiAction: "Agent 自动获取改动文件与行级差异，结合工程最佳实践逐项排查边界条件、内存泄漏、空指针与安全漏洞。",
                },
                {
                    title: "场景五：从用户报障截图直接定位问题",
                    desc: "用户提的 Issue 里贴了崩溃截图，Agent 可以直接「看」图，不用你手抄报错信息。",
                    prompt: "查看 Issue #42 的正文与截图，判断是哪个模块出的问题并给出修复方案",
                    aiAction: "Agent 调用 github_issue(view_images) 把正文与评论里的图片下载到本地并转为可读图像内容块，结合文字描述一起分析。",
                },
                {
                    title: "场景六：批量标签治理与跨仓库同步",
                    desc: "新仓库要配一套和主仓库一致的标签体系，手点太慢。",
                    prompt: "把 A 仓库的标签体系克隆到当前仓库，然后给所有 open 的 bug Issue 打上 triage 标签",
                    aiAction: "Agent 调用 github_label(clone) 复制标签颜色与描述，再按条件批量追加标签；删除类高危操作前会先返回影响评估要求你确认。",
                },
                {
                    title: "场景七：团队方案提案与开源 RFC 研讨",
                    desc: "需要和团队讨论架构思路或征集想法时，直接将讨论沉淀在 GitHub Discussions 知识库中。",
                    prompt: "在当前仓库发起一个关于 '优化前端构建性能' 的 RFC 讨论方案",
                    aiAction: "Agent 自动调用 Discussions 工具在指定分类下发起主题，格式化排版技术方案正文，并返回可供团队直达探讨的链接。",
                },
                {
                    title: "场景八：让 Agent 动手前先过我这关，动完手要有账可查",
                    desc: "不放心 Agent 直接合并、关闭、删 Issue？默认档位下这些高危写操作会在真正执行前弹窗等你点批准；事后每一条都能在「操作记录」里查到当时到底提交了什么。",
                    prompt: "帮我把这个修复合并进主干。合并前先确认我的改动没问题；做完把这次操作记录导出成 Markdown 给我存档",
                    aiAction: "Agent 调 github_pr(action:'merge') 时先触发 DSH 官方审核窗：卡片里给出「即将执行 + 目标状态 + 正文摘要」，你点批准才真正合并、点拒绝则工具当场失败并把「先确认意图」交回模型（不会偷偷重试）。操作记录里留下摘要、风险等级、成败与参数快照，并在窗口底栏用「导出 MD」带走。想让它以后对某个仓库 / 某类操作不再问，到 设置 →「操作记录与审核」写一行规则即可，例如 `repo:owner/name=off`。",
                },
            ];
            return h("div", null, h("div", { className: "dsh-github-help-desc", style: { fontSize: "13px", marginBottom: "14px" } }, "以下精选了开发者日常研发中最高频的 8 大真实协作场景。点击卡片右侧的「一键复制」按钮，直接粘贴到聊天输入框发给 Agent 即可："), promptCards.map(function (c, idx) {
                var isCopied = copiedIdx === idx;
                return h("div", { key: idx, className: "dsh-github-help-card" }, h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" } }, h("div", { className: "dsh-github-help-title" }, c.title), h("button", {
                    className: "dsh-github-btn-sm",
                    onClick: function () { handleCopy(c.prompt, idx); },
                    style: {
                        padding: "4px 10px",
                        fontSize: "12px",
                        background: isCopied ? "#2ea043" : "var(--dsw-alias-link, #0969da)",
                        color: "#ffffff",
                        borderColor: isCopied ? "#2ea043" : "var(--dsw-alias-link, #0969da)",
                        fontWeight: 600,
                        transition: "all 0.2s ease",
                    },
                }, isCopied ? "已复制到剪贴板！" : "一键复制 Prompt")), h("div", { className: "dsh-github-help-desc", style: { marginBottom: "10px" } }, c.desc), h("div", { className: "dsh-github-prompt-box" }, `"${c.prompt}"`), h("div", { style: { fontSize: "11px", color: "var(--dsw-alias-state-attention-primary, #d29922)", lineHeight: "1.4" } }, c.aiAction));
            }));
        }
        if (activeTab === "panels") {
            return h("div", null, h("div", { className: "dsh-github-help-desc", style: { fontSize: "13px", marginBottom: "16px" } }, "用主工作台浏览账号与工作区，在会话右侧栏查看单个仓库。"), [
                {
                    title: "1. GitHub 工作台 · 5 个标签",
                    items: [
                        "打开入口：点击 DSH 最左侧主导航栏的 Octocat 猫咪徽标，瞬间全屏展开；",
                        "有本地快照时先显示上次的数据，再按设置同步；",
                        "本地工作区：查看本地项目和子仓库的远端、分支、领先/落后与未提交文件数；",
                        "我的仓库：查看 GitHub 仓库、默认分支与 Star 数，支持关键词搜索；",
                        "Pull Requests：默认展示「全部」，顶部胶囊可切 Open / Merged / Closed 并显示各档计数；点击任一卡片在线唤起 PR 审阅工作台；",
                        "待办 Issues：按用户提单、指派给我、我创建的分类浏览，点击卡片查看详情；",
                        "组织：你所属组织的只读浏览入口——组织列表 → 组织聚合（仓库 / PR / Issue）→ 点仓库下钻到单仓库，面包屑可逐级退回；该视图只读，组织仓库的写操作请让 Agent 调用工具并显式传 repo 参数；",
                        "顶部工具栏可以打开操作记录、使用指南和设置。",
                        "访问边界：面板只对已认证的 DSH 所有者（owner）开放；401 重新连接 DSH，403 检查身份/只读档位/工作区注册，503 稍后刷新。创建 PR / Issue 请让 Agent 调用 github_pr / github_issue，旧面板快捷写请求已移除。",
                    ],
                },
                {
                    title: "2. 会话右侧栏 · 5 个 Tab",
                    items: [
                        "打开会话右侧栏的 GitHub 标签。存在多个子仓库时，先选择要显示的本地仓库；选择不影响会话目录或 Agent 目标。",
                        "仓库身份与切换：顶部展示当前关联仓库、Fork 血缘行与权限徽章（只读/可写）；若配置了多个 remote，可通过 RepoSelectorDropdown 下拉一键切换基准仓库；", "Git Tab：三段式提交时间线（待推送 / 待拉取 / 最近），默认 15 条、下滑触底自动加载；点任意提交行弹出完整 Commit 详情；提交详情里点「文件变更统计」的任意文件行，可再叠一层该文件的 Unified Diff 预览（Esc 先关 Diff、再关详情）；",
                        "未提交 Tab：实时监听本地未提交文件与状态码（?? 新增 / M 修改 / D 删除 / R 重命名），点击文件弹出该文件的 Unified Diff 弹窗（清单保留原位，可复制原文或在 DSH 中打开源码）；",
                        "PR Tab：展示全部 PR 并按状态过滤；带三态 CI 门禁、冲突检测、审核判定与 Draft 标示；点击卡片在线唤起 PR 审阅工作台（描述 / 评论 / 文件 Diff 双栏比对）；",
                        "Issues Tab：展示全部 Issue 并按状态过滤；点击卡片在线查看详情（Markdown 正文 / 评论时间线 / 标签色块 / 里程碑 / 关联 PR / 隐藏评论标注）；",
                        "Actions Tab：最近工作流运行记录与触发方式；点击卡片在线查看本次运行的 job / step 树（每步结论与耗时，失败步骤高亮，默认展开第一个失败 job），失败时可按需提取日志锚点片段（一次最多 3 个失败 job、服务端批次预算 90 秒）；",
                        "动静解耦架构：修改本地代码只定向查询本地 .git 核心元数据（耗时仅 5ms），绝对不发起远端网络请求，杜绝网络风暴。",
                    ],
                },
                {
                    title: "3. 详情弹窗的通用操作习惯",
                    items: [
                        "PR / Issue / Actions 三个弹窗都支持：按 Esc 或点击遮罩关闭、右上角「GitHub ↗」直达官方页面；",
                        "文件 Diff 弹窗可以叠在提交详情之上：Esc 或点遮罩先关 Diff，再按一次才关提交详情；弹窗内可「复制 Diff」原文或「在 DSH 中打开」查看文件源码；",
                        "Diff 弹窗对正文里的 `---` / `+++` 不会误判成文件头（按 hunk 解析），重命名文件按新路径展示、二进制文件给明确提示；",
                        "列表卡片上的「GitHub ↗」按钮是独立的浏览器外跳入口，点它不会触发弹窗（已做事件隔离）；",
                        "PR 弹窗的文件区可拖拽分隔条调宽、双击或点 ◀ 折叠；布局偏好会记在本地，下次打开保持原样；",
                        "长评论默认折叠（显示「⌄ 展开全部」），PR/Issue 正文默认展开——避免一屏被一段超长文字占满；",
                        "Actions 弹窗按 job 折叠/展开步骤，默认展开第一个失败 job；「提取失败日志」只在存在失败时出现，点一次拉一次（慢链路不做自动重试，失败可手动重试）；",
                        "日志片段是按失败锚点萃取过的——看到的是「失败块 + 上下文」或尾部 200 行，不是完整日志；要全文请点「GitHub ↗」。",
                    ],
                },
                {
                    title: "4. 操作记录与执行前审核 —— Agent 动了什么，事前能拦、事后能查",
                    items: [
                        "GitHub 工作台的「操作记录」显示本机所有工作区的记录；右侧栏顶部的时钟按钮只显示当前工作目录的记录（按路径精确匹配，子目录不算同一个工作区）。",
                        "记什么：只记 Agent 对 PR / Issue 的写操作（21 种），读操作不记；每条含人话摘要、仓库、工作区、风险等级、成败、人工审核结论，以及当时提交的参数原文（被拒绝的操作在 GitHub 上根本不存在，所以内容必须存本地）。",
                        "存在哪：`~/.dsh/data/dsh-github-flow/audit/` 下**每个进程一个段文件**（`audit.<pid>-<时间>-<序号>.jsonl`），读取时按时间合并。这样 desktop 与 cli 两个实例同时写也不会互相吃掉对方的行。总占用仍受一个字节预算约束（默认 8 MB，可设 1–64 MB），超预算先整段丢弃最旧的段。",
                        "段数上限 8：这是「最多几个进程同时写过」的护栏，不承担保留策略。旧版本的单个 `audit.jsonl` 会在升级后首次启动时自动迁进段文件，历史不丢。",
                        "自愈：断电留下半行是常态——坏行会被跳过而不是让整份记录报废；坏行比例超过 5%（且总行数 > 50）时自动重写该段，只保留能解析的行。",
                        "导出：操作记录窗口底栏有「导出 MD」「导出 JSON」。服务端不落文件，内容随响应回传给浏览器下载。Markdown 的决策列会明确区分「已批准 / 已拒绝 / 无客户端（没有可用的审核端）」——事后对账时这三者的含义完全不同。",
                        "条数与占用怎么读：面板上的「N 条记录」是**折叠后的记录数**（一次写操作算一条），磁盘上一条占 2–3 行 JSONL（intent / result 各一行，走过人工审核再加一行结论）——所以健康看板里的「N 行」一定比条数大，两个数字不是一回事。占用不足 1 MB 时按 KB 显示。设置页的条数是**全部**记录；从右侧栏工作区入口打开时只看本工作区，两边数字不同不代表出错。",
                        "执行前审核：设置 →「操作记录与审核」选档位（关闭 / 仅高危 / 全部写操作）。命中后由 DSH 官方审核弹窗接管输入区，批准才真正执行，拒绝则工具当场失败并把「不要重试、先确认意图」交回模型。",
                        "按仓库 / 按操作覆盖：同一分区有规则框，每行一条，例 `repo:owner/name=off`、`action:github_issue:comment=off`、`repo:acme/prod|action:github_pr:merge=off`（多维用 | 连接表示「同时满足」）。**首条匹配即生效**，一条都不匹配才用所选档位。写错的行会被忽略并在下方标出「解析出 N 条，忽略 M 条」，不会静默失效。",
                        "边界（重要）：本开关与 DSH 的权限预设无关——DSH 预设管的是宿主权限（沙箱 / 提权），本开关只管 GitHub 写操作的二次确认。另外只读档位（read_only）优先级更高：它在注册期就把写操作剪掉了，规则根本没机会跑。",
                        "多进程清空：清空要删多个进程的段，抢不到互斥锁时只能清自己那段。此时窗口会如实提示「另有 N 个来自其他进程的段未被清空」，**绝不会假装删干净**。",
                    ],
                },
            ].map(function (sec, idx) {
                return h("div", { key: idx, className: "dsh-github-help-card" }, h("div", { className: "dsh-github-help-title", style: { marginBottom: "8px" } }, sec.title), h("ul", { style: { margin: 0, paddingLeft: "18px", fontSize: "12px", lineHeight: "1.7", color: "var(--dsw-alias-label-secondary, #8b949e)" } }, sec.items.map(function (it, i) { return h("li", { key: i }, it); })));
            }));
        }
        if (activeTab === "tools") {
            var toolGroups = [
                {
                    group: "日常研发主力",
                    items: [
                        { name: "github_pr", desc: "PR 全生命周期：列表/详情/diff/checks/create/merge/review/ready/update_branch/revert/preview/checkout，含行级评论与附件上传" },
                        { name: "github_issue", desc: "Issue 任务流转：list/view/create/comment/edit/close/reopen/develop/transfer/pin/lock/delete/status，含截图查看 view_images" },
                        { name: "github_run", desc: "Actions 排障：list、view（run + job/step 树）、log_failed（失败步骤日志秒级提取）/rerun/cancel/trigger/download 与 workflow 启停" },
                        { name: "github_repo", desc: "仓库元数据、免 clone 读文件（read_file/read_dir）、跨仓检索（code/issues/prs/commits）、Fork 同步" },
                    ],
                },
                {
                    group: "交付与配置",
                    items: [
                        { name: "github_release", desc: "发版历史、自动生成说明、创建 Release、上传/下载构建资产" },
                        { name: "github_secret", desc: "Actions Secrets 与 Variables：列表/设置/删除（密文经 stdin 通道，绝不进命令行）" },
                        { name: "github_label", desc: "标签体系 CRUD 与跨仓库一键克隆（删除需 confirm）" },
                        { name: "github_ruleset", desc: "分支保护规则集查看与「为什么这个 PR 不能合」的策略排障" },
                        { name: "github_cache", desc: "Actions 构建缓存盘点、按 Key/ID 删除与全量清空（高危需 confirm）" },
                    ],
                },
                {
                    group: "生态与协作",
                    items: [
                        { name: "github_skill", desc: "Agent Skills 生态：跨仓检索/预览/安装/发布自检/批量更新" },
                        { name: "github_status", desc: "账号维度跨仓待办大盘 + 运行时健康度与 API 降级率审计" },
                        { name: "github_agent_task", desc: "Copilot 云端编码智能体：派活、查状态、拉会话日志" },
                        { name: "github_discussion", desc: "社区讨论与 RFC：列表/详情/发起/编辑/评论" },
                        { name: "github_project", desc: "Projects v2 看板：项目列表、条目增删与草稿任务" },
                        { name: "github_codespace", desc: "云端开发机：列表/详情/停止（防计费）/销毁" },
                        { name: "github_gist", desc: "代码片段与排障留痕：创建 Secret Gist、查看、编辑、删除" },
                    ],
                },
                {
                    group: "兜底与元能力",
                    items: [
                        { name: "github_api", desc: "REST / GraphQL 逃生门，支持 --jq 过滤与 raw 原文模式" },
                        { name: "github_help", desc: "全景命令映射、官方语法速查、gh 报错自愈，以及写操作审核与操作记录规则（topic: 'audit'）" },
                    ],
                },
            ];
            return h("div", null, h("div", { className: "dsh-github-help-desc", style: { fontSize: "13px", marginBottom: "14px" } }, "19 个 Agent 工具、合计 107 个业务动作（不含元指南的 23 个查询主题与 api 逃生门的 4 个 HTTP method）。你不必记住工具名——直接用自然语言描述目标，Agent 会自己挑工具。下表用于你了解能力边界，以及排查「为什么 Agent 说做不到」："), toolGroups.map(function (g, gi) {
                return h("div", { key: gi, className: "dsh-github-help-card" }, h("div", { className: "dsh-github-help-title", style: { marginBottom: "8px" } }, g.group), g.items.map(function (t, ti) {
                    return h("div", { key: ti, style: { display: "flex", gap: "10px", alignItems: "flex-start", padding: "5px 0", borderTop: ti === 0 ? "none" : "1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.06))" } }, h("code", {
                        style: {
                            flexShrink: 0,
                            width: "132px",
                            fontSize: "11px",
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                            color: "var(--dsw-alias-link, #0969da)",
                        },
                    }, t.name), h("span", { style: { fontSize: "12px", lineHeight: "1.6", color: "var(--dsw-alias-label-secondary, #8b949e)" } }, t.desc));
                }));
            }), h("div", { className: "dsh-github-help-card" }, h("div", { className: "dsh-github-help-title", style: { marginBottom: "8px" } }, "人类 Slash 指令"), h("div", { style: { fontSize: "12px", lineHeight: "1.9", color: "var(--dsw-alias-label-secondary, #8b949e)" } }, h("code", { className: "dsh-github-md-inline-code" }, "/gh"), " 或 ", h("code", { className: "dsh-github-md-inline-code" }, "/gh status"), " —— 账号与仓库健康度诊断（登录态、权限、网络、版本）；", h("br"), h("code", { className: "dsh-github-md-inline-code" }, "/gh upgrade"), " —— 一键跨平台自动升级插件；", h("br"), h("code", { className: "dsh-github-md-inline-code" }, "/gh help"), " —— 在聊天流中打印精简版指令与范例；", h("br"), "点击工作台顶部的「使用指南」或右侧栏的帮助按钮，可以再次打开本窗口。")));
        }
        if (activeTab === "faq") {
            var faqs = [
                {
                    q: "Q1: 界面提示「未登录 GitHub」或「Authentication Required」怎么办？",
                    a: "插件直接复用宿主系统的 GitHub CLI 登录态。请打开系统终端运行命令 `gh auth login`，依次选择 GitHub.com ➔ HTTPS ➔ 网页回车授权，一分钟内即可完成登录。登录完成后刷新界面即可自动识别。",
                },
                {
                    q: "Q2: 提示「缺少权限 (Scope)」或「SCOPE_REQUIRED」怎么办？",
                    a: "当调用项目看板（Projects v2）或云端开发机（Codespaces）时，GitHub 要求专有的 Token Scope。在系统终端执行对应的一键自愈命令完成增量授权即可（无需重新登录）：\n- 项目看板（只读）：`gh auth refresh -s read:project`\n- 项目看板（读写）：`gh auth refresh -s project`\n- 云端开发机：`gh auth refresh -h github.com -s codespace`",
                },
                {
                    q: "Q3: 点了一键升级提示「处于 24h 安全保护期 (防投毒策略)」怎么办？",
                    a: "这是 DSH 官方内置包管理器针对刚发布未满 24 小时新版本的供应链防投毒安全锁机制。\n- 立即体验：请先【完全退出关闭 DSH 应用程序】，然后在系统终端执行复制的手动安装命令；\n- 稍后升级：无需任何操作，新版本发版满 24 小时后，再次点击一键升级即可自动安装。",
                },
                {
                    q: "Q4: 使用代理节点时偶尔出现网络波动怎么办？",
                    a: "插件内置了 1s ➔ 2s ➔ 4s 的阶梯指数退避重试机制。代理节点若发生短时抖动断流，系统会自动在后台静默发起自愈重试，在节点恢复后瞬间平滑拉取最新数据，不会立刻亮出大红横幅打扰你。同时电脑联网恢复瞬间也会自动触发静默更新。",
                },
                {
                    q: "Q5: 右侧栏 PR / Issues 列表是空的，但 GitHub 网页上明明有记录？",
                    a: "先看顶部状态胶囊是不是停在某个具体档位（例如「Merged」）而该档确实为零——点「全部」即可看到所有记录。\n若「全部」也是空的，通常是两类原因：\n- 仓库关闭了 Issues 功能：面板会给出「该仓库未开启 Issues」的确定性提示，这不是故障；\n- 当前工作区没绑定对仓库：看右侧栏顶部显示的是哪个仓库，若不对可在仓库下拉里切换基准，或检查 `.git/config` 的 remote 配置。",
                },
                {
                    q: "Q6: 为什么改了代码，插件界面要重启 DSH 才生效？",
                    a: "如果你是在开发这个插件本身：后端 HTTP 路由是在插件 `apply()` 时一次性注册到宿主的 WebServer 上的，`pnpm run build` 只更新磁盘产物，不会给已运行的进程热注册新路由。改完代码需重启 DSH 才能挂上新端点。\n若只是普通使用，请忽略此条——正常升级走一键升级即可。",
                },
                {
                    q: "Q7: Actions 弹窗里点「提取失败日志」很久没反应，或报超时？",
                    a: "GitHub 的日志接口是「先打包再下载」，实测单次 4–40 秒，走代理时还可能被直接重置——这是上游链路特性，不是插件卡死。当前实现有三道闸：\n- 服务端单 job 上限 60 秒、整批总预算 90 秒；超预算的 job 会明确列出「未拉取，可单独重试」，不会静默丢掉；\n- 客户端 100 秒自动中止，避免按钮永远停在「正在下载日志…」；\n- 失败后弹窗内给「重试」，不做自动重试（重试会把等待时间叠加）。\n急的话点右上角「GitHub ↗」看完整日志，或让 Agent 调 `github_task(action:'diagnose_ci', run_id:'…')` 直接拿结论包。",
                },
                {
                    q: "Q8: 为什么 Actions 弹窗只能看 3 个失败 job 的日志？",
                    a: "一次点击串行拉 3 个 job 已经是 60–90 秒量级；矩阵构建下失败 job 可能有十几个，全拉会把一次点击变成几分钟。当前策略：只取前 3 个失败 job，并在按钮下方明示「共 N 个，其余请到 GitHub 查看」。需要逐个深挖时，让 Agent 用 `github_run(action:'log_failed', run_id:'…')` 或 `github_task(action:'diagnose_ci')` 分批处理更合适。",
                },
                {
                    q: "Q9: PR / Issue 正文里的图片显示不出来？",
                    a: "内联渲染只对 GitHub 自有图床生效（`user-attachments` / `user-images` / `private-user-images` / `raw` / `camo`）且必须是 https，其它域名的图会退化成可点文字链接，点开仍能在浏览器查看。\n- 显示成链接而不是图：图片不在上述域，或地址是 http；\n- 图裂（alt 文字 + 链接还在）：多半是浏览器到 GitHub 图床不通（开代理后重试），或私有仓库图片需要 `gh` 登录态；\n- 想让 Agent 直接看图：用 `github_issue(action:'view_images', issue_number:N)` 或 `github_pr(action:'view_images', pr_number:N)`。",
                },
                {
                    q: "Q10: 工作台的「组织」标签页是空的？能直接在里面操作组织仓库吗？",
                    a: "「组织」是只读浏览视图：组织列表 ➔ 组织聚合（仓库 / PR / Issue）➔ 下钻单仓库，面包屑可逐级退回。\n- 列表为空：当前账号未加入任何组织；也可能是当前 `gh` 登录态缺少组织读取权限，需要在重新授权时勾选 `read:org`（增量授权的操作方式见 Q2）；\n- 组织数上限 100，触顶会在列表下方提示；\n- 写操作：该视图刻意只读，请让 Agent 调对应工具并显式传 repo，例如 `github_pr(action:'create', repo:'org/repo', …)`——工具层本来就支持组织仓库，只是 UI 未开放写入口。",
                },
                {
                    q: "Q11: Agent 合并 / 关闭 / 删 Issue 时，为什么突然停下来等我点一下？不想被拦怎么调？",
                    a: "这是「执行前人工审核」在按默认档位 `仅高危` 工作：PR 合并 / 回滚 / 强制检出，Issue 关闭 / 删除 / 迁移这 6 类会先弹 DSH 官方审核窗，你点批准它才真正执行。审核窗由 DSH 接管输入区，弹窗里会给出「即将执行：动作｜对象标题」「对象现状（CI / 增删 / 评论数）」「将要提交的正文」，够直接拍板。\n- 想更松：设置 →「操作记录与审核」改成 `关闭`（完全不弹，高危操作仍需 `confirm: true`），或只对某些仓库 / 操作放行，例如在规则框写 `repo:owner/name=off`、`action:github_issue:comment=off`；\n- 想更严：改成 `全部写操作`，21 个写操作都会问；\n- 规则是**首条匹配即生效**，写错的行会被忽略并在框下方点名（不会静默失效）；\n- 注意两个例外：DSH 权限预设为 `danger-full-access` 时宿主把审批策略固定成 `never`，此时无论这里怎么选都不弹窗；`read_only` 只读档位优先级更高，它在注册期就把写操作剪掉了，规则根本没机会跑。",
                },
                {
                    q: "Q12: 「操作记录」里为什么查不到某次操作？记录存在哪、能带走吗？",
                    a: "先确认三件事：\n- **作用域**：记录只覆盖 PR / Issue 的**写**操作（21 个写 action）。读操作（查看 / 列表 / Diff / CI 状态）本来就不记，其余 17 个 GitHub 工具也不在记录里——它们的审计由各自的 `confirm` 闸门负责；\n- **开关**：设置 →「操作记录与审核」里的「启用操作记录」是否被关掉。关闭后不再写盘、启动也不再加载历史，面板会显示「记录已关闭」；\n- **降级**：数据目录不可写等故障会让记录降级停用，窗口里会明确写出原因，此时 19 个工具照常工作。\n位置与容量：`~/.dsh/data/dsh-github-flow/audit/` 目录下**每个进程一个段文件**（`audit.<pid>-<时间>-<序号>.jsonl`），读取时按时间合并——所以 desktop 与 cli 同时开着也不会互相吃掉对方的记录；旧版的单个 `audit.jsonl` 会在升级后首次启动时自动迁入，历史不丢。总占用受一个字节预算约束（默认 8 MB，可设 1–64 MB）。\n带走与删除：底栏有「导出 MD」「导出 JSON」，服务端不落文件、内容直接下载；Markdown 的决策列会区分「已批准 / 已拒绝 / 无客户端（没有可用的审核端）」。删除是真删磁盘字节；清空要删多个进程的段，抢不到互斥锁时只会清掉本进程那段，并如实提示「另有 N 个来自其他进程的段未被清空」。",
                },
                {
                    q: "Q13: 面板提示 401 / 403 / 503 怎么办？",
                    a: "这三类是宿主准入层的拒绝，响应可能是纯文本而不是 JSON：\n- `401`：DSH 会话凭据失效或被撤销。重新连接 DSH（或重新登录宿主）后再刷新面板。\n- `403`：当前不是 DSH 所有者（owner）、插件开启了 `read_only` 只读档位，或目录不属于已注册工作区。分别核对身份、设置 → 数据同步里的只读配置、以及工作区是否仍注册。\n- `503`：宿主的准入服务或工作区注册表暂不可用。稍后点「重新检查并刷新」，不要反复重放写操作。\n这些检查都在读取请求体和调用 `gh` 之前完成，被拒绝时不会产生远端副作用。",
                },
                {
                    q: "Q14: 为什么只有 DSH 所有者能打开面板？换个人登录 DSH 为什么不行？",
                    a: "面板的本意是操作**这台机器上的** GitHub 凭据与本地仓库，因此访问边界是「DSH 的所有者身份」，不是 GitHub 仓库的 owner。\n- 新宿主：WebServer 先完成认证，把已认证的 Peer 交给插件；\n- 旧宿主：精确路由先于 `/api` 前缀命中，插件调用 `connection.admit` 自行准入；\n- 两种路径都拿不到有效所有者身份时拒绝，不会退化成匿名访问。\n最低 DSH 版本为 `0.2.2-rc.5`；CLI / TUI 不挂 Web 服务，工具照常可用。",
                },
                {
                    q: "Q15: 开了 read_only 之后，为什么面板里切分支 / 改默认仓库也被拒？",
                    a: "`read_only` 是硬语义，覆盖工具与面板两条写入口：\n- 工具层：写 action 在注册期就被剪掉，`github_api` 整体不注册；\n- 面板：`switch_branch` 与 `set_default_repo` 直接返回 403，不会调用 `gh` 或 `git`。\n确需切分支或改默认仓库时，由 DSH 所有者临时关闭 `read_only` 并重载插件，完成后再开启。这不是登录态或权限损坏，不需要重新 `gh auth login`。",
                },
            ];
            return h("div", null, h("div", { className: "dsh-github-help-desc", style: { fontSize: "13px", marginBottom: "14px" } }, "常见环境、权限与网络问题的排查与自愈指引："), faqs.map(function (f, idx) {
                return h("div", { key: idx, className: "dsh-github-help-card" }, h("div", { className: "dsh-github-help-title", style: { marginBottom: "6px", fontSize: "13px" } }, f.q), h("div", { className: "dsh-github-help-desc", style: { lineHeight: "1.6", whiteSpace: "pre-line" } }, f.a));
            }));
        }
        return null;
    };
    return h("div", { className: "dsh-github-modal-overlay", onClick: props.onClose }, h("div", {
        className: "dsh-github-help-dialog",
        onClick: function (e) { e.stopPropagation(); },
    }, 
    // 顶部标题栏
    h("div", { className: "dsh-github-help-header" }, h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, h("h3", { style: { margin: 0, fontSize: "16px", fontWeight: 600, color: "inherit" } }, "DSH GitHub Flow · 使用指南与实战手册")), h("button", {
        style: { background: "none", border: "none", cursor: "pointer", fontSize: "18px", color: "var(--dsw-alias-label-secondary, #8b949e)", padding: "0 4px" },
        onClick: props.onClose,
        "aria-label": "关闭 (Esc)",
        title: "关闭 (Esc)",
    }, "✕")), 
    // 顶部分类 Segment 导航栏
    h("div", { className: "dsh-github-help-nav" }, tabs.map(function (t) {
        var isActive = activeTab === t.id;
        return h("button", {
            key: t.id,
            className: "dsh-github-help-tab-btn" + (isActive ? " active" : ""),
            onClick: function () { setActiveTab(t.id); },
        }, t.label);
    })), 
    // 主内容滚动区
    h("div", { className: "dsh-github-help-scroll-body" }, renderContent()), 
    // 底部工具栏
    h("div", { className: "dsh-github-help-footer" }, h("div", { style: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #8c959f)" } }, "提示：按键盘 Esc 键可随时快速关闭大窗口返回会话"), h("button", {
        className: "dsh-github-btn-sm",
        style: { padding: "6px 16px", fontWeight: 600 },
        onClick: props.onClose,
    }, "关闭窗口"))));
}
