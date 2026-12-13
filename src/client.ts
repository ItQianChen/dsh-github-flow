declare global {
  interface Window {
    __ModuleLoader__: {
      load(options: { id: string; factory: (require: any) => any }): void;
    };
  }
}

import { formatRelativeTime, rollupCiStatus, reviewDecisionBadge, eventLabel, fetchWithRetry, parseGitStatText } from './ui/utils.js';
// 状态→徽章映射与服务端 CLI 输出共用同一份实现（构建期被内联进本 bundle 的作用域）
import { prStateBadge, ciBadge, issueStateBadge } from './shared/state-badges.js';
import { GITHUB_PANEL_CSS, injectStyles } from './ui/styles.js';
import { renderOctocat, renderGitIcon, renderOctocatBadge, renderPluginBadge } from './ui/icons.js';
import {
  GLOBAL_OVERVIEW_CACHE_KEY,
  SYNC_SETTINGS_STORAGE_KEY,
  DEFAULT_SYNC_SETTINGS,
  getLocalSyncSettings,
  saveLocalSyncSettings,
  getStoredGlobalOverview,
  saveStoredGlobalOverview,
  clearStoredGlobalOverview,
  getCacheStorageMeta,
  getRightbarStorageKey,
  getStoredRightbarSnapshot,
  saveStoredRightbarData,
  getStoredHeaderCardsVisible,
  saveStoredHeaderCardsVisible,
  HEADER_CARDS_STORAGE_KEY,
  getStoredRightbarStateFilter,
  saveStoredRightbarStateFilter,
  PR_STATE_FILTERS,
  ISSUE_STATE_FILTERS,
} from './ui/storage.js';
import { BranchSelectorDropdown } from './ui/branch-selector.js';
import { RepoSelectorDropdown } from './ui/repo-selector.js';
import { AuthGuideCard } from './ui/auth-guide-card.js';
import { UpgradeNotificationCard } from './ui/upgrade-card.js';
import { NetworkAlertBanner, RepoNoticeBar } from './ui/network-banner.js';
import { resolveRepoBadges } from './ui/repo-badges.js';
import { SyncStatusBadge } from './ui/sync-status-badge.js';
import { CommitDetailModal } from './ui/commit-modal.js';
import { FileDiffModal } from './ui/file-diff-modal.js';
import { PrDetailModal } from './ui/pr-modal.js';
import { IssueDetailModal } from './ui/issue-modal.js';
import { RunDetailModal } from './ui/run-modal.js';
import { GlobalSyncSettingsModal } from './ui/sync-settings-modal.js';
import { GithubHelpModal } from './ui/help-modal.js';
import { AuditModal } from './ui/audit-modal.js';
import { GithubWorkspacePanel } from './ui/workspace-panel.js';

export {
  formatRelativeTime,
  rollupCiStatus,
  reviewDecisionBadge,
  eventLabel,
  parseGitStatText,
  GITHUB_PANEL_CSS,
  injectStyles,
  renderOctocat,
  renderGitIcon,
  renderOctocatBadge,
  renderPluginBadge,
  getLocalSyncSettings,
  saveLocalSyncSettings,
  getStoredGlobalOverview,
  saveStoredGlobalOverview,
  clearStoredGlobalOverview,
  getCacheStorageMeta,
  getRightbarStorageKey,
  getStoredRightbarSnapshot,
  saveStoredRightbarData,
  getStoredHeaderCardsVisible,
  saveStoredHeaderCardsVisible,
  HEADER_CARDS_STORAGE_KEY,
  getStoredRightbarStateFilter,
  saveStoredRightbarStateFilter,
  PR_STATE_FILTERS,
  ISSUE_STATE_FILTERS,
  BranchSelectorDropdown,
  RepoSelectorDropdown,
  AuthGuideCard,
  UpgradeNotificationCard,
  NetworkAlertBanner,
  RepoNoticeBar,
  resolveRepoBadges,
  SyncStatusBadge,
  CommitDetailModal,
  PrDetailModal,
  IssueDetailModal,
  RunDetailModal,
  GlobalSyncSettingsModal,
  GithubHelpModal,
  AuditModal,
  GithubWorkspacePanel,
};

window.__ModuleLoader__.load({
  id: "dsh-github-flow",
  factory: (require: any) => {
    var module = { exports: {} as any };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");
    // 只持有收窄后的导航回调，不持有整个 ctx 引用；卸载时经 ctx.effect 置空，避免闭包泄漏
    var activeOpenResource: ((address: string) => void) | null = null;

    /**
     * 按 DSH `fileAddressFor` 规范对文件路径逐段做组件编码：
     * 保留路径分隔符 `/` 与 Windows 盘符 `:`，禁止对整条路径一次 encodeURIComponent（会把 `/` 编成 `%2F`）。
     */
    function encodeResourceFilePath(filePath: string): string {
      return String(filePath)
        .replace(/\\/g, "/")
        .split("/")
        .map(function (seg: string, idx: number) {
          if (idx === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
          return encodeURIComponent(seg);
        })
        .join("/");
    }

    /**
     * 按容器记录的 Tab 键应用互斥显示状态（hidden 页 + active 按钮）。
     * 模块级纯 DOM 操作：渲染函数（switchTab 点击路径）与宿主组件的 effect
     * （SWR 重渲染校正路径）共用——后者是必须的：React 重渲染会按 VDOM 初值
     * 重设 hidden/active，用户手动切的 Tab 会被一次后台数据同步拽回默认页。
     */
    function applyTabState(container: HTMLElement, tabKey: string) {
      container.setAttribute("data-active-tab", tabKey);
      var rightbar = container.closest(".dsh-github-rightbar-container");
      if (rightbar) {
        rightbar.setAttribute("data-active-tab", tabKey);
      }
      var pages = container.querySelectorAll("[data-tab-page]");
      pages.forEach(function (page) {
        (page as HTMLElement).hidden = page.getAttribute("data-tab-page") !== tabKey;
      });
      var btns = container.querySelectorAll("[data-tab-btn]");
      btns.forEach(function (btn) {
        var active = btn.getAttribute("data-tab-btn") === tabKey;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
      });
    }

    /** 列表分页步长：与服务端 parseListLimit 的默认页大小保持一致（15） */
  var OVERVIEW_PAGE_SIZE = 15;

  function renderGithubRepoView(
      h: any,
      data: any,
      loading: boolean,
      error: string | null,
      onRefresh: () => void,
      isRightbar: boolean = false,
      updateInfo: any = null,
      syncStatus: string = "",
      lastSyncedAt: number = 0,
      onOpenSettings: ((section?: string) => void) | null = null,
      cwd: string | null = null,
      onSelectCommit: ((c: any) => void) | null = null,
      gitLogPagination: any = null,
      onShowToast: ((msg: string) => void) | null = null,
      onOpenHelp: (() => void) | null = null,
      onOpenFile: ((f: any) => void) | null = null,
      dirtyPagination: any = null,
      activeDiffFile: any = null,
      onSelectDiffFile: ((f: any) => void) | null = null,
      onCloseDiff: (() => void) | null = null,
      onOpenInDsh: ((filePath: string) => void) | null = null,
      headerCardsVisible: boolean = true,
      onToggleHeaderCards: (() => void) | null = null,
      onSelectPr: ((target: { number: number; repo: string }) => void) | null = null,
      // 必须追加在形参末尾：该函数有 17 个位置参数，插在中间会静默错位
      onSelectIssue: ((target: { number: number; repo: string }) => void) | null = null,
      /**
       * 状态筛选（默认 all）。
       * 为什么由组件传入而不是在本函数内 useState：本函数是每次渲染都重新执行的
       * 普通函数，内部调用 useState 会被 React 当成新的 Hook 序列直接抛错。
       * 状态必须住在 GithubRightbarBody 组件体内，这里只接收值与 setter。
       */
      prStateFilter: string = "all",
      issueStateFilter: string = "all",
      onChangePrFilter: ((v: string) => void) | null = null,
      onChangeIssueFilter: ((v: string) => void) | null = null,
      /**
       * PR / Issue / Actions 三个列表的「加载更多」回调（按 tab 独立触发）。
       */
      onLoadMoreLists: ((kind: string) => void) | null = null,
      /**
       * 各 Tab 的「正在加载更多」标记。
       *
       * 为什么需要它：请求往返几百毫秒到数秒，页脚不变化的话用户会以为点击没生效而连点，
       * 触发重复请求（服务端虽然有 loadingMoreListsRef 兜底，但界面必须有反馈）。
       */
      listLoading: { prs?: boolean; issues?: boolean; runs?: boolean } | null = null,
      /**
       * Actions 卡片点击 → Run 详情弹窗。
       * 同样必须追加在形参末尾（理由见上一条：位置参数错位不会报错，只会静默串值）。
       */
      onSelectRun: ((target: { runId: number; repo: string }) => void) | null = null,
      /**
       * 打开「操作记录」大窗口。
       * 同样必须追加在形参末尾：位置参数错位不会报错，只会静默串值。
       */
      onOpenAudit: (() => void) | null = null
    ) {
      var auth = data ? data.auth : null;
      var repo = data ? data.repo : null;
      var prs = (data && data.pullRequests) || [];
      var issues = (data && data.issues) || [];
      var runs = (data && data.runs) || [];

      /**
       * 列表「加载更多」页脚：与「未提交变更 / Git 提交记录」两个已有分页同视觉同交互。
       * 触发条件是服务端下发的 `*Truncated`（= 本次拉满，可能还有更早记录），不是本地条数比较——
       * 本地比不出「还有没有」。
       */
      /**
       * 列表「加载更多」页脚：与「未提交变更 / Git 提交记录」两个已有分页同视觉同交互。
       * 触发条件是服务端下发的 `*Truncated`（= 本次拉满，可能还有更早记录），不是本地条数比较——
       * 本地比不出「还有没有」。
       *
       * `loading` 为真时切换成「正在加载中」并禁用点击：请求往返可能几百毫秒到数秒，
       * 不反馈的话用户会以为点击没生效而连点，触发重复请求。
       */
      var renderListMore = function (kind: string, hasMore: any, count: number, loading?: boolean) {
        if (!hasMore || typeof onLoadMoreLists !== "function") return null;
        return h(
          "div",
          {
            key: "load-more-" + kind,
            style: {
              fontSize: "11px",
              opacity: loading ? 1 : 0.8,
              padding: "8px 0",
              textAlign: "center",
              cursor: loading ? "default" : "pointer",
            },
            onClick: function () { if (!loading) onLoadMoreLists(kind); },
            title: loading ? "正在加载更多…" : "点击加载更多（滚动到底部也会自动加载）",
            "aria-busy": loading ? "true" : "false",
          },
          loading
            ? "⏳ 正在加载中…"
            : "⬇️ 下滑或点击加载更多（已显示 " + count + " 条）"
        );
      };

      /**
       * 列表「到底了」终态提示。
       *
       * 只在「服务端说不能再加载了，但仓库里确实还有更早记录」时出现——
       * 触发条件是 `parseListLimit` 的 100 条硬上限被顶满（或搜索索引与列表口径不一致）。
       * 此时若什么都不说，用户看到「已加载 100 / 共 323」却没有入口，会以为界面坏了；
       * 说清楚「更早记录请到 GitHub 查看」才是诚实的收尾。
       */
      var renderListEnd = function (kind: string, hasMore: any, count: number, total: any) {
        if (hasMore) return null;
        if (typeof total !== "number" || count >= total) return null;
        return h(
          "div",
          {
            key: "list-end-" + kind,
            style: { fontSize: "11px", opacity: 0.6, padding: "8px 0", textAlign: "center" },
            title: "单次最多加载 100 条，更早的记录请在 GitHub 查看",
          },
          "已加载 " + count + " / 共 " + total + " 条，更早记录请到 GitHub 查看"
        );
      };

      var effectiveUpdateInfo = updateInfo || data?.updateInfo;
      var upgradeBannerEl = effectiveUpdateInfo && effectiveUpdateInfo.hasUpdate
        ? h(UpgradeNotificationCard, { updateInfo: effectiveUpdateInfo, isRightbar })
        : null;

      var networkAlertBannerEl = (syncStatus === "failed" || auth?.networkError || (error && data))
        ? h(NetworkAlertBanner, {
            isRightbar,
            networkErrorReason: auth?.networkErrorReason || error || "连接 GitHub API 超时或网络不可达，本次未能获取最新数据。",
            lastSyncedAt,
            onRefresh,
            onOpenProxy: function () {
              try { window.dispatchEvent(new CustomEvent("dsh-github-open-proxy")); } catch (e) {}
            },
          })
        : null;

      // 仓库配置提示条：与网络告警互斥展示。
      // 仓库关了 Issues 时不该同时出现「网络连接失败」——那是两件性质相反的事
      // （一个是稳定配置事实，一个是瞬时传输故障）。有真网络错误时以错误优先。
      var repoNoticeBarEl = networkAlertBannerEl
        ? null
        : h(RepoNoticeBar, { isRightbar, notices: data?.notices });

      var headerEl = h(
        "div",
        { className: "dsh-github-header" },
        h(
          "div",
          { className: "dsh-github-title" },
          renderOctocatBadge(isRightbar ? 26 : 30),
          h("h2", null, isRightbar ? "GitHub 仓库" : "GitHub 工作台"),
          renderPluginBadge(h),
          syncStatus ? h(SyncStatusBadge, { syncStatus, lastSyncedAt, isRightbar }) : null
        ),
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "6px" } },
          isRightbar && onToggleHeaderCards ? h(
            "button",
            {
              className: "dsh-github-btn-sm" + (!headerCardsVisible ? " active" : ""),
              onClick: onToggleHeaderCards,
              title: headerCardsVisible ? "收起上方仓库信息与快捷操作栏（增加下方工作区高度）" : "展开上方仓库信息与快捷操作栏",
              style: {
                padding: "4px 8px",
                fontSize: "11px",
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: "3px",
                cursor: "pointer",
              },
              "aria-expanded": headerCardsVisible ? "true" : "false",
            },
            headerCardsVisible ? "🔼 收起" : "🔽 展开"
          ) : null,
          h(
            "button",
            {
              className: "dsh-github-refresh-btn",
              onClick: onRefresh,
              disabled: loading,
            },
            loading ? "刷新中..." : "🔄 刷新"
          ),
          onOpenAudit ? h(
            "button",
            {
              className: "dsh-github-btn-sm",
              onClick: onOpenAudit,
              title: "查看 Agent 对 PR / Issue 的历史操作记录（保存在本地，可筛选与删除）",
              style: { padding: "4px 8px", fontSize: "12px" },
            },
            "🕘"
          ) : null,
          (onOpenHelp || onOpenSettings) ? h(
            "button",
            {
              className: "dsh-github-btn-sm",
              onClick: () => (onOpenHelp ? onOpenHelp() : (onOpenSettings && onOpenSettings("help"))),
              title: "打开使用帮助与实战手册大窗口（Esc 可退出）",
              style: { padding: "4px 8px", fontSize: "12px" },
            },
            "❓"
          ) : null,
          onOpenSettings ? h(
            "button",
            {
              className: "dsh-github-btn-sm",
              onClick: () => onOpenSettings("sync"),
              title: "配置数据同步节奏、本地缓存、网络代理与插件信息",
              style: { padding: "4px 10px" },
            },
            "⚙️"
          ) : null
        )
      );

      var gitSt = data && data.gitStatus;
      var relInfo = data && data.releaseInfo;
      var branchPr = data && data.branchPr;

      // 徽章推导交给纯函数（src/ui/repo-badges.ts）：
      // 判定规则需要可断言，而写在 JSX 里只能靠「bundle 里有没有这个词」检查。
      var repoPresentation = resolveRepoBadges(repo);
      var forkLine = repoPresentation.forkLine;
      var toneClass = function (tone: string) {
        return tone === "yellow" ? "dsh-badge-readonly" : "dsh-badge-" + tone;
      };
      var repoBadgesEl = repoPresentation.badges.length > 0
        ? repoPresentation.badges.map(function (b: any, i: number) {
            return h(
              "span",
              {
                key: "repo-badge-" + i,
                className: "dsh-github-badge " + toneClass(b.tone),
                style: { fontSize: "10px", padding: "0 6px", lineHeight: "16px", flexShrink: 0 },
                title: b.title,
              },
              b.text
            );
          })
        : null;

      var associatedRepos = repo && Array.isArray(repo.associatedRepos) ? repo.associatedRepos : [];
      var myForkCandidate = associatedRepos.find(function (r: any) {
        return !r.isCurrent && r.role === 'fork';
      });
      var quickSwitchForkEl = myForkCandidate
        ? h(
            "div",
            { className: "dsh-github-fork-line", style: { color: "var(--dsw-alias-link, #0969da)" } },
            "⑂ 本地复刻仓库: ",
            h("strong", { style: { color: "inherit" } }, myForkCandidate.nameWithOwner),
            h(
              "a",
              {
                href: "#",
                className: "dsh-github-switch-quicklink",
                title: `切换默认基准仓库为 ${myForkCandidate.nameWithOwner}`,
                onClick: function (e: any) {
                  e.preventDefault();
                  fetch("/api/github/action", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "set_default_repo",
                      cwd,
                      repo: myForkCandidate.nameWithOwner,
                      remote: myForkCandidate.remoteName,
                    }),
                  })
                    .then(function (r) { return r.json(); })
                    .then(function (j) {
                      if (j && j.ok) {
                        if (typeof onShowToast === "function") onShowToast(`✅ 已切换为我的复刻: ${myForkCandidate.nameWithOwner}`);
                        onRefresh();
                      } else {
                        if (typeof onShowToast === "function") onShowToast(`❌ 切换失败: ${j.error || j.message || "未知错误"}`);
                      }
                    })
                    .catch(function (err) {
                      if (typeof onShowToast === "function") onShowToast(`❌ 切换请求异常: ${err?.message || err}`);
                    });
                },
              },
              "⇄ 设为当前基准仓库"
            )
          )
        : null;

      var repoCardEl = (function () {
        const activeForkLine = forkLine;
        return h(
        "div",
        { className: "dsh-github-card" },
        h(
          "div",
          { className: "dsh-github-card-title", style: { display: "flex", justifyContent: "space-between", alignItems: "center" } },
          h("span", null, "当前工作区 GitHub 仓库"),
          repo && repo.stargazerCount !== undefined
            ? h(
                "a",
                {
                  href: `${repo.url}/stargazers`,
                  target: "_blank",
                  className: "dsh-github-badge",
                  style: {
                    textDecoration: "none",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "3px",
                    fontWeight: 600,
                    fontSize: "11px",
                    cursor: "pointer",
                    padding: "1px 6px",
                  },
                  title: `当前仓库 Star 数量: ${repo.stargazerCount}（点击前往 GitHub 查看）`,
                },
                "⭐ ",
                String(repo.stargazerCount)
              )
            : null
        ),
        h(
          "div",
          { className: "dsh-github-card-value" },
          repo
            ? h("a", { href: repo.url, target: "_blank", className: "dsh-github-repo-link" }, repo.nameWithOwner)
            /*
             * 本地 Git 与 GitHub 解耦：仓库存在但没有 GitHub 远端时，
             * 这是**正常状态**而不是错误，红色会让人以为插件坏了。
             * 真正「连本地仓库都没有」才用错误色。
             */
            : h(
                "span",
                { style: { color: gitSt ? "var(--dsw-alias-label-secondary, #656d76)" : "var(--dsw-alias-state-error-primary, #cf222e)" } },
                gitSt ? "未关联 GitHub 远端（本地 Git 可用）" : "未检测到关联的 GitHub 仓库"
              ),
          repoBadgesEl,
          repo
            ? h(RepoSelectorDropdown, {
                associatedRepos: repo.associatedRepos,
                currentRepo: repo.nameWithOwner,
                cwd,
                onRepoSwitched: () => onRefresh(),
                showToast: onShowToast || (() => {}),
              })
            : null,
          repo
            ? h(BranchSelectorDropdown, {
                currentBranch: gitSt?.branch || repo.defaultBranch || "main",
                cwd,
                branchesData: data?.branches,
                onBranchSwitched: () => onRefresh(),
                showToast: onShowToast || (() => {}),
              })
            : null
        ),
        // 快捷切换行：针对“当前展示源仓库但本地检测到个人复刻”的一键切换交互
        quickSwitchForkEl,
        // fork 血缘行：告诉用户「这个 fork 的上游是谁」，上游名可点击
        activeForkLine
          ? h(
              "div",
              { className: "dsh-github-fork-line" },
              "⑂ fork 自 ",
              h(
                "a",
                {
                  href: activeForkLine.parentUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  title: `打开上游仓库 ${activeForkLine.parentNameWithOwner}`,
                },
                activeForkLine.parentNameWithOwner
              ),
              associatedRepos.some((r: any) => !r.isCurrent && r.nameWithOwner.toLowerCase() === activeForkLine.parentNameWithOwner.toLowerCase())
                ? h(
                    "a",
                    {
                      href: "#",
                      className: "dsh-github-switch-quicklink",
                      title: `切换为上游基准仓库 ${activeForkLine.parentNameWithOwner}`,
                      onClick: function (e: any) {
                        e.preventDefault();
                        fetch("/api/github/action", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "set_default_repo",
                            cwd,
                            repo: activeForkLine.parentNameWithOwner,
                            remote: "upstream",
                          }),
                        })
                          .then(function (r) { return r.json(); })
                          .then(function (j) {
                            if (j && j.ok) {
                              if (typeof onShowToast === "function") onShowToast(`✅ 已切为上游视角: ${activeForkLine.parentNameWithOwner}`);
                              onRefresh();
                            } else {
                              if (typeof onShowToast === "function") onShowToast(`❌ 切换失败: ${j.error || j.message || "未知错误"}`);
                            }
                          })
                          .catch(function (err) {
                            if (typeof onShowToast === "function") onShowToast(`❌ 切换请求异常: ${err?.message || err}`);
                          });
                      },
                    },
                    "⇄ 切为基准"
                  )
                : null
            )
          : null,
        repo && repo.description
          ? h("div", { className: "dsh-github-card-desc" }, repo.description)
          : null,
        auth && auth.loggedIn
          ? h("div", { className: "dsh-github-card-subtext" }, `CLI 认证账号: ${auth.user} (${auth.scopes?.join(", ") || "已登录"})`)
          : null,
        !repo
          ? h(
              "div",
              { className: "dsh-github-card-subtext" },
              gitSt
                ? "这个仓库还没有 GitHub 远端：本地 Git（分支 / 未提交 / 提交历史 / Diff）可以正常用；要让 PR / Issues / Actions 可用，请运行 `git remote add origin <url>` 后回到这里刷新。"
                : "若本地已有 git 仓库，请运行 `git remote add github <url>` 或 `git remote add origin <url>` 关联远程仓库。"
            )
          : null
      );
      })();

      var commitLog = data && data.commitLog;
      var renderCommitRow = function (c: any, tone: string) {
        return h(
          "div",
          {
            style: { display: "flex", alignItems: "baseline", gap: "8px", padding: "3px 6px", fontSize: "12px", cursor: "pointer", borderRadius: "4px" },
            className: "dsh-github-commit-row",
            title: `${c.subject}\n— ${c.author} · ${c.relative} · ${c.sha}\n（点击查看提交详情）`,
            onClick: function () {
              if (typeof onSelectCommit === "function") {
                onSelectCommit(c);
              }
            },
          },
          h("span", {
            style: {
              fontFamily: "monospace",
              fontSize: "11px",
              color: tone === "ahead" ? "var(--dsw-alias-state-success-primary, #1a7f37)"
                : tone === "behind" ? "var(--dsw-alias-state-attention-primary, #9a6700)"
                : "var(--dsw-alias-label-secondary, #656d76)",
              flexShrink: 0,
            },
          }, c.sha),
          h("span", {
            style: {
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            },
          }, c.subject),
          h("span", { style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary, #656d76)", whiteSpace: "nowrap", flexShrink: 0 } }, `${c.author} · ${c.relative}`)
        );
      };
      var gitSectionEl = h(
        "div",
        { className: "dsh-github-section" },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" } },
          h("h3", { style: { margin: 0, display: "flex", alignItems: "center", gap: "6px" } }, renderGitIcon(16, "#1296db"), "Git 记录"),
          relInfo
            ? h(
                relInfo.url ? "a" : "span",
                {
                  ...(relInfo.url ? { href: relInfo.url, target: "_blank" } : {}),
                  className: "dsh-github-badge" + (relInfo.isPrerelease ? " dsh-badge-purple" : " dsh-badge-green"),
                  style: { fontSize: "10px", textDecoration: "none", flexShrink: 0 },
                  title: `最新 Release: ${relInfo.tagName}${relInfo.isPrerelease ? "（预发布）" : ""}${formatRelativeTime(relInfo.publishedAt) ? ` · ${formatRelativeTime(relInfo.publishedAt)}发布` : ""}\n点击打开 Release 页`,
                },
                `🏷️ ${relInfo.tagName}`
              )
            : null
        ),
        gitSt
          ? h(
              "div",
              {
                style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "13px", marginBottom: "8px" },
                title: "ahead/behind 相对上次 git fetch 的快照（非实时）",
              },
              h(BranchSelectorDropdown, {
                currentBranch: gitSt.branch,
                cwd,
                branchesData: data?.branches,
                onBranchSwitched: () => onRefresh(),
                showToast: onShowToast || (() => {}),
              }),
              gitSt.hasUpstream
                ? h("span", null, `${gitSt.ahead > 0 ? "↑" + gitSt.ahead + " " : ""}${gitSt.behind > 0 ? "↓" + gitSt.behind : ""}${gitSt.ahead === 0 && gitSt.behind === 0 ? "✓ 与远程同步" : ""}`)
                : h("span", { style: { opacity: 0.7 } }, "↑? ↓?（无 upstream）"),
              gitSt.dirtyCount > 0
                ? h("span", null, `· ${gitSt.dirtyCount} 文件未提交`)
                : h("span", null, "· 工作区干净")
            )
          : null,
        commitLog && commitLog.aheadCommits && commitLog.aheadCommits.length > 0
          ? h(
              "div",
              { style: { marginBottom: "10px" } },
              h("div", { style: { fontSize: "12px", fontWeight: 600, marginBottom: "4px", color: "var(--dsw-alias-state-success-primary, #1a7f37)" } }, `↑ 本地领先远程 ${commitLog.aheadCommits.length} 个提交（待 push）`),
              commitLog.aheadCommits.map(function (c: any, i: number) { return h("div", { key: "a" + i }, renderCommitRow(c, "ahead")); })
            )
          : null,
        commitLog && commitLog.behindCommits && commitLog.behindCommits.length > 0
          ? h(
              "div",
              { style: { marginBottom: "10px" } },
              h("div", { style: { fontSize: "12px", fontWeight: 600, marginBottom: "4px", color: "var(--dsw-alias-state-attention-primary, #9a6700)" } }, `↓ 远程领先本地 ${commitLog.behindCommits.length} 个提交（待 pull · 快照口径）`),
              commitLog.behindCommits.map(function (c: any, i: number) { return h("div", { key: "b" + i }, renderCommitRow(c, "behind")); })
            )
          : null,
        (() => {
          var baseRecent = (commitLog && commitLog.recent) || [];
          var extraRecent = (gitLogPagination && gitLogPagination.extraCommits) || [];
          var allRecentCommits = baseRecent.concat(extraRecent);
          var totalCommits = commitLog && commitLog.totalCount;
          var loadingMore = Boolean(gitLogPagination && gitLogPagination.loadingMore);
          var hasMore = Boolean(gitLogPagination && gitLogPagination.hasMore);
          var onLoadMore = gitLogPagination ? gitLogPagination.onLoadMore : null;

          if (allRecentCommits.length === 0) return null;
          return h(
            "div",
            null,
            h(
              "div",
              { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" } },
              h("div", { style: { fontSize: "12px", fontWeight: 600, opacity: 0.85 } }, "🕘 最近提交"),
              totalCommits
                ? h("div", { style: { fontSize: "11px", opacity: 0.6 } }, `${allRecentCommits.length} / ${totalCommits}`)
                : null
            ),
            allRecentCommits.map(function (c: any, i: number) { return h("div", { key: "r" + (c.sha || i) }, renderCommitRow(c, "recent")); }),
            h(
              "div",
              { style: { marginTop: "10px", textAlign: "center" } },
              loadingMore
                ? h("div", { style: { fontSize: "11px", opacity: 0.75, padding: "6px 0" } }, "⏳ 正在加载更多提交…")
                : (hasMore && onLoadMore)
                ? h(
                    "button",
                    {
                      className: "dsh-github-btn-sm",
                      style: {
                        cursor: "pointer",
                        padding: "4px 14px",
                        borderRadius: "14px",
                        border: "1px solid var(--dsw-alias-border-l2, #d0d7de)",
                        background: "var(--dsw-alias-bg-module-platform, #f6f8fa)",
                        color: "inherit",
                        fontSize: "11px",
                        lineHeight: "1.6",
                      },
                      onClick: onLoadMore,
                    },
                    `⬇️ 下滑或点击加载更多 (${allRecentCommits.length}${totalCommits ? " / " + totalCommits : ""})`
                  )
                : (allRecentCommits.length >= 15)
                ? h("div", { style: { fontSize: "11px", opacity: 0.5, padding: "4px 0" } }, `✓ 已加载全部 ${allRecentCommits.length} 条提交`)
                : null
            )
          );
        })(),
        !commitLog || ((commitLog.aheadCommits || []).length === 0 && (commitLog.behindCommits || []).length === 0 && (commitLog.recent || []).length === 0)
          ? h("div", { className: "dsh-github-empty" }, "无提交记录")
          : null,
        branchPr
          ? h(
              "div",
              { className: "dsh-github-item", style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", marginTop: "8px" } },
              h("span", null, "🔀"),
              branchPr.url
                ? h("a", { className: "dsh-github-item-title", href: branchPr.url, target: "_blank" }, `PR #${branchPr.number} ${branchPr.title}`)
                : h("span", { className: "dsh-github-item-title" }, `PR #${branchPr.number} ${branchPr.title}`),
              branchPr.isDraft ? h("span", { className: "dsh-github-badge dsh-badge-yellow" }, "DRAFT") : null
            )
          : null
      );

      var baseDirty = (gitSt && gitSt.dirtyFiles) || [];
      var extraDirty = (dirtyPagination && dirtyPagination.extraDirtyFiles) || [];
      var allDirtyFiles: any[] = [];
      var seenDirtyPaths = new Set();
      baseDirty.concat(extraDirty).forEach(function (f: any) {
        if (f && f.path && !seenDirtyPaths.has(f.path)) {
          seenDirtyPaths.add(f.path);
          allDirtyFiles.push(f);
        }
      });
      var visibleDirtyLimit = (dirtyPagination && dirtyPagination.visibleCount) || 15;
      var displayedDirty = allDirtyFiles.slice(0, visibleDirtyLimit);
      var totalDirtyCount = gitSt ? gitSt.dirtyCount : allDirtyFiles.length;
      var hasMoreDirtyToLoad = displayedDirty.length < totalDirtyCount;
      var dirtyHeaderTitle = gitSt && totalDirtyCount > displayedDirty.length
        ? `📁 未提交清单 (${displayedDirty.length} / ${totalDirtyCount})`
        : `📁 未提交清单 (${gitSt ? gitSt.dirtyCount : 0})`;

      // 清单常驻 + 弹窗叠加：原先 activeDiffFile 会把整个 section 换成二级视图，
      // 观感等同「另开一页」；改成 overlay 后关闭弹窗即回原位，列表滚动位置也不丢。
      var dirtySectionEl = h(
        "div",
        { className: "dsh-github-dirty-host" },
        h(
            "div",
            { className: "dsh-github-section" },
            h("div", { className: "dsh-github-section-header" }, h("h3", null, dirtyHeaderTitle)),
            !gitSt || gitSt.dirtyCount === 0
              ? h("div", { className: "dsh-github-empty" }, "工作区干净，没有未提交的变更 ✓")
              : h(
                  "div",
                  { style: { fontSize: "12px", lineHeight: "1.9" } },
                  displayedDirty.map(function (f: any, i: number) {
                    var statusColor = f.status === "??" ? "var(--dsw-alias-state-success-primary, #1a7f37)"
                      : f.status.indexOf("D") >= 0 ? "var(--dsw-alias-state-error-primary, #cf222e)"
                      : f.status.indexOf("M") >= 0 || f.status.indexOf("R") >= 0 ? "var(--dsw-alias-state-attention-primary, #9a6700)"
                      : "inherit";
                    var statusText = f.status === "??" ? "未跟踪新增"
                      : f.status.indexOf("D") >= 0 ? "已删除"
                      : f.status.indexOf("R") >= 0 ? "已重命名"
                      : "已修改";
                    return h(
                      "div",
                      {
                        key: f.path || i,
                        className: "dsh-github-dirty-item",
                        title: `${f.path} (${statusText} [${f.status}])\n点击查看代码改动对比 (Unified Diff)`,
                        onClick: function () {
                          if (typeof onSelectDiffFile === "function") {
                            onSelectDiffFile(f);
                          }
                        },
                      },
                      h("span", {
                        style: {
                          minWidth: "24px",
                          textAlign: "center",
                          opacity: 0.85,
                          fontSize: "11px",
                          fontFamily: "monospace",
                          color: statusColor,
                          fontWeight: 600,
                        },
                      }, f.status === "??" ? "??" : f.status),
                      h("span", { style: { wordBreak: "break-all", flex: 1, fontSize: "12px" } }, f.path)
                    );
                  }),
                  hasMoreDirtyToLoad
                    ? h(
                        "div",
                        { style: { marginTop: "10px", textAlign: "center" } },
                        dirtyPagination?.loadingMore
                          ? h("div", { style: { fontSize: "11px", opacity: 0.75, padding: "6px 0" } }, "⏳ 正在加载更多未提交变更…")
                          : h(
                              "div",
                              {
                                style: {
                                  fontSize: "11px",
                                  opacity: 0.7,
                                  padding: "6px 0",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  gap: "6px",
                                  cursor: "pointer",
                                  borderRadius: "4px",
                                },
                                title: "向下滑动滚轮或点击加载更多",
                                onClick: function () {
                                  if (dirtyPagination && typeof dirtyPagination.onLoadMore === "function") {
                                    dirtyPagination.onLoadMore();
                                  }
                                },
                              },
                              h("span", null, "⬇️ 向下滑动自动加载"),
                              h("span", { style: { fontFamily: "monospace" } }, `(${displayedDirty.length} / ${totalDirtyCount})`)
                            )
                      )
                    : totalDirtyCount > 15
                    ? h(
                        "div",
                        { style: { textAlign: "center", fontSize: "11px", opacity: 0.5, padding: "6px 0", marginTop: "8px" } },
                        `✓ 已加载全部 ${totalDirtyCount} 个未提交变更`
                      )
                    : null
                )
          ),
        activeDiffFile
          ? h(FileDiffModal, {
              file: activeDiffFile,
              cwd: cwd,
              onClose: onCloseDiff || (() => {}),
              onOpenInDsh: onOpenInDsh,
            })
          : null
      );

      // 快捷操作栏 (仅在检测到关联仓库时展示，未绑定仓库时不展示虚假按钮)
      var actionsBarEl = repo ? h(
        "div",
        { className: "dsh-github-quick-actions" },
        h(
          "button",
          {
            className: "dsh-github-action-btn",
            title: "在系统默认浏览器中打开当前仓库主页",
            onClick: () => {
              if (repo?.url) {
                window.open(repo.url, "_blank", "noopener,noreferrer");
              }
            },
          },
          "🌐 浏览器打开"
        ),
        h(
          "button",
          {
            className: "dsh-github-action-btn",
            title: "在系统默认浏览器中查看所有 Pull Requests",
            onClick: () => {
              if (repo?.url) {
                window.open(`${repo.url}/pulls`, "_blank", "noopener,noreferrer");
              }
            },
          },
          "🔀 查看所有 PRs"
        ),
        h(
          "button",
          {
            className: "dsh-github-action-btn",
            title: "在系统默认浏览器中打开 GitHub 官方对比与创建 Pull Request 页面",
            onClick: () => {
              if (repo?.url) {
                window.open(`${repo.url}/compare`, "_blank", "noopener,noreferrer");
              }
            },
          },
          "🚀 快速创建 PR"
        ),
        h(
          "button",
          {
            className: "dsh-github-action-btn",
            title: "在系统默认浏览器中查看当前仓库所有 Issues",
            onClick: () => {
              if (repo?.url) {
                window.open(`${repo.url}/issues`, "_blank", "noopener,noreferrer");
              }
            },
          },
          "📋 查看所有 Issues"
        ),
        h(
          "button",
          {
            className: "dsh-github-action-btn",
            title: "在系统默认浏览器中打开 GitHub 官方新建 Issue 页面",
            onClick: () => {
              if (repo?.url) {
                window.open(`${repo.url}/issues/new`, "_blank", "noopener,noreferrer");
              }
            },
          },
          "📝 新建 Issue"
        )
      ) : null;

      /*
       * PR 状态分组统计与筛选。
       *
       * 为什么计数必须在过滤之前算：胶囊上的数字要让用户知道「切过去有几条」，
       * 用过滤后的列表长度会得到「点了 Merged 之后 Open 显示 0」这种废信息。
       */
      var prByState = { open: 0, merged: 0, closed: 0 } as Record<string, number>;
      prs.forEach(function (pr: any) {
        var s = String(pr.state || "").toLowerCase();
        if (s === "open" || s === "merged" || s === "closed") prByState[s]++;
      });
      var filteredPrs = prs.filter(function (pr: any) {
        if (prStateFilter === "all") return true;
        // 未知状态（旧快照缺 state）只出现在「全部」里，不会被误塞进具体档
        return String(pr.state || "").toLowerCase() === prStateFilter;
      });

      // 空态文案要给人看，不能把内部档位键（merged）直接抛给用户
      var PR_STATE_LABEL: Record<string, string> = { all: "全部", open: "Open", merged: "Merged", closed: "Closed" };
      var prFilterLabel = PR_STATE_LABEL[prStateFilter] || "全部";

      /*
       * 计数口径：**优先用仓库真实总数**（服务端 GraphQL `search.issueCount` 下发），
       * 只有拿不到总数时才回落到「已加载条数」。
       *
       * 为什么不能直接用 prs.length：列表按页拉，prs.length 是「已加载」，
       * 用户每下滑一次它就从 15 → 30 → 45，看起来像仓库总数在变——这是 bug。
       */
      var prTotalCount = typeof data?.prTotal === "number" ? data.prTotal : prs.length;
      // Actions 总数来自 REST actions/runs.total_count；拿不到才回落已加载条数
      var runTotalCount = typeof data?.runTotal === "number" ? data.runTotal : runs.length;
      var prOpenCount = typeof data?.prOpenTotal === "number" ? data.prOpenTotal : prByState.open;
      var prMergedCount = typeof data?.prMergedTotal === "number" ? data.prMergedTotal : prByState.merged;
      var prClosedCount = typeof data?.prClosedTotal === "number" ? data.prClosedTotal : prByState.closed;

      var prPillsEl = h(
        "div",
        { className: "dsh-github-pills" },
        h(
          "button",
          { className: `dsh-github-pill-btn ${prStateFilter === "all" ? "active" : ""}`, "aria-pressed": prStateFilter === "all" ? "true" : "false", onClick: () => onChangePrFilter && onChangePrFilter("all") },
          `全部 (${prTotalCount})`
        ),
        h(
          "button",
          { className: `dsh-github-pill-btn ${prStateFilter === "open" ? "active" : ""}`, "aria-pressed": prStateFilter === "open" ? "true" : "false", onClick: () => onChangePrFilter && onChangePrFilter("open") },
          `🟢 Open (${prOpenCount})`
        ),
        h(
          "button",
          { className: `dsh-github-pill-btn ${prStateFilter === "merged" ? "active" : ""}`, "aria-pressed": prStateFilter === "merged" ? "true" : "false", onClick: () => onChangePrFilter && onChangePrFilter("merged") },
          `🟣 Merged (${prMergedCount})`
        ),
        h(
          "button",
          { className: `dsh-github-pill-btn ${prStateFilter === "closed" ? "active" : ""}`, "aria-pressed": prStateFilter === "closed" ? "true" : "false", onClick: () => onChangePrFilter && onChangePrFilter("closed") },
          `⚪ Closed (${prClosedCount})`
        )
      );

      // 空态必须区分「仓库确实没有」与「当前筛选下没有」——否则用户会把筛空当成数据丢失
      var prEmptyEl = prs.length === 0
        ? h("div", { className: "dsh-github-empty" }, "该仓库暂无 Pull Request 记录")
        : h("div", { className: "dsh-github-empty" }, `当前筛选「${prFilterLabel}」下无结果，共 ${prs.length} 条记录（切换到「全部」查看）`);

      var prSectionEl = h(
        "div",
        { className: "dsh-github-section" },
        h("div", { className: "dsh-github-section-header" }, h("h3", null, `🔀 Pull Requests（${prs.length} / 共 ${prTotalCount}）`)),
        prPillsEl,
        filteredPrs.length === 0
          ? prEmptyEl
          : h(
              "div",
              { className: "dsh-github-list" },
              filteredPrs.map((pr: any) => {
                var ci = rollupCiStatus(pr.statusCheckRollup);
                var rv = reviewDecisionBadge(pr.reviewDecision);
                var relTime = formatRelativeTime(pr.updatedAt);
                // 点击卡片 → 在线审阅弹窗；标题旁 ↗ 保留浏览器直达（stopPropagation 防冒泡）
                return h(
                  "div",
                  {
                    key: pr.number,
                    className: "dsh-github-item",
                    style: onSelectPr ? { cursor: "pointer" } : undefined,
                    title: onSelectPr ? "点击在线审阅该 PR（描述 / 评论 / 文件 Diff）" : undefined,
                    onClick: onSelectPr
                      ? function () {
                          onSelectPr({ number: Number(pr.number), repo: repo?.nameWithOwner || "" });
                        }
                      : undefined,
                  },
                  // 标题与跳转按钮必须同行：.dsh-github-item 本身是竖排 flex，
                  // 直接放按钮会让它独占一行、只剩一个裸 ↗ 字符（曾经的丑样）。
                  h(
                    "div",
                    { className: "dsh-github-pr-title-row" },
                    h("span", {
                      className: "dsh-github-item-title",
                      title: relTime ? `更新于 ${pr.updatedAt}（点击在线审阅）` : "点击在线审阅该 PR",
                    }, `${pr.isDraft ? "⚪ " : ""}#${pr.number} ${pr.title}`),
                    // 独立的浏览器直达入口：文字标签 + 边框，明确表达「外部跳转」
                    h("a", {
                      className: "dsh-github-pr-gh-btn",
                      href: pr.url,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      onClick: (e: any) => e.stopPropagation(),
                      title: "在浏览器打开该 PR（不进入在线审阅）",
                    }, "GitHub ↗")
                  ),
                  h(
                    "div",
                    { className: "dsh-github-item-meta" },
                    h("span", null, `${pr.headRefName} → ${pr.baseRefName}`),
                    // 状态徽章：与主面板保持一致，否则同一 PR 在两处显示不同信息。
                    // 状态→色调的映射来自 src/shared/state-badges.ts（服务端 CLI 输出用同一份），
                    // tone 直接就是 CSS 后缀，这里不再自己判 state。
                    (() => {
                      var b = prStateBadge(pr.state);
                      // neutral = 未知状态：旧实现对这些值不渲染徽章，保持一致
                      if (!b || b.tone === "neutral") return null;
                      return h("span", { className: "dsh-github-badge dsh-badge-" + b.tone }, b.label);
                    })(),
                    pr.mergeable === "CONFLICTING"
                      ? h("span", { className: "dsh-github-badge dsh-badge-red" }, "代码冲突")
                      : h("span", { className: "dsh-github-badge dsh-badge-green" }, "可合并"),
                    (() => {
                      // 命中判定保持旧白名单（只有 fail/pending/pass 渲染），
                      // 色调与文案则复用共享映射，避免同一状态两处颜色不一致
                      if (ci !== "fail" && ci !== "pending" && ci !== "pass") return null;
                      var cb = ciBadge(undefined, ci);
                      if (!cb) return null;
                      var text = ci === "fail" ? "❌ CI 失败" : ci === "pending" ? "⏳ CI 运行中" : "✅ CI 通过";
                      return h("span", { className: "dsh-github-badge dsh-badge-" + cb.tone }, text);
                    })(),
                    rv
                      ? h("span", { className: `dsh-github-badge dsh-badge-${rv.kind}` }, rv.text)
                      : null,
                    relTime ? h("span", null, relTime) : null
                  )
                );
              })
            )
      );

      // Issue 状态分组统计与筛选（与 PR 同一套口径：先统计全量再过滤）
      var issueByState = { open: 0, closed: 0 } as Record<string, number>;
      issues.forEach(function (issue: any) {
        var s = String(issue.state || "").toLowerCase();
        if (s === "open" || s === "closed") issueByState[s]++;
      });
      var filteredIssues = issues.filter(function (issue: any) {
        if (issueStateFilter === "all") return true;
        return String(issue.state || "").toLowerCase() === issueStateFilter;
      });

      var ISSUE_STATE_LABEL: Record<string, string> = { all: "全部", open: "Open", closed: "Closed" };
      var issueFilterLabel = ISSUE_STATE_LABEL[issueStateFilter] || "全部";

      // Issue 计数同 PR 口径：优先仓库真实总数，拿不到才回落已加载条数
      var issueTotalCount = typeof data?.issueTotal === "number" ? data.issueTotal : issues.length;
      var issueOpenCount = typeof data?.issueOpenTotal === "number" ? data.issueOpenTotal : issueByState.open;
      var issueClosedCount = typeof data?.issueClosedTotal === "number" ? data.issueClosedTotal : issueByState.closed;

      var issuePillsEl = h(
        "div",
        { className: "dsh-github-pills" },
        h(
          "button",
          { className: `dsh-github-pill-btn ${issueStateFilter === "all" ? "active" : ""}`, "aria-pressed": issueStateFilter === "all" ? "true" : "false", onClick: () => onChangeIssueFilter && onChangeIssueFilter("all") },
          `全部 (${issueTotalCount})`
        ),
        h(
          "button",
          { className: `dsh-github-pill-btn ${issueStateFilter === "open" ? "active" : ""}`, "aria-pressed": issueStateFilter === "open" ? "true" : "false", onClick: () => onChangeIssueFilter && onChangeIssueFilter("open") },
          `🟢 Open (${issueOpenCount})`
        ),
        h(
          "button",
          { className: `dsh-github-pill-btn ${issueStateFilter === "closed" ? "active" : ""}`, "aria-pressed": issueStateFilter === "closed" ? "true" : "false", onClick: () => onChangeIssueFilter && onChangeIssueFilter("closed") },
          `⚪ Closed (${issueClosedCount})`
        )
      );

      var issueEmptyEl = issues.length === 0
        ? h("div", { className: "dsh-github-empty" }, "该仓库暂无 Issue 记录")
        : h("div", { className: "dsh-github-empty" }, `当前筛选「${issueFilterLabel}」下无结果，共 ${issues.length} 条记录（切换到「全部」查看）`);

      var issueSectionEl = h(
        "div",
        { className: "dsh-github-section" },
        h(
          "div",
          { className: "dsh-github-section-header" },
          h("h3", null, `📋 仓库 Issues（${issues.length} / 共 ${issueTotalCount}）`),
          repo?.url
            ? h(
                "a",
                {
                  href: `${repo.url}/issues`,
                  target: "_blank",
                  style: { fontSize: "11px", color: "var(--dsw-alias-link, #0969da)", textDecoration: "none" },
                },
                "全部 ↗"
              )
            : null
        ),
        issuePillsEl,
        filteredIssues.length === 0
          ? issueEmptyEl
          : h(
              "div",
              { className: "dsh-github-list" },
              filteredIssues.map((issue: any) => {
                var cats = issue.categories || [];
                var badges: any[] = [];
                if (cats.includes("reported")) {
                  badges.push(h("span", { key: "rep", className: "dsh-github-badge dsh-badge-purple" }, "用户反馈"));
                }
                if (cats.includes("assigned")) {
                  badges.push(h("span", { key: "asn", className: "dsh-github-badge dsh-badge-blue" }, "已分配"));
                }
                if (cats.includes("created")) {
                  badges.push(h("span", { key: "crt", className: "dsh-github-badge dsh-badge-green" }, "我发起的"));
                }

                return h(
                  "div",
                  {
                    key: issue.number,
                    className: "dsh-github-item",
                    // 只加 cursor：内联 display:flex 会顶掉 .dsh-github-item 的 column 布局
                    style: onSelectIssue ? { cursor: "pointer" } : undefined,
                    title: onSelectIssue ? "点击在线查看该 Issue（正文 / 评论时间线 / 标签与里程碑）" : undefined,
                    onClick: onSelectIssue
                      ? function () {
                          onSelectIssue({ number: Number(issue.number), repo: repo?.nameWithOwner || "" });
                        }
                      : undefined,
                  },
                  // 标题行：标题 → 分类徽章 → 状态徽章 → GitHub 外跳，同一行
                  h(
                    "div",
                    { className: "dsh-github-pr-title-row" },
                    h("span", {
                      className: "dsh-github-item-title",
                      title: onSelectIssue ? "点击在线查看该 Issue" : undefined,
                    }, `#${issue.number} ${issue.title}`),
                    ...badges,
                    (() => {
                      var s = String(issue.state || "").toUpperCase();
                      if (s === "CLOSED") return h("span", { className: "dsh-github-badge dsh-badge-red" }, "CLOSED");
                      if (s === "OPEN") return h("span", { className: "dsh-github-badge dsh-badge-green" }, "OPEN");
                      return null;
                    })(),
                    h(
                      "a",
                      {
                        className: "dsh-github-pr-gh-btn",
                        href: issue.url,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        onClick: (e: any) => e.stopPropagation(),
                        title: "在浏览器打开该 Issue（不进入在线查看）",
                      },
                      "GitHub ↗"
                    )
                  ),
                  h(
                    "div",
                    { className: "dsh-github-item-meta" },
                    h("span", null, `由 ${issue.author?.login || "未知"} 提出`),
                    issue.assignees && issue.assignees.length > 0
                      ? h("span", null, `指派: ${issue.assignees.map((a: any) => a.login).join(", ")}`)
                      : null,
                    issue.labels && issue.labels.length > 0
                      ? issue.labels.map((lbl: any) =>
                          h("span", { key: lbl.name, className: "dsh-github-badge dsh-badge-yellow" }, lbl.name)
                        )
                      : null
                  )
                );
              })
            )
      );

      var runSectionEl = h(
        "div",
        { className: "dsh-github-section" },
        h("div", { className: "dsh-github-section-header" }, h("h3", null, `⚡ 最近 Actions 流水线（${runs.length} / 共 ${runTotalCount}）`)),
        runs.length === 0
          ? h("div", { className: "dsh-github-empty" }, "暂无工作流记录")
          : h(
              "div",
              { className: "dsh-github-list" },
              runs.map((r: any) =>
                h(
                  "div",
                  {
                    key: r.databaseId,
                    className: "dsh-github-item",
                    // 只加 cursor：内联 display:flex 会顶掉 .dsh-github-item 的 column 布局
                    style: onSelectRun ? { cursor: "pointer" } : undefined,
                    title: onSelectRun ? "点击在线查看该运行（job / step / 失败日志）" : undefined,
                    onClick: onSelectRun
                      ? function () {
                          onSelectRun({ runId: Number(r.databaseId), repo: repo?.nameWithOwner || "" });
                        }
                      : undefined,
                  },
                  // 标题与外跳必须同行拆开：Actions 卡片过去整行就是一个 <a>，
                  // 点击即跳浏览器；现在卡片本身要进弹窗，外跳必须独立成按钮并
                  // stopPropagation，否则点外跳会连带把弹窗也打开。
                  h(
                    "div",
                    { className: "dsh-github-pr-title-row" },
                    h("span", {
                      className: "dsh-github-item-title",
                      title: r.createdAt ? `始于 ${r.createdAt}（点击在线查看）` : "点击在线查看该运行",
                    }, r.name),
                    h("a", {
                      className: "dsh-github-pr-gh-btn",
                      href: r.url,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      onClick: (e: any) => e.stopPropagation(),
                      title: "在浏览器打开该运行（不进入在线详情）",
                    }, "GitHub ↗")
                  ),
                  h(
                    "div",
                    { className: "dsh-github-item-meta" },
                    h("span", null, `分支: ${r.headBranch}`),
                    r.event ? h("span", null, eventLabel(r.event)) : null,
                    formatRelativeTime(r.createdAt) ? h("span", null, formatRelativeTime(r.createdAt)) : null,
                    r.conclusion === "success"
                      ? h("span", { className: "dsh-github-badge dsh-badge-green" }, "✓ 成功")
                      : r.conclusion === "failure"
                      ? h("span", { className: "dsh-github-badge dsh-badge-red" }, "✕ 失败")
                      : h("span", { className: "dsh-github-badge dsh-badge-yellow" }, r.status)
                  ),
                  r.conclusion === "failure"
                    ? h("div", {
                        className: "dsh-github-card-subtext",
                        style: { fontSize: "11px", marginTop: "2px" },
                      }, `💡 点击卡片查看失败步骤与日志；或让 Agent 调用 github_task(action:'diagnose_ci', run_id:'${r.databaseId}')`)
                    : null
                )
              )
            )
      );

      var authGuideEl = (!auth?.loggedIn && !auth?.networkError && syncStatus !== "failed")
        ? h(AuthGuideCard, { auth, onRefresh, isRightbar })
        : null;

      var TAB_DEFS: Array<{ key: string; label: string; count: number | null; icon?: any }> = [
        { key: "git", label: "Git", count: null, icon: renderGitIcon(13, "#1296db") },
        { key: "dirty", label: "📁 未提交", count: gitSt ? gitSt.dirtyCount : null },
        // Tab 上的数字是**仓库总数**（不是已加载条数）：下滑加载更多时它必须纹丝不动
        { key: "prs", label: "🔀 PR", count: prTotalCount },
        { key: "issues", label: "📋 Issues", count: issueTotalCount },
        // Actions 没有可用的总数接口（gh/GraphQL 都不提供），保持已加载条数
        { key: "runs", label: "⚡ Actions", count: runTotalCount },
      ].filter(function (t) {
        if ((t.key === "git" || t.key === "dirty") && !gitSt) return false;
        return true;
      });
      var defaultTab = gitSt ? "git" : (prs.length === 0 && issues.length > 0 ? "issues" : "prs");

      var switchTab = function (container: HTMLElement, tabKey: string) {
        container.setAttribute("data-active-tab", tabKey);
        applyTabState(container, tabKey);
        var rightbar = container.closest(".dsh-github-rightbar-container");
        if (rightbar) {
          rightbar.setAttribute("data-active-tab", tabKey);
        }
      };

      var tabsBarEl = h(
        "div",
        { className: "dsh-github-tabs", style: { marginBottom: "12px" } },
        ...TAB_DEFS.map(function (t) {
          var labelText = t.count !== null ? `${t.label} (${t.count})` : t.label;
          return h(
            "button",
            {
              key: t.key,
              className: "dsh-github-tab-btn" + (t.key === defaultTab ? " active" : ""),
              "data-tab-btn": t.key,
              style: t.icon ? { display: "inline-flex", alignItems: "center", gap: "5px" } : undefined,
              onClick: function (e: any) {
                var container = (e.target as HTMLElement).closest("[data-active-tab]");
                if (container) switchTab(container as HTMLElement, t.key);
              },
            },
            t.icon ? [t.icon, " ", labelText] : labelText
          );
        })
      );

      var tabbedContentEl = h(
        "div",
        { "data-active-tab": defaultTab },
        tabsBarEl,
        h("div", { "data-tab-page": "prs", hidden: defaultTab !== "prs" }, prSectionEl, renderListMore("prs", data && data.prsTruncated, prs.length, Boolean(listLoading && listLoading.prs)), renderListEnd("prs", data && data.prsTruncated, prs.length, data && data.prTotal)),
        h("div", { "data-tab-page": "issues", hidden: defaultTab !== "issues" }, issueSectionEl, renderListMore("issues", data && data.issuesTruncated, issues.length, Boolean(listLoading && listLoading.issues)), renderListEnd("issues", data && data.issuesTruncated, issues.length, data && data.issueTotal)),
        h("div", { "data-tab-page": "runs", hidden: defaultTab !== "runs" }, runSectionEl, renderListMore("runs", data && data.runsTruncated, runs.length, Boolean(listLoading && listLoading.runs)), renderListEnd("runs", data && data.runsTruncated, runs.length, data && data.runTotal)),
        gitSt ? h("div", { "data-tab-page": "git", hidden: defaultTab !== "git" }, gitSectionEl) : null,
        gitSt ? h("div", { "data-tab-page": "dirty", hidden: defaultTab !== "dirty" }, dirtySectionEl) : null
      );

      return [
        headerEl,
        networkAlertBannerEl,
        repoNoticeBarEl,
        upgradeBannerEl,
        authGuideEl,
        headerCardsVisible ? repoCardEl : null,
        headerCardsVisible ? actionsBarEl : null,
        tabbedContentEl,
      ].filter(Boolean);
    }

    // 1. 右侧栏专属视图 (Right Sidebar Tab Body)
    function GithubRightbarBody(props: any) {
      var sessionId = props ? props.sessionId : null;
      // Rules of Hooks：useSessions 是框架注入的标准 Hook，必须在组件顶层无条件调用，
      // 不得随 sessionId 真假做条件分支或包进 try/catch（sessionId 判空留在 selector 内）。
      var useSessionsHook = props && typeof props.useSessions === "function" ? props.useSessions : null;
      var cwd: string | null = useSessionsHook
        ? (useSessionsHook((sessions: any) => (sessionId ? sessions?.byId?.[sessionId]?.cwd : null)) || null)
        : null;

      /*
       * 本地仓库候选与「本面板显示哪个仓库」的选择。
       *
       * 三条约束（来自 #22 的设计）：
       * 1. 选择只影响本面板：不写会话目录、不改 Agent 目标、不动 git 默认远端；
       * 2. 选择按 [会话, 工作区] 独立保存，多个会话同时打开同一父目录也互不干扰；
       * 3. 候选必须由服务端下发并在请求时二次校验，前端不得自行拼路径。
       */
      var [repoCandidates, setRepoCandidates] = React.useState(null as any);
      var [repoChoice, setRepoChoice] = React.useState(null as string | null);
      /** 上次选择的仓库在本次扫描里没找到（可能因扫描不完整），用于给出可见提示 */
      var [repoChoiceMissing, setRepoChoiceMissing] = React.useState(null as string | null);
      var repoChoiceKey = React.useMemo(function () {
        var raw = String(sessionId || "default") + "|" + String(cwd || "default");
        var hash = 0x811c9dc5;
        for (var i = 0; i < raw.length; i++) {
          hash ^= raw.charCodeAt(i);
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return "dsh_github_repo_choice_v1_" + hash.toString(36);
      }, [sessionId, cwd]);

      var readStoredChoice = function (key: string): string | null {
        try {
          var v = localStorage.getItem(key);
          return v && v.length > 0 ? v : null;
        } catch (e) {
          return null;
        }
      };
      var writeStoredChoice = function (key: string, value: string | null) {
        try {
          if (value) localStorage.setItem(key, value);
          else localStorage.removeItem(key);
        } catch (e) {}
      };

      React.useEffect(function () {
        setRepoChoice(readStoredChoice(repoChoiceKey));
        setRepoCandidates(null);
        if (!cwd) return;
        var cancelled = false;
        var url = "/api/github/local-repos?scope=session&cwd=" + encodeURIComponent(String(cwd)) +
          (sessionId ? "&sessionId=" + encodeURIComponent(String(sessionId)) : "");
        fetch(url)
          .then(function (res) { return res.json(); })
          .then(function (json) {
            if (cancelled || !json || !json.ok || !json.data) return;
            setRepoCandidates(json.data);
            /*
             * 偏好里记的仓库可能已经删除/改名。留着它会让面板静默退回父目录
             * 却仍显示「已选中」，用户以为自己在看 A、实际在看容器根。
             * 这里先验证再保留，失效就清掉并回到选择态。
             */
            var stored = readStoredChoice(repoChoiceKey);
            if (stored) {
              var list = Array.isArray(json.data.repositories) ? json.data.repositories : [];
              var stillThere = list.some(function (r: any) { return r.relativePath === stored; });
              if (!stillThere) {
                writeStoredChoice(repoChoiceKey, null);
                setRepoChoice(null);
                // 扫描不完整时「没找到」不等于「已删除」，如实说明而不是静默跳回父目录
                setRepoChoiceMissing(json.data.complete === false ? stored : null);
              } else {
                setRepoChoiceMissing(null);
              }
            }
          })
          .catch(function () { /* 发现失败不阻断面板，退回「按会话目录显示」 */ });
        return function () { cancelled = true; };
      }, [cwd, sessionId, repoChoiceKey]);

      // 当前应当用于「显示」的绝对目录；没有候选/未选择时与会话目录一致
      var viewCwd = React.useMemo(function () {
        var list = repoCandidates && Array.isArray(repoCandidates.repositories) ? repoCandidates.repositories : [];
        if (repoChoice) {
          var hit = list.filter(function (r: any) { return r.relativePath === repoChoice; })[0];
          if (hit && hit.root) return hit.root as string;
        }
        // 完整清单里只有一个仓库：直接显示它（不写入偏好，避免「自动」被当成用户选择）
        if (list.length === 1 && repoCandidates && repoCandidates.complete !== false) return list[0].root as string;
        return cwd;
      }, [repoCandidates, repoChoice, cwd]);

      /*
       * 请求参数：**会话目录 + 候选相对路径**，不再把绝对路径交给后端。
       *
       * 后端据此走候选解析（唯一授权来源），工作区内但被扫描排除的目录就无法被猜出来访问；
       * `viewCwd` 只留给界面显示（快照键、文件打开、详情弹窗）。
       */
      var repoQuery = function (extra?: string) {
        var qs = "cwd=" + encodeURIComponent(String(cwd || ""));
        if (sessionId) qs += "&sessionId=" + encodeURIComponent(String(sessionId));
        if (repoChoice) qs += "&relativePath=" + encodeURIComponent(repoChoice);
        return extra ? qs + "&" + extra : qs;
      };

      /*
       * 「父目录工作区 + 尚未选择仓库」是一个**独立的界面状态**，不是错误。
       *
       * 此时会话目录本身没有 .git，若照常请求概览，后端只能回一个空仓库态，
       * 面板就会显示「未检测到关联的 GitHub 仓库」——用户看到的是「坏了」，
       * 而真实原因是「你还没告诉我要看哪个子仓库」。
       */
      var candidateList = repoCandidates && Array.isArray(repoCandidates.repositories) ? repoCandidates.repositories : [];
      var needsRepoChoice = Boolean(repoCandidates) && !repoChoice && candidateList.length > 0 &&
        (candidateList.length > 1 || repoCandidates.complete === false);

      var initialSettings = React.useMemo(() => getLocalSyncSettings(), []);
      var [syncSettings, setSyncSettings] = React.useState(initialSettings);

      var initialSnapshot = React.useMemo(() => getStoredRightbarSnapshot(viewCwd), [viewCwd]);
      var [data, setData] = React.useState(initialSnapshot?.data || null);
      var [syncStatus, setSyncStatus] = React.useState(initialSnapshot ? "cached" : "loading");
      var [lastSyncedAt, setLastSyncedAt] = React.useState(initialSnapshot?.savedAt || 0);
      var [loading, setLoading] = React.useState(false);
      var [error, setError] = React.useState(null as string | null);
      var [updateInfo, setUpdateInfo] = React.useState(null as any);
      var [toastMsg, setToastMsg] = React.useState(null as string | null);
      var cloudTimerRef = React.useRef(null as any);
      var dataRef = React.useRef(data);
      // 列表分页游标按 Tab 独立维护：防止加载更多 PR 顺带把 Issue 和 Actions 也拉满膨胀
      var tabLimitsRef = React.useRef({
        prs: OVERVIEW_PAGE_SIZE,
        issues: OVERVIEW_PAGE_SIZE,
        runs: OVERVIEW_PAGE_SIZE,
      });
      var loadingMoreListsRef = React.useRef(false);
      // 各 Tab 的「正在加载更多」UI 标记（ref 只防重入，界面反馈必须走 state 才能重渲染）
      var [listLoading, setListLoading] = React.useState({ prs: false, issues: false, runs: false } as Record<string, boolean>);
      dataRef.current = data;
      var lastCwdRef = React.useRef(viewCwd);
      var containerRef = React.useRef(null as any);

      var showToast = (msg: string) => {
        setToastMsg(msg);
        setTimeout(() => setToastMsg(null), 5000);
      };

      React.useEffect(() => {
        if (lastCwdRef.current === viewCwd) return;
        lastCwdRef.current = viewCwd;
        tabLimitsRef.current = {
          prs: OVERVIEW_PAGE_SIZE,
          issues: OVERVIEW_PAGE_SIZE,
          runs: OVERVIEW_PAGE_SIZE,
        };
        var snap = getStoredRightbarSnapshot(viewCwd);
        setData(snap?.data || null);
        setSyncStatus(snap ? "cached" : "loading");
        setLastSyncedAt(snap?.savedAt || 0);
        setError(null);
      }, [viewCwd]);

      React.useEffect(function () {
        var onSettingsChange = function (e: any) {
          if (e && e.detail) {
            setSyncSettings(e.detail);
          }
        };
        var onCacheCleared = function () {
          setData(null);
          setLastSyncedAt(0);
          setSyncStatus("loading");
        };
        window.addEventListener("dsh-github-sync-settings-change", onSettingsChange);
        window.addEventListener("dsh-github-cache-cleared", onCacheCleared);
        return function () {
          window.removeEventListener("dsh-github-sync-settings-change", onSettingsChange);
          window.removeEventListener("dsh-github-cache-cleared", onCacheCleared);
        };
      }, []);

      React.useEffect(() => {
        var timer = setTimeout(function () {
          fetch("/api/github/check-update")
            .then(function (res) { return res.json(); })
            .then(function (json) {
              if (json && json.ok && json.data) {
                setUpdateInfo(json.data);
              }
            })
            .catch(function () {});
        }, 300);
        return function () { clearTimeout(timer); };
      }, []);

      var loadData = React.useCallback(async (forceRefresh = false) => {
        // 还没选仓库时不要请求：父目录本身不是仓库，请求只会得到一个误导性的空仓库态
        if (needsRepoChoice) {
          setSyncStatus("idle");
          setLoading(false);
          return;
        }
        if (!forceRefresh && syncSettings.strategy === "manual" && dataRef.current) {
          return;
        }

        if (forceRefresh || !dataRef.current) {
          setLoading(true);
        }
        setSyncStatus(dataRef.current ? "syncing" : "loading");
        setError(null);

        var controller = new AbortController();
        var timedOut = false;
        var timer = setTimeout(function () { timedOut = true; controller.abort(); }, 45000);
        try {
          if (forceRefresh) {
            await fetch("/api/github/refresh", { method: "POST", signal: controller.signal }).catch(() => {});
          }
          var url = "/api/github/overview";
          var params: string[] = [];
          if (forceRefresh) {
            params.push("force=true");
          }
          if (sessionId) {
            params.push("sessionId=" + encodeURIComponent(sessionId));
          }
          if (cwd) {
            params.push(repoQuery());
          }
          // 分页：PR / Issue / Actions 各自独立游标，避免相互膨胀
          params.push("prLimit=" + tabLimitsRef.current.prs);
          params.push("issueLimit=" + tabLimitsRef.current.issues);
          params.push("runLimit=" + tabLimitsRef.current.runs);
          if (params.length > 0) {
            url += "?" + params.join("&");
          }

          // 接入 1s/2s/4s 阶梯退避重试，平滑吸收代理节点与网络的偶发抖动断流
          var { res, json } = await fetchWithRetry(url, {}, {
            signal: controller.signal,
            maxRetries: 3,
            baseDelayMs: 1000,
            onRetry: (attempt) => {
              setSyncStatus("syncing");
              setError(`网络抖动，正在自愈重试 (${attempt}/3)...`);
            },
          });

          if (!res.ok) {
            var errText = (typeof json === "string" ? json : JSON.stringify(json)) || res.statusText;
            var msg = `后端服务未就绪 (${res.status}): ${errText}`;
            setSyncStatus("failed");
            setError(msg);
            if (forceRefresh) {
              showToast("❌ 刷新失败：" + msg);
            }
            return;
          }

          if (json.ok && json.data) {
            var isFail = Boolean(
              json.partialFailure ||
              json.data.partialFailure ||
              json.data.networkError ||
              json.data.auth?.networkError ||
              json.error
            );
            var failReason = String(
              json.error ||
              json.fetchError ||
              json.data.networkErrorReason ||
              json.data.auth?.networkErrorReason ||
              "拉取云端数据失败"
            );

            if (isFail) {
              setSyncStatus("failed");
              setError(failReason);
              // 失败响应也可能携带「本次新鲜解析」的仓库身份与认证态（后端在
              // 回退旧快照时已用新鲜 repo 覆盖旧值）。身份字段永远采纳，
              // 业务列表才走「非空才覆盖」的防冲刷策略。
              //
              // 为什么必须拆开：旧逻辑把「要不要整体替换」和「列表是否有内容」
              // 绑在一起，于是仓库身份修正会被空列表连坐否决——用户换了 remote
              // 之后面板永远显示旧仓库，刷新也救不回来。
              var curData = dataRef.current;
              if (curData) {
                var hasFreshList = (json.data.pullRequests?.length > 0 || json.data.issues?.length > 0);
                setData(function (prev: any) {
                  if (!prev) return json.data;
                  var merged = {
                    ...prev,
                    // 身份 / 认证 / 通知：始终采纳最新（这些字段不可能是「空数据假象」）
                    repo: json.data.repo || prev.repo,
                    auth: json.data.auth || prev.auth,
                    notices: json.data.notices,
                    updateInfo: json.data.updateInfo || prev.updateInfo,
                    lastUpdated: json.data.lastUpdated || prev.lastUpdated,
                  };
                  // 业务列表：仅有新内容时才替换，防止把「好数据」冲刷成空数组
                  if (hasFreshList) {
                    merged.pullRequests = json.data.pullRequests;
                    merged.issues = json.data.issues;
                    merged.issueStats = json.data.issueStats;
                  }
                  if (json.data.runs?.length > 0) {
                    merged.runs = json.data.runs;
                  }
                  return merged;
                });
              } else {
                setData(json.data);
              }
              if (forceRefresh) {
                showToast("❌ 刷新失败：" + failReason);
              }
            } else {
              setData(json.data);
              // 落快照前统一判定：带离线标记的数据不写（saveStoredRightbarData 内部还有一道），
              // 且身份变更后的快照会覆盖旧键——localStorage 的 key 是 cwd，天然随路径对齐。
              saveStoredRightbarData(viewCwd, json.data);
              var syncTs = json.fromCache && json.data.lastUpdated
                ? (Date.parse(json.data.lastUpdated) || Date.now())
                : Date.now();
              setLastSyncedAt(syncTs);
              setSyncStatus(json.fromCache ? "cached" : "fresh");
              setError(null);
              if (forceRefresh) {
                showToast("✅ 刷新成功，已同步最新数据");
              }
            }
            if (json.data.updateInfo) {
              setUpdateInfo(json.data.updateInfo);
            }
          } else if (dataRef.current) {
            setSyncStatus("failed");
            var failMsg = json.error || "获取状态失败";
            setError(failMsg);
            if (forceRefresh) {
              showToast("❌ 刷新失败：" + failMsg);
            }
          } else {
            setError(json.error || "获取状态失败");
          }
        } catch (err: any) {
          setSyncStatus("failed");
          var catchFailReason = (timedOut || err.name === "AbortError")
            ? "网络连接超时 (45 秒)：请检查网络或在代理设置中放行 127.0.0.1"
            : (err.message || "网络异常");
          setError(catchFailReason);
          if (forceRefresh) {
            showToast("❌ 刷新失败：" + catchFailReason);
          }
        } finally {
          clearTimeout(timer);
          setLoading(false);
          if (syncSettings.strategy === "auto") {
            scheduleNextCloudSync();
          }
        }
      }, [viewCwd, sessionId, syncSettings.strategy, needsRepoChoice]);

      var scheduleNextCloudSync = React.useCallback(() => {
        if (cloudTimerRef.current) clearTimeout(cloudTimerRef.current);
        if (syncSettings.strategy !== "auto") return;
        var interval = Math.max(300000, Number(syncSettings.cloudSyncIntervalMs) || 600000);
        cloudTimerRef.current = setTimeout(() => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            var onVisible = () => {
              if (document.visibilityState === "visible") {
                document.removeEventListener("visibilitychange", onVisible);
                loadData(false);
              }
            };
            document.addEventListener("visibilitychange", onVisible);
            return;
          }
          loadData(false);
        }, interval);
      }, [syncSettings.strategy, syncSettings.cloudSyncIntervalMs, loadData]);

      React.useEffect(() => {
        if (cloudTimerRef.current) clearTimeout(cloudTimerRef.current);
        if (syncSettings.strategy === "swr" || syncSettings.strategy === "auto") {
          var timer = setTimeout(function () { loadData(false); }, 300);
          return function () {
            clearTimeout(timer);
            if (cloudTimerRef.current) clearTimeout(cloudTimerRef.current);
          };
        } else if (!dataRef.current) {
          loadData(false);
        }
        return function () {
          if (cloudTimerRef.current) clearTimeout(cloudTimerRef.current);
        };
      }, [viewCwd, sessionId, syncSettings.strategy, syncSettings.cloudSyncIntervalMs, loadData, needsRepoChoice]);

      // 纯本地 Git 状态局部刷新：只更新未提交改动(Dirty)、分支与提交记录，彻底切断连带远端网络风暴
      var refreshLocalGit = React.useCallback(async () => {
        if (!cwd) return;
        try {
          var res = await fetch("/api/github/local-git-status?" + repoQuery());
          if (!res.ok) return;
          var json = await res.json().catch(() => null);
          if (json && json.ok && json.data) {
            setData((prev: any) => {
              if (!prev) return prev;
              var next = {
                ...prev,
                gitStatus: json.data.gitStatus !== undefined ? json.data.gitStatus : prev.gitStatus,
                commitLog: json.data.commitLog !== undefined ? json.data.commitLog : prev.commitLog,
                branches: json.data.branches !== undefined ? json.data.branches : prev.branches,
              };
              saveStoredRightbarData(viewCwd, next);
              return next;
            });
          }
        } catch {
          // 纯本地静默更新，网络异常或组件卸载不打扰用户
        }
      }, [viewCwd]);

      React.useEffect(() => {
        if (!syncSettings.localGitWatch || !cwd || !data?.repo) return;
        var aborted = false;
        var watchController = new AbortController();

        var pollWatch = async () => {
          while (!aborted) {
            try {
              var res = await fetch("/api/github/git-watch?" + repoQuery(), {
                signal: watchController.signal,
              });
              if (!res.ok) {
                await new Promise((r) => setTimeout(r, 6000));
                continue;
              }
              var json = await res.json().catch(() => null);
              if (aborted) break;
              if (json && json.changed) {
                // 仅局部刷新本地未提交文件、分支与提交记录，零网络流量，彻底切断连带远端网络风暴！
                refreshLocalGit();
              }
            } catch (err: any) {
              if (aborted || err.name === "AbortError") break;
              await new Promise((r) => setTimeout(r, 6000));
            }
          }
        };

        pollWatch();

        return () => {
          aborted = true;
          watchController.abort();
        };
      }, [viewCwd, data?.repo, syncSettings.localGitWatch, refreshLocalGit]);

      React.useEffect(() => {
        var container = containerRef && containerRef.current;
        if (!container) return;
        var active = container.getAttribute("data-active-tab");
        if (active) applyTabState(container, active);
      }, [data]);

      React.useEffect(() => {
        var onFocus = () => {
          if (!data?.auth?.loggedIn) {
            fetch("/api/github/auth?force=true")
              .then(function (res) { return res.json(); })
              .then(function (json) {
                if (json && json.ok && json.auth && json.auth.loggedIn) {
                  loadData(true);
                }
              })
              .catch(function () {});
          } else if (syncSettings.localGitWatch && data?.repo) {
            // 聚焦时若开启了本地 Git 监听，仅局部刷新本地状态，杜绝多余远端请求
            refreshLocalGit();
          }
        };

        var onOnline = () => {
          // 监听网络由断网恢复连接瞬间，自动静默发起一次全量同步，消除离线警告横幅并拉新
          loadData(false);
        };

        window.addEventListener("focus", onFocus);
        window.addEventListener("online", onOnline);
        return () => {
          window.removeEventListener("focus", onFocus);
          window.removeEventListener("online", onOnline);
        };
      }, [data, loadData, refreshLocalGit, syncSettings.localGitWatch]);

      var [aboutModalOpen, setAboutModalOpen] = React.useState(false);
      var [rightbarModalOpen, setRightbarModalOpen] = React.useState(false);
      var [rightbarModalSection, setRightbarModalSection] = React.useState("sync");
      var [helpModalOpen, setHelpModalOpen] = React.useState(false);
      // 操作记录大窗口：与帮助窗口同构，按需挂载（关闭即卸载，零常驻开销）
      var [auditModalOpen, setAuditModalOpen] = React.useState(false);
      var [selectedCommit, setSelectedCommit] = React.useState(null as any);
      // PR 在线审阅弹窗状态：{ number, repo }；为 null 时不挂载弹窗（零常驻开销）
      var [activePr, setActivePr] = React.useState(null as { number: number; repo: string } | null);
      // Issue 在线查看弹窗状态：与 PR 同构
      var [activeIssue, setActiveIssue] = React.useState(null as { number: number; repo: string } | null);
      // Run 在线详情弹窗状态：{ runId, repo }；为 null 时不挂载弹窗（零常驻开销）
      var [activeRun, setActiveRun] = React.useState(null as { runId: number; repo: string } | null);
      var [extraCommits, setExtraCommits] = React.useState([] as any[]);
      var [loadingMore, setLoadingMore] = React.useState(false);
      var [hasMoreCommits, setHasMoreCommits] = React.useState(true);

      var [visibleDirtyCount, setVisibleDirtyCount] = React.useState(15);
      var [extraDirtyFiles, setExtraDirtyFiles] = React.useState([] as any[]);
      var [loadingMoreDirty, setLoadingMoreDirty] = React.useState(false);
      var [hasMoreDirty, setHasMoreDirty] = React.useState(true);
      var [activeDiffFile, setActiveDiffFile] = React.useState(null as any);
      var [headerCardsVisible, setHeaderCardsVisible] = React.useState(() => getStoredHeaderCardsVisible());
      /*
       * 状态筛选：默认 all（= 能看见 closed/merged）。
       * 初值来自按 cwd 隔离的本地偏好，切仓库时在下面的 effect 里重新对齐。
       * 放在这里而不是 renderGithubRepoView 内部：那是普通函数，
       * 每次渲染都会重新执行，函数内 useState 会被当成新的 Hook 序列直接抛错。
       */
      var [prStateFilter, setPrStateFilter] = React.useState(() => getStoredRightbarStateFilter(viewCwd).pr);
      var [issueStateFilter, setIssueStateFilter] = React.useState(() => getStoredRightbarStateFilter(viewCwd).issue);

      var changePrFilter = React.useCallback(function (v: string) {
        if (PR_STATE_FILTERS.indexOf(v) < 0) return;
        setPrStateFilter(v);
        saveStoredRightbarStateFilter(viewCwd, { pr: v });
      }, [viewCwd]);

      var changeIssueFilter = React.useCallback(function (v: string) {
        if (ISSUE_STATE_FILTERS.indexOf(v) < 0) return;
        setIssueStateFilter(v);
        saveStoredRightbarStateFilter(viewCwd, { issue: v });
      }, [viewCwd]);

      var toggleHeaderCards = React.useCallback(() => {
        setHeaderCardsVisible(function (prev: boolean) {
          var next = !prev;
          saveStoredHeaderCardsVisible(next);
          return next;
        });
      }, []);

      React.useEffect(function () {
        setExtraCommits([]);
        setHasMoreCommits(true);
        setExtraDirtyFiles([]);
        setVisibleDirtyCount(15);
        setHasMoreDirty(true);
        setActiveDiffFile(null);
      }, [viewCwd, data]);

      /*
       * 切仓库时把筛选对齐到该仓库自己的偏好。
       *
       * 只依赖 cwd：若依赖 data 会在每次数据刷新时把用户刚点的筛选重置回上次
       * 落盘值——用户点「Merged」后恰逢后台 SWR 拉新，选择立刻跳回「全部」。
       */
      React.useEffect(function () {
        var stored = getStoredRightbarStateFilter(viewCwd);
        setPrStateFilter(stored.pr);
        setIssueStateFilter(stored.issue);
      }, [viewCwd]);

      /**
       * PR / Issue / Actions 列表的「加载更多」（独立游标维护）。
       *
       * 针对对应 Tab 单独累加步长，未处于当前焦点的 Tab 不增加 limit，
       * 从源头杜绝并发膨胀触发底层 125KB 截断。
       */
      var loadMoreTabList = function (kind: string) {
        if (loadingMoreListsRef.current) return;
        var validKey = kind === "prs" ? "prs" : kind === "issues" ? "issues" : kind === "runs" ? "runs" : null;
        if (!validKey) return;
        tabLimitsRef.current[validKey] = tabLimitsRef.current[validKey] + OVERVIEW_PAGE_SIZE;
        loadingMoreListsRef.current = true;
        // 立刻把该 Tab 的页脚切成「正在加载中」，请求结束后再切回来（成功失败都要复位）
        setListLoading(function (prev: Record<string, boolean>) {
          var next = Object.assign({}, prev);
          next[validKey as string] = true;
          return next;
        });
        loadData(true).finally(function () {
          loadingMoreListsRef.current = false;
          setListLoading(function (prev: Record<string, boolean>) {
            var next = Object.assign({}, prev);
            next[validKey as string] = false;
            return next;
          });
        });
      };

      var loadMoreCommits = function () {
        if (loadingMore || !hasMoreCommits) return;
        var baseCount = (data?.commitLog?.recent?.length || 0);
        var currentCount = baseCount + extraCommits.length;
        var total = data?.commitLog?.totalCount;
        if (total !== undefined && currentCount >= total) {
          setHasMoreCommits(false);
          return;
        }
        setLoadingMore(true);
        var url = "/api/github/git-log?" + repoQuery("limit=15&skip=" + currentCount);
        fetch(url)
          .then(function (r: any) { return r.json(); })
          .then(function (j: any) {
            setLoadingMore(false);
            if (j && j.ok && j.data && Array.isArray(j.data.commits)) {
              if (j.data.commits.length === 0) {
                setHasMoreCommits(false);
              } else {
                setExtraCommits(function (prev: any[]) { return prev.concat(j.data.commits); });
                if (j.data.totalCount !== undefined && (currentCount + j.data.commits.length) >= j.data.totalCount) {
                  setHasMoreCommits(false);
                }
              }
            } else {
              setHasMoreCommits(false);
            }
          })
          .catch(function () {
            setLoadingMore(false);
          });
      };

      var loadMoreDirtyFiles = function () {
        if (loadingMoreDirty) return;
        var total = data?.gitStatus?.dirtyCount || 0;
        var baseFiles = data?.gitStatus?.dirtyFiles || [];
        var loadedCount = baseFiles.length + extraDirtyFiles.length;

        // 若当前已持有的文件列表中还有未展示的内容，按 15 条步长递增展示窗口（0ms 纯前端瞬时响应）
        if (visibleDirtyCount < loadedCount) {
          setVisibleDirtyCount(function (prev: number) {
            return Math.min(prev + 15, loadedCount);
          });
          return;
        }

        // 若当前已展示数已经达到总数，说明全量全部展示完毕，无需发起请求
        if (visibleDirtyCount >= total && total > 0) {
          setHasMoreDirty(false);
          return;
        }

        // 仅在当前已知条数小于总数时向后端增量拉取后续条目
        setLoadingMoreDirty(true);
        var skip = loadedCount;
        var limit = 15;
        var url = "/api/github/uncommitted-files?" + repoQuery("limit=" + limit + "&skip=" + skip);

        var fetchWithFallback = async function () {
          try {
            var r = await fetch(url);
            if (r.status === 404) {
              // 自动无缝降级走常驻端点 /api/github/action
              r = await fetch("/api/github/action", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "get_uncommitted_files",
                  limit: limit,
                  skip: skip,
                  cwd: viewCwd || undefined,
                }),
              });
            }
            if (!r.ok) {
              setLoadingMoreDirty(false);
              return;
            }
            var j = await r.json().catch(function () { return null; });
            setLoadingMoreDirty(false);
            if (j && j.ok && j.data && Array.isArray(j.data.items)) {
              if (j.data.items.length === 0) {
                setHasMoreDirty(false);
              } else {
                setExtraDirtyFiles(function (prev: any[]) {
                  return prev.concat(j.data.items);
                });
                setVisibleDirtyCount(function (prev: number) {
                  return prev + j.data.items.length;
                });
                if (!j.data.hasMore || (loadedCount + j.data.items.length) >= total) {
                  setHasMoreDirty(false);
                }
              }
            } else {
              setHasMoreDirty(false);
            }
          } catch (e) {
            setLoadingMoreDirty(false);
          }
        };

        fetchWithFallback();
      };

      React.useEffect(function () {
        var el = containerRef && containerRef.current;
        if (!el) return;
        var onScroll = function () {
          var activeBtn = el.querySelector(".dsh-github-tab-btn.active");
          var activeTab = activeBtn ? activeBtn.getAttribute("data-tab-btn") : (el.getAttribute("data-active-tab") || "git");
          var threshold = 120;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < threshold) {
            if (activeTab === "git") {
              loadMoreCommits();
            } else if (activeTab === "dirty") {
              loadMoreDirtyFiles();
            } else if (activeTab === "prs" && data?.prsTruncated) {
              loadMoreTabList("prs");
            } else if (activeTab === "issues" && data?.issuesTruncated) {
              loadMoreTabList("issues");
            } else if (activeTab === "runs" && data?.runsTruncated) {
              loadMoreTabList("runs");
            }
          }
        };

        // 监听鼠标滚轮向下滚事件（即使用户收起卡片导致内容暂未撑出滚动条，只要向下滚轮也能瞬间响应！）
        var onWheel = function (e: any) {
          if (!e || e.deltaY <= 0) return;
          var activeBtn = el.querySelector(".dsh-github-tab-btn.active");
          var activeTab = activeBtn ? activeBtn.getAttribute("data-tab-btn") : (el.getAttribute("data-active-tab") || "git");
          var threshold = 120;
          var atBottom = (el.scrollHeight - el.scrollTop - el.clientHeight < threshold) || (el.scrollHeight <= el.clientHeight + 40);
          if (atBottom) {
            if (activeTab === "git") {
              loadMoreCommits();
            } else if (activeTab === "dirty") {
              loadMoreDirtyFiles();
            } else if (activeTab === "prs" && data?.prsTruncated) {
              loadMoreTabList("prs");
            } else if (activeTab === "issues" && data?.issuesTruncated) {
              loadMoreTabList("issues");
            } else if (activeTab === "runs" && data?.runsTruncated) {
              loadMoreTabList("runs");
            }
          }
        };

        el.addEventListener("scroll", onScroll, { passive: true });
        el.addEventListener("wheel", onWheel, { passive: true });
        return function () {
          el.removeEventListener("scroll", onScroll);
          el.removeEventListener("wheel", onWheel);
        };
      }, [data, extraCommits, loadingMore, hasMoreCommits, cwd, extraDirtyFiles, loadingMoreDirty, hasMoreDirty, visibleDirtyCount, headerCardsVisible]);

      // 视口充盈智能自适应：当用户点击收起卡片导致页面变矮、未能产生滚动条时，自动将后续条目拉取补齐！
      React.useEffect(function () {
        var el = containerRef && containerRef.current;
        if (!el) return;
        var timer = setTimeout(function () {
          var activeBtn = el.querySelector(".dsh-github-tab-btn.active");
          var activeTab = activeBtn ? activeBtn.getAttribute("data-tab-btn") : (el.getAttribute("data-active-tab") || "git");
          if (activeTab === "dirty") {
            var total = data?.gitStatus?.dirtyCount || 0;
            var hasMore = total > 0 && visibleDirtyCount < total;
            if (hasMore && el.scrollHeight <= el.clientHeight + 60) {
              loadMoreDirtyFiles();
            }
          }
        }, 120);
        return function () { clearTimeout(timer); };
      }, [headerCardsVisible, visibleDirtyCount, data]);

      React.useEffect(() => {
        var onOpenAbout = () => {
          var el = containerRef && containerRef.current;
          if (!el) return;
          var rect = el.getBoundingClientRect();
          var visible = rect.width > 0 && rect.height > 0;
          if (visible) setAboutModalOpen(true);
        };
        var onOpenProxy = () => {
          var el = containerRef && containerRef.current;
          if (!el) return;
          var rect = el.getBoundingClientRect();
          var visible = rect.width > 0 && rect.height > 0;
          if (visible) {
            setRightbarModalSection("proxy");
            setRightbarModalOpen(true);
          }
        };
        window.addEventListener("dsh-github-open-about", onOpenAbout);
        window.addEventListener("dsh-github-open-proxy", onOpenProxy);
        return () => {
          window.removeEventListener("dsh-github-open-about", onOpenAbout);
          window.removeEventListener("dsh-github-open-proxy", onOpenProxy);
        };
      }, []);

      var openRightbarSettings = (section?: string) => {
        if (section) {
          setRightbarModalSection(section);
        } else {
          setRightbarModalSection("sync");
        }
        setRightbarModalOpen(true);
      };

      var h = React.createElement;
      var toastEl = toastMsg
        ? h(
            "div",
            {
              style: {
                padding: "8px 12px",
                marginBottom: "10px",
                borderRadius: "6px",
                fontSize: "12px",
                background: toastMsg.startsWith("✅") ? "rgba(46, 160, 67, 0.15)" : "rgba(207, 34, 46, 0.15)",
                color: toastMsg.startsWith("✅") ? "var(--dsw-alias-state-success, #2ea043)" : "var(--dsw-alias-state-error-primary, #cf222e)",
                border: "1px solid " + (toastMsg.startsWith("✅") ? "rgba(46, 160, 67, 0.35)" : "rgba(207, 34, 46, 0.35)"),
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              },
            },
            h("span", null, toastMsg),
            h("button", { onClick: () => setToastMsg(null), style: { background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: "14px" } }, "✕")
          )
        : null;

      var openFileInDsh = function (f: any) {
        if (!f || !f.path) return;
        try {
          /*
           * 打开文件用的是**会话**相对路径，不是仓库相对路径。
           *
           * 子仓库 `frontend` 里的 `src/app.ts`，在会话里是 `frontend/src/app.ts`；
           * 少拼这一段就会打开父目录下的同名文件（或判定为不存在）。
           */
          var chosenRel = "";
          var list = repoCandidates && Array.isArray(repoCandidates.repositories) ? repoCandidates.repositories : [];
          if (repoChoice && viewCwd && cwd && viewCwd !== cwd) {
            var hit = list.filter(function (r: any) { return r.relativePath === repoChoice; })[0];
            if (hit && hit.relativePath && hit.relativePath !== ".") chosenRel = String(hit.relativePath);
          }
          var sessionRel = chosenRel && !/^([A-Za-z]:|[\\/])/.test(String(f.path))
            ? chosenRel.replace(/\\/g, "/") + "/" + String(f.path).replace(/\\/g, "/").replace(/^\.\//, "")
            : f.path;
          var encodedRel = encodeResourceFilePath(sessionRel);
          var address = "dsh-resource://file/session/" + encodeURIComponent(sessionId || "") + "/" + encodedRel;
          var openResourceFn = (props && typeof props.openResource === "function") ? props.openResource : activeOpenResource;
          if (typeof openResourceFn === "function") {
            openResourceFn(address);
          } else {
            window.dispatchEvent(new CustomEvent("dsh-open-file", { detail: { path: f.path, cwd: cwd, sessionId: sessionId } }));
          }
        } catch (e) {}
      };

      /*
       * 选择条只在容器工作区出现：
       * - 多个仓库时必须先选（否则各 Tab 没有唯一定位）；
       * - 扫描不完整时即使只有一个候选也不自动进入，避免把「漏扫」当成「只有一个」。
       */
      var repoChooserEl = (function () {
        var list = repoCandidates && Array.isArray(repoCandidates.repositories) ? repoCandidates.repositories : [];
        if (list.length === 0 && !repoChoice) return null;
        var multi = list.length > 1;
        var incomplete = Boolean(repoCandidates && repoCandidates.complete === false);
        if (!multi && !incomplete && !repoChoice) return null;
        var current = repoChoice || (list.length === 1 && !incomplete ? list[0].relativePath : null);
        return h(
          "div",
          { className: "dsh-github-repo-chooser", style: { padding: "8px 10px", borderBottom: "1px solid var(--dsw-alias-border-l2, #d0d7de)", fontSize: "12px" } },
          h("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
            h("span", { style: { opacity: 0.8 } }, "本地仓库"),
            list.map(function (r: any) {
              var active = current === r.relativePath;
              return h("button", {
                key: r.relativePath,
                type: "button",
                className: "dsh-github-btn-sm",
                "aria-pressed": active ? "true" : "false",
                title: `${r.relativePath}\n${r.repo || "无 GitHub 远端"}\n${r.branch || "-"}`,
                /*
                 * 选中态必须一眼可辨：只描边在浅色面板上几乎看不出来（用户实测反馈）。
                 * 用实心品牌色 + 反白文字，同时保留 aria-pressed 给读屏与键盘用户。
                 */
                style: active
                  ? {
                      background: "var(--dsw-alias-brand-primary, #0969da)",
                      borderColor: "var(--dsw-alias-brand-primary, #0969da)",
                      color: "#fff",
                      fontWeight: 600,
                    }
                  : undefined,
                onClick: function () {
                  setRepoChoice(r.relativePath);
                  writeStoredChoice(repoChoiceKey, r.relativePath);
                },
              }, r.relativePath);
            }),
            /*
             * 「只影响本面板」这类说明属于一次性解释，不该长期占一行宽度（窄栏会挤）。
             * 收进问号里：hover 出原生提示，读屏用户读 aria-label，键盘聚焦也能看到。
             */
            h("span", {
              role: "img",
              tabIndex: 0,
              "aria-label": "说明：本地仓库选择只影响本面板显示，不改变会话目录，也不影响 Agent 的调用目标。",
              title: "只影响本面板显示：不改变会话工作目录、不切换 Git 分支、不改 gh 默认远端，也不影响 Agent 的调用目标。",
              style: {
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "16px",
                height: "16px",
                borderRadius: "50%",
                border: "1px solid var(--dsw-alias-border-l2, #d0d7de)",
                color: "var(--dsw-alias-label-secondary, #656d76)",
                fontSize: "11px",
                lineHeight: 1,
                cursor: "help",
                userSelect: "none",
                flexShrink: 0,
              },
            }, "?")
          ),
          // 扫描不完整是「数据可能缺失」的告警，不能也收进 tooltip——它需要一直可见
          repoChoiceMissing
            ? h("div", { style: { marginTop: "4px", opacity: 0.8 } },
                `上次选择的「${repoChoiceMissing}」在本次扫描中未找到（扫描未完成），已退回仓库列表。`)
            : null,
          incomplete
            ? h("div", { style: { marginTop: "4px", opacity: 0.7 } },
                `扫描未完成：${(repoCandidates.reasons || []).join("；") || "可能仍有仓库未列出"}`)
            : null
        );
      })();

      return h(
        "div",
        { className: "dsh-github-rightbar-container", ref: containerRef },
        toastEl,
        /*
         * 本地仓库选择条：只在「父目录工作区 + 多个仓库」时出现。
         *
         * 文案必须写明「只影响本面板」——否则用户会以为切换同时改变了 Agent 的
         * 操作目标（实际不会，Agent 每次调用自己解析）。
         */
        repoChooserEl,
        /*
         * 未选仓库时用一张说明卡替掉整块面板：
         * 「未检测到关联的 GitHub 仓库」在这个状态下是**错的结论**——
         * 仓库明明在下面的子目录里，只是还没选。
         */
        needsRepoChoice
          ? [h(
              "div",
              { className: "dsh-github-card", style: { padding: "16px", lineHeight: 1.6, fontSize: "13px" } },
              h("div", { style: { fontWeight: 600, marginBottom: "6px" } }, "先在左上角的「本地仓库」选择一个仓库"),
              h("div", { style: { opacity: 0.85 } },
                `当前工作区是父目录（不是 Git 仓库），下面有 ${candidateList.length} 个独立仓库：` +
                candidateList.map(function (r: any) { return r.relativePath; }).join("、") + "。"),
              h("div", { style: { opacity: 0.85, marginTop: "6px" } },
                "选中之后，这里会显示该仓库的 Git 状态、未提交文件、PR / Issues / Actions。"),
              repoCandidates && repoCandidates.complete === false
                ? h("div", { style: { opacity: 0.7, marginTop: "6px" } },
                    `注意：本地扫描未完成（${(repoCandidates.reasons || []).join("；") || "可能仍有仓库未列出"}），列表可能不全。`)
                : null
            )]
          : renderGithubRepoView(
          h,
          data,
          loading,
          error,
          () => loadData(true),
          true,
          updateInfo,
          syncStatus,
          lastSyncedAt,
          openRightbarSettings,
          viewCwd,
          (c: any) => setSelectedCommit(c),
          {
            extraCommits: extraCommits,
            loadingMore: loadingMore,
            hasMore: hasMoreCommits,
            onLoadMore: loadMoreCommits,
          },
          showToast,
          () => setHelpModalOpen(true),
          openFileInDsh,
          {
            visibleCount: visibleDirtyCount,
            extraDirtyFiles: extraDirtyFiles,
            loadingMore: loadingMoreDirty,
            hasMore: hasMoreDirty,
            onLoadMore: loadMoreDirtyFiles,
          },
          activeDiffFile,
          (f: any) => setActiveDiffFile(f),
          () => setActiveDiffFile(null),
          openFileInDsh,
          headerCardsVisible,
          toggleHeaderCards,
          (target: { number: number; repo: string }) => setActivePr(target),
          (target: { number: number; repo: string }) => setActiveIssue(target),
          prStateFilter,
          issueStateFilter,
          changePrFilter,
          changeIssueFilter,
          // 必须追加在形参末尾（该函数 30+ 个位置参数，插中间会静默错位）
          loadMoreTabList,
          listLoading,
          (target: { runId: number; repo: string }) => setActiveRun(target),
          // 必须追加在形参末尾（与上面同一条纪律）
          () => setAuditModalOpen(true)
        ),
        h(GlobalSyncSettingsModal, {
          isOpen: aboutModalOpen,
          initialSection: "about",
          onClose: () => setAboutModalOpen(false),
          currentSettings: syncSettings,
          onSave: function () {},
          onClearCache: function () { setData(null); },
        }),
        h(GlobalSyncSettingsModal, {
          isOpen: rightbarModalOpen,
          initialSection: rightbarModalSection,
          onClose: () => setRightbarModalOpen(false),
          currentSettings: syncSettings,
          onSave: function (newSettings: any) { setSyncSettings(newSettings); },
          onClearCache: function () {
            setData(null);
            setLastSyncedAt(0);
            setSyncStatus("loading");
          },
        }),
        h(GithubHelpModal, {
          isOpen: helpModalOpen,
          onClose: () => setHelpModalOpen(false),
        }),
        h(AuditModal, {
          isOpen: auditModalOpen,
          onClose: () => setAuditModalOpen(false),
          // 右栏是「当前工作区」视角：只显示本工作区产生的记录；驾驶舱入口是全局视角
          scope: "workspace",
          cwd: viewCwd,
        }),
        selectedCommit
          ? h(CommitDetailModal, {
              commit: selectedCommit,
              onClose: function () { setSelectedCommit(null); },
              cwd: viewCwd,
            })
          : null,
        activePr
          ? h(PrDetailModal, {
              prNumber: activePr.number,
              repoNameWithOwner: activePr.repo,
              cwd: viewCwd,
              onClose: function () { setActivePr(null); },
              showToast: showToast,
            })
          : null,
        activeIssue
          ? h(IssueDetailModal, {
              issueNumber: activeIssue.number,
              repoNameWithOwner: activeIssue.repo,
              cwd: viewCwd,
              onClose: function () { setActiveIssue(null); },
              showToast: showToast,
            })
          : null,
        activeRun
          ? h(RunDetailModal, {
              runId: activeRun.runId,
              repoNameWithOwner: activeRun.repo,
              cwd: viewCwd,
              onClose: function () { setActiveRun(null); },
              showToast: showToast,
            })
          : null
      );
    }

    // 2. 右侧栏 Tab 标题组件
    function GithubRightbarTitle() {
      var h = React.createElement;
      return h(
        "span",
        { style: { display: "flex", alignItems: "center", gap: "6px" } },
        renderOctocat(15, "#58a6ff"),
        h("span", null, "GitHub")
      );
    }

    // 3. 右侧栏“开始”引导页的大图标 (Artwork)
    function GithubArtwork() {
      return renderOctocatBadge(32);
    }

    // 4. 左侧栏全局入口
    //
    // 宿主的 sidebar.panellist 行渲染器会向本组件注入 { size, active }：
    //   renderSlot("sidebar.panellist", { size: wide ? 16 : 18, active }, { only: id })
    // 且图标格 .panelGlyph 是 flex:none、不设宽高——宽度完全由内容决定。
    // 因此这里必须：① 用宿主给的 size；② 不再套任何固定宽高的盒子。
    // 早期版本套了 28px 内层盒子 + 深色渐变发光，结果是图标格被撑到 28px
    // （同级 16px）、标签右移 12px、选中态多出一块发光底（issue #9）。
    function GithubSidebarIcon(props: any) {
      var size = props && typeof props.size === "number" ? props.size : 16;
      // 选中态由宿主 .panelRow.panelActive 负责（行背景 + label-primary），这里不重复绘制；
      // 也不设 title：宿主已提供 aria-label 与 Tooltip，叠加会出现双提示。
      return renderOctocat(size, "currentColor");
    }

    // 仅声明 apply 实际消费的客户端服务（移除未使用的 sessions / layout / theme，降低 PENDING 耦合面）
    var inject = ["slots", "sidebarRightTabs", "sidebarRight"];

    function apply(ctx: any) {
      var openSidebarResource = (address: string) => {
        if (ctx.sidebarRight && typeof ctx.sidebarRight.openResource === "function") {
          ctx.sidebarRight.openResource(address);
        }
      };
      activeOpenResource = openSidebarResource;
      if (ctx.effect) {
        ctx.effect(() => () => {
          if (activeOpenResource === openSidebarResource) activeOpenResource = null;
        }, "github: openResource lifecycle");
      }

      if (typeof window !== "undefined" && window.document) {
        var sweep = () => {
          document.querySelectorAll(".dsh-github-right-card, .dsh-github-mounted-card, #dsh-github-floating-drawer").forEach((el) => el.remove());
        };
        if (ctx.effect) {
          ctx.effect(() => {
            sweep();
            var t1 = setTimeout(sweep, 300);
            var t2 = setTimeout(sweep, 1500);
            return () => {
              clearTimeout(t1);
              clearTimeout(t2);
            };
          }, "github: legacy dom sweep");
        } else {
          sweep();
        }
      }

      if (ctx.effect) {
        ctx.effect(() => injectStyles(), "github: styles");
      } else {
        injectStyles();
      }

      if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === "function") {
        ctx.effect(() => {
          return ctx.sidebarRightTabs.register({
            id: "dsh-github-flow",
            kind: "github",
            priority: "extension",
            title: () => "GitHub 仓库",
            guide: [
              {
                id: "workspace.github",
                order: 40,
                title: () => "GitHub 仓库",
                description: () => "查看与操作当前工作区目录下的 GitHub 仓库（由 dsh-github-flow 插件提供）",
                icon: GithubArtwork,
              },
            ],
          });
        }, "github: sidebar right tab definition");
      }

      if (ctx.slots) {
        ctx.slots.inject("sidebar.right.pane.tab", () => {
          return ctx.slots.register({
            name: "sidebar.right.pane.tab",
            key: "dsh-github-flow",
            inject: () => ({ openResource: openSidebarResource }),
          }, GithubRightbarBody);
        });

        ctx.slots.inject("sidebar.right.pane.tab.title", () => {
          return ctx.slots.register({
            name: "sidebar.right.pane.tab.title",
            key: "dsh-github-flow",
          }, GithubRightbarTitle);
        });

        ctx.slots.inject("sidebar.panellist", () => {
          return ctx.slots.register({
            name: "sidebar.panellist",
            id: "github",
            order: 20,
            label: "GitHub",
          }, GithubSidebarIcon);
        });

        ctx.slots.inject("main", () => {
          return ctx.slots.register({
            name: "main",
            key: "github",
          }, GithubWorkspacePanel);
        });
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = "dsh-github-flow";

    return module.exports;
  }
});
