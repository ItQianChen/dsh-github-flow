import { prStateBadge, issueStateBadge } from '../shared/state-badges.js';
declare const React: any;
declare function getLocalSyncSettings(): any;
declare function getStoredGlobalOverview(): any;
declare function saveStoredGlobalOverview(data: any): void;
declare function clearStoredGlobalOverview(): void;
declare function formatRelativeTime(iso: any): string;
declare function renderOctocat(size?: number, color?: string): any;
declare function renderGitIcon(size?: number, color?: string): any;
declare function renderOctocatBadge(size?: number): any;
declare function renderPluginBadge(h: any): any;
declare function SyncStatusBadge(props: any): any;
declare function NetworkAlertBanner(props: any): any;
declare function UpgradeNotificationCard(props: any): any;
declare function AuthGuideCard(props: any): any;
declare function GlobalSyncSettingsModal(props: any): any;
declare function GithubHelpModal(props: any): any;
declare function AuditModal(props: any): any;
declare function fetchWithRetry(url: string, options?: any, config?: any): Promise<any>;
declare function PrDetailModal(props: any): any;
declare function IssueDetailModal(props: any): any;

/**
 * 全局工作区仪表盘主面板组件 (Dashboard View)
 */
export function GithubWorkspacePanel() {
  var initialSettings = React.useMemo(() => getLocalSyncSettings(), []);
  var initialSnapshot = React.useMemo(() => getStoredGlobalOverview(), []);

  var [syncSettings, setSyncSettings] = React.useState(initialSettings);
  var [data, setData] = React.useState(initialSnapshot?.data || null);
  var [loading, setLoading] = React.useState(!initialSnapshot);
  var [syncStatus, setSyncStatus] = React.useState(initialSnapshot ? "cached" : "loading");
  var [lastSyncedAt, setLastSyncedAt] = React.useState(initialSnapshot?.savedAt || 0);

  var [isSettingsModalOpen, setIsSettingsModalOpen] = React.useState(false);
  var [settingsInitialSection, setSettingsInitialSection] = React.useState("sync");
  var [isHelpModalOpen, setIsHelpModalOpen] = React.useState(false);
  /**
   * 操作记录大窗口（全局视角）。
   * 为什么驾驶舱用 global、右栏用 workspace：驾驶舱回答「本机都发生了什么」，
   * 右栏回答「这个工作区刚才被改了什么」——同一个组件，两种作用域，由入口决定。
   */
  var [isAuditModalOpen, setIsAuditModalOpen] = React.useState(false);
  var [error, setError] = React.useState(null as string | null);
  var [updateInfo, setUpdateInfo] = React.useState(null as any);
  var [activeTab, setActiveTab] = React.useState("workspaces");
  var [searchQuery, setSearchQuery] = React.useState("");
  var [issueFilter, setIssueFilter] = React.useState("all");
  // PR 状态筛选：默认「全部」而不是「Open」。
  // 实测账号可能零 open PR（当前账号 7 个 PR 全为 merged/closed），
  // 默认 Open 会让列表恒为空白，等于没修「看不到数据」这个原始问题。
  var [prStateFilter, setPrStateFilter] = React.useState("all");
  // ---- 组织只读浏览（issue #17 的「查看」诉求）----
  var [orgs, setOrgs] = React.useState([] as any[]);
  var [orgsLoaded, setOrgsLoaded] = React.useState(false);
  var [selectedOrg, setSelectedOrg] = React.useState(null as string | null);
  var [orgData, setOrgData] = React.useState(null as any);
  /** 下钻中的仓库全名；null = 组织聚合视图 */
  var [drillRepo, setDrillRepo] = React.useState(null as string | null);
  var [orgLoading, setOrgLoading] = React.useState(false);
  var [orgError, setOrgError] = React.useState(null as string | null);
  /** 组织列表是否触顶截断（per_page=100），触顶时 UI 如实提示而不是假装列全了 */
  var [orgsTruncated, setOrgsTruncated] = React.useState(false);
  /**
   * 组织视图请求序号：切组织 / 下钻是连点高频操作，响应不保证按发出顺序返回。
   * 只让最后一次请求的响应落地，否则会出现「面包屑是新组织、内容是旧组织」的串味。
   */
  var orgSeqRef = React.useRef(0);
  /** 组织列表独立序号：与概览请求分开，避免列表响应被概览请求的序号判废 */
  var orgsSeqRef = React.useRef(0);
  /**
   * 当前 orgData 对应的作用域键（`org|repo`）。
   * 为什么需要它：仅靠「请求开始时清空数据」还不够——渲染期必须能判断
   * 手上这份数据是否属于当前作用域，否则任何时序意外都会渲染出错配内容。
   */
  var [orgDataKey, setOrgDataKey] = React.useState(null as string | null);
  var [toastMsg, setToastMsg] = React.useState(null as string | null);

  /** 拉取当前账号加入的组织（只读，失败不阻断其它 Tab） */
  var loadOrgs = React.useCallback(function () {
    setOrgLoading(true);
    setOrgError(null);
    var seq = ++orgsSeqRef.current;
    fetch("/api/github/orgs")
      .then(function (r: any) { return r.json(); })
      .then(function (j: any) {
        if (seq !== orgsSeqRef.current) return; // 旧响应，丢弃
        setOrgLoading(false);
        setOrgsLoaded(true);
        if (j && j.ok && j.data) {
          setOrgs(Array.isArray(j.data.orgs) ? j.data.orgs : []);
          setOrgsTruncated(Boolean(j.data.truncated));
        } else {
          setOrgError((j && j.message) || "读取组织列表失败");
        }
      })
      .catch(function (e: any) {
        if (seq !== orgsSeqRef.current) return;
        setOrgLoading(false);
        setOrgsLoaded(true);
        setOrgError("读取组织列表失败: " + (e && e.message ? e.message : e));
      });
  }, []);

  /** 拉取组织聚合视图（repo 为空）或单仓库下钻（repo 非空） */
  var loadOrgOverview = React.useCallback(function (org: string, repo: string | null) {
    var key = org + "|" + (repo || "");
    setOrgLoading(true);
    setOrgError(null);
    /*
     * 先清空上一个作用域的数据再发请求。
     * 不清的话：请求失败（或还没回来）时渲染仍会拿 orgData 渲染，
     * 而错误态的判断条件是「有数据就不显示错误」——结果是面包屑写着组织 B、
     * 列表里全是组织 A 的仓库与 PR。数据错配比空态更难被用户察觉。
     */
    setOrgData(null);
    setOrgDataKey(null);
    var seq = ++orgSeqRef.current;
    var url = "/api/github/org-overview?org=" + encodeURIComponent(org) + (repo ? "&repo=" + encodeURIComponent(repo) : "");
    fetch(url)
      .then(function (r: any) { return r.json(); })
      .then(function (j: any) {
        if (seq !== orgSeqRef.current) return; // 旧响应，丢弃（连点切组织时必然发生）
        setOrgLoading(false);
        // 只在 ok 时接受数据：整体失败时服务端仍会带一份空 data，
        // 若照收就会把「失败」渲染成「这个组织什么都没有」。
        if (j && j.ok && j.data) {
          setOrgData(j.data);
          setOrgDataKey(key);
        } else {
          setOrgError((j && j.message) || "查询失败");
        }
      })
      .catch(function (e: any) {
        if (seq !== orgSeqRef.current) return;
        setOrgLoading(false);
        setOrgError("查询失败: " + (e && e.message ? e.message : e));
      });
  }, []);

  // 懒加载：只有进到组织 Tab 才拉组织列表
  React.useEffect(function () {
    if (activeTab === "orgs" && !orgsLoaded && !orgLoading) loadOrgs();
  }, [activeTab, orgsLoaded, orgLoading, loadOrgs]);
  // PR 在线审阅弹窗状态：{ number, repo } 二元组；为 null 时弹窗不渲染
  var [activePrModal, setActivePrModal] = React.useState(null as { number: number; repo: string } | null);
  // Issue 在线查看弹窗状态：与 PR 完全同构的 { number, repo } 二元组
  var [activeIssueModal, setActiveIssueModal] = React.useState(null as { number: number; repo: string } | null);
  var cloudTimerRef = React.useRef(null as any);
  var dataRef = React.useRef(data);
  // 全局面板分页游标：PR 与 Issues 独立维护，防止点击加载更多相互膨胀
  var prLimitRef = React.useRef(15);
  var issueLimitRef = React.useRef(15);
  // 「正在加载更多」UI 标记：请求往返期间页脚必须给反馈，否则用户会连点触发重复请求
  var [loadingPrs, setLoadingPrs] = React.useState(false);
  var [loadingIssues, setLoadingIssues] = React.useState(false);
  dataRef.current = data;

  var showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 5000);
  };

  var [proxyActive, setProxyActive] = React.useState(null as { enabled: boolean; url: string } | null);

  var refreshProxyBadge = React.useCallback(function () {
    fetch("/api/github/proxy")
      .then(function (r: any) { return r.json(); })
      .then(function (j: any) {
        if (j && j.ok && j.state && j.state.config) {
          setProxyActive({ enabled: Boolean(j.state.config.url), url: j.state.config.url || "" });
        } else {
          setProxyActive({ enabled: false, url: "" });
        }
      })
      .catch(function () {});
  }, []);

  React.useEffect(function () { refreshProxyBadge(); }, [refreshProxyBadge]);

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

  var panelRef = React.useRef(null as any);
  React.useEffect(() => {
    var onOpenAbout = () => {
      var el = panelRef && panelRef.current;
      if (!el) return;
      var rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSettingsInitialSection("about");
        setIsSettingsModalOpen(true);
      }
    };
    var onOpenProxy = () => {
      var el = panelRef && panelRef.current;
      if (!el) return;
      var rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSettingsInitialSection("proxy");
        setIsSettingsModalOpen(true);
      }
    };
    window.addEventListener("dsh-github-open-about", onOpenAbout);
    window.addEventListener("dsh-github-open-proxy", onOpenProxy);
    return () => {
      window.removeEventListener("dsh-github-open-about", onOpenAbout);
      window.removeEventListener("dsh-github-open-proxy", onOpenProxy);
    };
  }, []);

  var openSettingsDefault = () => {
    setSettingsInitialSection("sync");
    setIsSettingsModalOpen(true);
  };

  var loadData = React.useCallback(async (forceRefresh = false) => {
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
      if (forceRefresh) await fetch("/api/github/refresh", { method: "POST", signal: controller.signal }).catch(() => {});
      var url = "/api/github/global-overview";
      var params: string[] = [];
      if (forceRefresh) {
        params.push("force=true");
      }
      params.push("prLimit=" + prLimitRef.current);
      params.push("issueLimit=" + issueLimitRef.current);
      if (params.length > 0) {
        url += "?" + params.join("&");
      }
      // 接入 1s/2s/4s 阶梯退避重试，平滑吸收代理节点与网络的偶发抖动断流
      var { res, json } = await fetchWithRetry(url, {}, {
        signal: controller.signal,
        maxRetries: 3,
        baseDelayMs: 1000,
        onRetry: (attempt: number) => {
          setSyncStatus("syncing");
          setError(`网络抖动，正在自愈重试 (${attempt}/3)...`);
        },
      });

      if (!res.ok) {
        var errText = (typeof json === "string" ? json : JSON.stringify(json)) || res.statusText;
        var failMsg = `获取全局数据失败（HTTP ${res.status}）${errText ? ": " + errText : ""}`;
        setSyncStatus("failed");
        setError(failMsg);
        if (forceRefresh) showToast("❌ 刷新失败：" + failMsg);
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
          "拉取全局数据失败"
        );

        if (isFail) {
          setSyncStatus("failed");
          setError(failReason);
          var curData = dataRef.current;
          if (curData && (curData.userRepos?.length > 0 || curData.myPrs?.length > 0 || curData.myIssues?.length > 0)) {
            if (json.data.userRepos?.length > 0 || json.data.myPrs?.length > 0) {
              setData(json.data);
            }
          } else {
            setData(json.data);
          }
          if (forceRefresh) showToast("❌ 刷新失败：" + failReason);
        } else {
          setData(json.data);
          saveStoredGlobalOverview(json.data);
          var syncTs = json.fromCache && json.data.lastUpdated
            ? (Date.parse(json.data.lastUpdated) || Date.now())
            : Date.now();
          setLastSyncedAt(syncTs);
          setSyncStatus(json.fromCache ? "cached" : "fresh");
          setError(null);
          if (forceRefresh) showToast("✅ 刷新成功，已同步最新数据");
        }

        if (json.data.updateInfo) {
          setUpdateInfo(json.data.updateInfo);
        }
        if (json.data.workspaceError) {
          setError("工作区列表读取失败：" + json.data.workspaceError);
        }
      } else {
        setSyncStatus("failed");
        var errPayload = String(json?.error || "获取全局数据失败");
        setError(errPayload);
        if (forceRefresh) showToast("❌ 刷新失败：" + errPayload);
      }
    } catch (err: any) {
      setSyncStatus("failed");
      var failReason = (timedOut || err.name === "AbortError")
        ? "获取超时（45 秒）：本机 gh 命令响应过慢或网络代理劫持了回环请求。可稍后重试，或在「⚙️ 设置 → 🌐 网络代理」确认代理已放行 127.0.0.1。"
        : ("无法连接后端服务：" + (err.message || err));
      setError(failReason);
      if (forceRefresh) showToast("❌ 刷新失败：" + failReason);
    } finally {
      clearTimeout(timer);
      setLoading(false);
      if (syncSettings.strategy === "auto") {
        scheduleNextCloudSync();
      }
    }
  }, [syncSettings.strategy]);

  // 云端定时自动同步：拉取结算后才启动计时器，倒计时到期后再执行下一次，并做息屏避让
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

  // 挂载加载调度：开启 SWR 或 开启云端定时时，首屏均立即静默拉新；
  // 云端定时在首屏拉取结算后自动启动下一次倒计时。首页坚决不挂载任何文件监控！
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
  }, [syncSettings.strategy, syncSettings.cloudSyncIntervalMs, loadData]);

  React.useEffect(() => {
    var onFocus = () => {
      if (!data?.auth?.loggedIn) {
        fetch("/api/github/auth?force=true")
          .then(function (res) { return res.json(); })
          .then(function (json) {
            if (json && json.ok && json.auth && json.auth.loggedIn) {
              clearStoredGlobalOverview();
              loadData(true);
            }
          })
          .catch(function () {});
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
  }, [data, loadData]);

  var h = React.createElement;

  var headerEl = h(
    "div",
    { className: "dsh-github-header" },
    h(
      "div",
      { className: "dsh-github-title" },
      renderOctocatBadge(32),
      h("h2", null, "GitHub 全景驾驶舱"),
      renderPluginBadge(h),
      h(SyncStatusBadge, { syncStatus, lastSyncedAt }),
      proxyActive && proxyActive.enabled
        ? h("span", {
            style: {
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "11px",
              fontWeight: 500,
              padding: "2px 8px",
              borderRadius: "999px",
              background: "rgba(9, 105, 218, 0.1)",
              border: "1px solid rgba(9, 105, 218, 0.35)",
              color: "var(--dsw-alias-link, #0969da)",
              cursor: "default",
            },
            title: "插件网络代理已启用: " + proxyActive.url + "（GitHub 数据链路与工具调用经此代理；点击 ⚙️ 可修改）",
          }, "🌐 代理")
        : null
    ),
    h(
      "div",
      { style: { display: "flex", alignItems: "center", gap: "8px" } },
      h(
        "button",
        {
          className: "dsh-github-refresh-btn",
          onClick: () => loadData(true),
          disabled: loading,
        },
        loading ? "同步中..." : "🔄 刷新全局数据"
      ),
      h(
        "button",
        {
          className: "dsh-github-btn-sm",
          onClick: () => setIsAuditModalOpen(true),
          title: "查看 Agent 对 Issue / PR 的历史操作记录（全局视角，保存在本地，可筛选与删除）",
          style: { padding: "6px 12px" },
        },
        "🕘 操作记录"
      ),
      h(
        "button",
        {
          className: "dsh-github-btn-sm",
          onClick: () => setIsHelpModalOpen(true),
          title: "打开使用帮助与实战手册大窗口（Esc 可退出）",
          style: { padding: "6px 12px" },
        },
        "📖 使用指南"
      ),
      h(
        "button",
        {
          className: "dsh-github-btn-sm",
          onClick: openSettingsDefault,
          title: "配置数据同步节奏、本地缓存、网络代理与插件信息",
          style: { padding: "6px 12px" },
        },
        "⚙️ 设置"
      )
    )
  );

  if (loading && !data) {
    return h("div", { className: "dsh-github-panel", ref: panelRef }, headerEl, h("div", { className: "dsh-github-empty" }, "正在加载全局 GitHub 账号与工作区数据..."));
  }

  var effectiveUpdateInfo = updateInfo || data?.updateInfo;
  var upgradeBannerEl = effectiveUpdateInfo && effectiveUpdateInfo.hasUpdate
    ? h(UpgradeNotificationCard, { updateInfo: effectiveUpdateInfo, isRightbar: false })
    : null;

  var settingsModalEl = h(GlobalSyncSettingsModal, {
    isOpen: isSettingsModalOpen,
    initialSection: settingsInitialSection,
    onClose: () => {
      setIsSettingsModalOpen(false);
      refreshProxyBadge();
    },
    currentSettings: syncSettings,
    onSave: (newSettings: any) => {
      setSyncSettings(newSettings);
    },
    onClearCache: () => {
      setSyncStatus("loading");
      setData(null);
      setLastSyncedAt(0);
    },
  });

  if (!data && error) {
    return h(
      "div",
      { className: "dsh-github-panel", ref: panelRef },
      headerEl,
      upgradeBannerEl,
      h(
        "div",
        {
          style: {
            padding: "24px",
            borderRadius: "8px",
            background: "rgba(248, 81, 73, 0.08)",
            border: "1px solid rgba(248, 81, 73, 0.3)",
            margin: "16px 0",
            textAlign: "center",
          },
        },
        h("div", { style: { fontSize: "16px", fontWeight: 600, color: "#f85149", marginBottom: "8px" } }, "⚠️ 后端服务加载异常"),
        h("div", { style: { fontSize: "13px", color: "var(--dsw-alias-label-secondary, #656d76)", marginBottom: "16px" } }, error),
        h(
          "button",
          {
            className: "dsh-github-btn-sm",
            onClick: () => loadData(true),
            style: { padding: "6px 18px", background: "var(--dsw-alias-link, #0969da)", color: "#ffffff", borderColor: "var(--dsw-alias-link, #0969da)" },
          },
          "🔄 重新请求"
        )
      ),
      settingsModalEl
    );
  }

  var auth = data ? data.auth : null;
  var userRepos = (data && data.userRepos) || [];
  var workspaceMatrix = (data && data.workspaceMatrix) || [];
  var myPrs = (data && data.myPrs) || [];
  var myIssues = (data && data.myIssues) || [];
  // 主面板列表分页：PR 与 Issue 各自独立游标，每页步长 15，避免点击加载更多相互膨胀
  var loadMorePrs = function () {
    if (loadingPrs) return;
    prLimitRef.current = prLimitRef.current + 15;
    setLoadingPrs(true);
    loadData(true).finally(function () { setLoadingPrs(false); });
  };
  var loadMoreIssues = function () {
    if (loadingIssues) return;
    issueLimitRef.current = issueLimitRef.current + 15;
    setLoadingIssues(true);
    loadData(true).finally(function () { setLoadingIssues(false); });
  };

  var errorEl = error ? h("div", { style: { color: "#f85149", background: "rgba(248,81,73,0.1)", border: "1px solid rgba(248,81,73,0.3)", padding: "8px 12px", borderRadius: "6px", marginBottom: "16px", fontSize: "12px" } }, `⚠️ 加载失败: ${error}`) : null;

  var statsCardsEl = h(
    "div",
    { className: "dsh-github-overview-cards" },
    h(
      "div",
      { className: "dsh-github-card" },
      h("div", { className: "dsh-github-card-title" }, "CLI 认证账号"),
      h(
        "div",
        { className: "dsh-github-card-value" },
        auth?.networkError
          ? (auth.user ? `👤 ${auth.user} (离线)` : "🌐 网络连接受限")
          : auth?.loggedIn
            ? `👤 ${auth.user}`
            : !auth?.installed
              ? "❌ 未安装 CLI"
              : "⚠️ 未登录",
        auth?.networkError
          ? h("span", { className: "dsh-github-badge dsh-badge-yellow" }, "Offline")
          : auth?.loggedIn
            ? h("span", { className: "dsh-github-badge dsh-badge-green" }, "Active")
            : !auth?.installed
              ? h("span", { className: "dsh-github-badge dsh-badge-red" }, "Missing")
              : h("span", { className: "dsh-github-badge dsh-badge-yellow" }, "Required")
      )
    ),
    h(
      "div",
      { className: "dsh-github-card" },
      h("div", { className: "dsh-github-card-title" }, "账号云端仓库"),
      h("div", { className: "dsh-github-card-value" }, `${userRepos.length} 个 Repositories`)
    ),
    h(
      "div",
      { className: "dsh-github-card" },
      h("div", { className: "dsh-github-card-title" }, "本地工作区联动"),
      h("div", { className: "dsh-github-card-value" }, `${workspaceMatrix.length} 个工作区 (${workspaceMatrix.filter((w: any) => w.repo).length} 个已关联)`)
    ),
    h(
      "div",
      { className: "dsh-github-card" },
      h("div", { className: "dsh-github-card-title" }, "📥 待处理 Issues"),
      (data && data.issueStats && (data.issueStats.reported || data.issueStats.assigned || data.issueStats.created))
        ? h("div", { className: "dsh-github-card-value", style: { fontSize: "14px" } },
            `📥 用户提单 ${data.issueStats.reported || 0} · 🎯 分配给我 ${data.issueStats.assigned || 0} · ✍️ 我创建 ${data.issueStats.created || 0}`)
        : h("div", { className: "dsh-github-card-value" }, "无待办 ✓")
    )
  );

  var authGuideEl = (!auth?.loggedIn && !auth?.networkError && syncStatus !== "failed")
    ? h(AuthGuideCard, { auth, onRefresh: () => loadData(true), isRightbar: false })
    : null;

  var tabsEl = h(
    "div",
    { className: "dsh-github-tabs" },
    h("button", { className: `dsh-github-tab-btn ${activeTab === 'workspaces' ? 'active' : ''}`, onClick: () => setActiveTab('workspaces') }, `📂 本地工作区矩阵 (${workspaceMatrix.length})`),
    h("button", { className: `dsh-github-tab-btn ${activeTab === 'repos' ? 'active' : ''}`, onClick: () => setActiveTab('repos') }, `☁️ 我的 GitHub 仓库 (${userRepos.length})`),
    h("button", { className: `dsh-github-tab-btn ${activeTab === 'prs' ? 'active' : ''}`, onClick: () => setActiveTab('prs') }, `🔀 Pull Requests (${myPrs.length})`),
    h("button", { className: `dsh-github-tab-btn ${activeTab === 'issues' ? 'active' : ''}`, onClick: () => setActiveTab('issues') }, `📝 任务与待办 Issues (${myIssues.length})`),
    h("button", { className: `dsh-github-tab-btn ${activeTab === 'orgs' ? 'active' : ''}`, onClick: () => setActiveTab('orgs'), title: "浏览你所属组织下的仓库、PR 与 Issue（只读）" }, orgsLoaded ? `🏢 组织 (${orgs.length})` : "🏢 组织")
  );

  var contentEl = null;

  if (activeTab === 'workspaces') {
    contentEl = h(
      "div",
      { className: "dsh-github-list" },
      workspaceMatrix.map((ws: any) =>
        h(
          "div",
          { key: ws.id, className: "dsh-github-card dsh-github-workspace-card" },
          h(
            "div",
            { style: { display: "flex", flexDirection: "column", gap: "4px" } },
            h("div", { className: "dsh-github-ws-title" }, ws.title),
            h("div", { className: "dsh-github-ws-path" }, ws.path),
            h(
              "div",
              { style: { fontSize: "12px", marginTop: "4px", display: "flex", gap: "8px", alignItems: "center" } },
              ws.kind === "container"
                ? h("span", { className: "dsh-github-ws-path" }, `${(ws.subRepos || []).length} 个本地仓库${ws.scan && ws.scan.complete === false ? "（扫描未完成）" : ""}`)
                : ws.repo
                ? h("span", { className: "dsh-github-ws-repo-link" }, renderOctocat(13, "currentColor"), `关联远程: ${ws.repo.nameWithOwner} (${ws.repo.defaultBranch})`)
                : h("span", { className: "dsh-github-ws-path" }, ws.hasGit ? "本地有 Git，未关联 GitHub 远程" : "本地无 Git 仓库"),
              ws.repo ? h("span", { className: "dsh-github-badge dsh-badge-green" }, "已关联") : null
            ),
            /*
             * 容器工作区：父目录自身没有 .git，但下面每个条目都是独立工作树。
             * 必须逐条列出——把「有 3 个子仓库」渲染成「本地无 Git 仓库」正是 #22 的原始故障。
             */
            ws.kind === "container" && Array.isArray(ws.subRepos) && ws.subRepos.length > 0
              ? h(
                  "div",
                  { style: { fontSize: "11px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "3px" } },
                  ws.subRepos.map(function (sub: any) {
                    var dirty = sub.dirtyCount === null || sub.dirtyCount === undefined
                      ? "状态未知"
                      : sub.dirtyCount > 0 ? `${sub.dirtyCount} 文件未提交` : "干净";
                    var ab = sub.ahead === null || sub.behind === null
                      ? ""
                      : `${sub.ahead > 0 ? "↑" + sub.ahead + " " : ""}${sub.behind > 0 ? "↓" + sub.behind : ""}`.trim();
                    return h(
                      "div",
                      {
                        key: sub.root || sub.relativePath,
                        style: { display: "flex", gap: "8px", alignItems: "baseline" },
                        // 状态读取失败时把原因挂到 tooltip：只显示「状态未知」用户无从判断
                        title: sub.error || undefined,
                      },
                      h("span", { style: { fontWeight: 600 } }, sub.relativePath),
                      h("span", { style: { opacity: 0.8 } }, sub.repo || "无 GitHub 远端"),
                      h("span", { style: { display: "inline-flex", alignItems: "center", gap: "3px", opacity: 0.85 } }, renderGitIcon(11, "#1296db"), sub.branch || "-"),
                      h("span", { style: { opacity: 0.85 } }, dirty),
                      ab ? h("span", { style: { opacity: 0.75 }, title: "相对上次 git fetch 的本地快照" }, ab) : null
                    );
                  }),
                  ws.scan && ws.scan.complete === false
                    ? h("div", { style: { opacity: 0.65, marginTop: "2px" } }, `清单不完整：${(ws.scan.reasons || []).join("；") || "扫描未完成"}`)
                    : null
                )
              : null,
            ws.gitStatus
              ? h(
                  "div",
                  {
                    style: { fontSize: "11px", display: "flex", gap: "8px", alignItems: "center", opacity: 0.85 },
                    title: "ahead/behind 相对上次 git fetch 的快照（非实时）",
                  },
                  h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, renderGitIcon(12, "#1296db"), ws.gitStatus.branch),
                  ws.gitStatus.hasUpstream
                    ? h("span", null, `${ws.gitStatus.ahead > 0 ? "↑" + ws.gitStatus.ahead + " " : ""}${ws.gitStatus.behind > 0 ? "↓" + ws.gitStatus.behind : ""}${ws.gitStatus.ahead === 0 && ws.gitStatus.behind === 0 ? "✓ 同步" : ""}`)
                    : h("span", { style: { opacity: 0.7 } }, "↑? ↓?"),
                  ws.gitStatus.dirtyCount > 0
                    ? h("span", null, `${ws.gitStatus.dirtyCount} 文件未提交`)
                    : h("span", null, "干净")
                )
              : null,
            ws.gitStatus && ws.gitStatus.dirtyFiles && ws.gitStatus.dirtyFiles.length > 0
              ? h(
                  "details",
                  { style: { fontSize: "11px" } },
                  h("summary", { style: { cursor: "pointer", opacity: 0.8 } }, `未提交清单（${ws.gitStatus.dirtyFiles.length}）`),
                  h(
                    "div",
                    { style: { padding: "4px 8px", borderRadius: "6px", background: "var(--dsw-alias-bg-module-platform, #f6f8fa)", lineHeight: "1.6", marginTop: "4px" } },
                    ws.gitStatus.dirtyFiles.map(function (f: any, i: number) {
                      return h("div", { key: i }, h("span", { style: { opacity: 0.7, marginRight: "6px" } }, f.status === "??" ? "??" : f.status), f.path);
                    })
                  )
                )
              : null
          ),
          h(
            "div",
            { style: { display: "flex", gap: "8px" } },
            ws.repo
              ? h("a", { className: "dsh-github-btn-sm", href: ws.repo.url, target: "_blank" }, "在 GitHub 打开")
              : null
          )
        )
      )
    );
  } else if (activeTab === 'repos') {
    if (!auth?.loggedIn) {
      contentEl = h("div", { className: "dsh-github-empty" }, "当前尚未认证登录 GitHub 账号，无法读取云端仓库列表。请先完成上方的安装或登录指引。");
    } else {
      var filteredRepos = userRepos.filter((r: any) => !searchQuery || r.nameWithOwner.toLowerCase().includes(searchQuery.toLowerCase()) || r.description?.toLowerCase().includes(searchQuery.toLowerCase()));
      contentEl = h(
        "div",
        null,
        h("input", {
          className: "dsh-github-search-input",
          placeholder: "🔍 搜索我的 GitHub 仓库...",
          value: searchQuery,
          onChange: (e: any) => setSearchQuery(e.target.value)
        }),
        h(
          "div",
          { className: "dsh-github-list" },
          filteredRepos.map((r: any) =>
            h(
              "div",
              { key: r.nameWithOwner, className: "dsh-github-item" },
              h("a", { className: "dsh-github-item-title", href: r.url, target: "_blank" }, r.nameWithOwner),
              r.description ? h("div", { className: "dsh-github-item-desc" }, r.description) : null,
              h(
                "div",
                { className: "dsh-github-item-meta" },
                h("span", null, `默认分支: ${r.defaultBranch}`),
                r.isPrivate ? h("span", { className: "dsh-github-badge dsh-badge-yellow" }, "Private") : h("span", { className: "dsh-github-badge dsh-badge-green" }, "Public"),
                h("span", null, `⭐ ${r.stargazerCount}`),
                formatRelativeTime(r.updatedAt)
                  ? h("span", { title: `更新于 ${r.updatedAt}` }, `活跃于 ${formatRelativeTime(r.updatedAt)}`)
                  : null
              )
            )
          )
        )
      );
    }
  } else if (activeTab === 'prs') {
    // ---- PR 独立标签页：完整大屏空间，点击卡片在线唤起审阅工作台 ----
    if (!auth?.loggedIn) {
      contentEl = h("div", { className: "dsh-github-empty" }, "当前尚未认证登录 GitHub 账号，无法读取个人 PR 列表。请先完成上方的安装或登录指引。");
    } else {
      // 状态分组统计（供胶囊计数与空态判断）
      var prByState = { open: 0, merged: 0, closed: 0 } as Record<string, number>;
      myPrs.forEach(function (pr: any) {
        var s = String(pr.state || '').toLowerCase();
        if (s === 'open' || s === 'merged' || s === 'closed') prByState[s]++;
      });
      var filteredPrs = myPrs.filter(function (pr: any) {
        if (prStateFilter === 'all') return true;
        return String(pr.state || '').toLowerCase() === prStateFilter;
      });

      var prPillsEl = h(
        "div",
        { className: "dsh-github-pills" },
        // 计数优先用账号级真实总数（服务端 GraphQL search.issueCount），拿不到才回落已加载条数
        h("button", { className: `dsh-github-pill-btn ${prStateFilter === 'all' ? 'active' : ''}`, onClick: () => setPrStateFilter('all') }, `全部 (${typeof data?.prTotal === 'number' ? data.prTotal : myPrs.length})`),
        h("button", { className: `dsh-github-pill-btn ${prStateFilter === 'open' ? 'active' : ''}`, onClick: () => setPrStateFilter('open') }, `🟢 Open (${typeof data?.prOpenTotal === 'number' ? data.prOpenTotal : prByState.open})`),
        h("button", { className: `dsh-github-pill-btn ${prStateFilter === 'merged' ? 'active' : ''}`, onClick: () => setPrStateFilter('merged') }, `🟣 Merged (${typeof data?.prMergedTotal === 'number' ? data.prMergedTotal : prByState.merged})`),
        h("button", { className: `dsh-github-pill-btn ${prStateFilter === 'closed' ? 'active' : ''}`, onClick: () => setPrStateFilter('closed') }, `⚪ Closed (${typeof data?.prClosedTotal === 'number' ? data.prClosedTotal : prByState.closed})`)
      );

      // 空态必须区分「账号确实没有」与「当前筛选下没有」——否则用户会把筛空当成数据丢失

      var prEmptyEl = myPrs.length === 0
        ? h("div", { className: "dsh-github-empty" }, "该账号下暂无任何 Pull Request 记录")
        : h("div", { className: "dsh-github-empty" }, `当前筛选「${prStateFilter}」下无结果，共 ${myPrs.length} 条记录（切换到「全部」查看）`);

      contentEl = h(
        "div",
        null,
        h("h3", { className: "dsh-github-subheading" }, `🔀 我发起与参与的 Pull Requests（${filteredPrs.length} 条符合筛选 / 共 ${typeof data?.prTotal === 'number' ? data.prTotal : myPrs.length}）`),
        prPillsEl,
        // 「加载更多」页脚：服务端说还有更多（本次拉满）时渲染，点击即 +15 重取。
        // 旧文案是「已触及检索上限，请到 GitHub 查看」——那是在没有分页能力时的兜底，
        // 现在数据可以继续拉，改成可点击的入口。
        data && data.prsTruncated
          ? h("div", {
              onClick: loadingPrs ? undefined : loadMorePrs,
              title: loadingPrs ? "正在加载更多 PR…" : "点击加载更多（滚动到底部也会自动加载）", "aria-busy": loadingPrs ? "true" : "false",
              style: {
                margin: "8px 0",
                padding: "8px 12px",
                borderRadius: "6px",
                fontSize: "11px",
                lineHeight: 1.5,
                textAlign: "center",
                cursor: loadingPrs ? "default" : "pointer",
                background: "rgba(210, 153, 34, 0.12)",
                border: "1px solid rgba(210, 153, 34, 0.35)",
                color: "var(--dsw-alias-state-attention-primary, #9a6700)",
              },
            }, loadingPrs ? "⏳ 正在加载中…" : `⬇️ 下滑或点击加载更多 PR（已显示 ${myPrs.length} 条）`)
          : (typeof data?.prTotal === 'number' && myPrs.length < data.prTotal
              // 顶到单次 100 条上限后不再有加载入口，必须说明「更早记录在哪」，否则用户以为界面坏了
              ? h("div", { style: { margin: "8px 0", fontSize: "11px", opacity: 0.6, textAlign: "center" } }, `已加载 ${myPrs.length} / 共 ${data.prTotal} 条，更早记录请到 GitHub 查看`)
              : null),
        filteredPrs.length === 0 ? prEmptyEl : h(
          "div",
          { className: "dsh-github-list" },
          filteredPrs.map((pr: any) => {
            // 点击卡片主体 → 在线审阅弹窗
            return h(
              "div",
              {
                key: pr.number,
                className: "dsh-github-item",
                /*
                 * 只加 cursor，绝不覆盖 display/alignItems/flexWrap。
                 * 这里的 inline style 曾写成 display:flex + alignItems:center + flexWrap:wrap，
                 * 直接把 .dsh-github-item 的 flex-direction:column 顶掉，
                 * 导致标题、状态徽章、时间全部横向挤成一行并整体居中——
                 * 卡片布局就是被这一行内联样式毁掉的。
                 */
                style: { cursor: "pointer" },
                title: "点击在线审阅该 PR（描述 / 评论 / 文件 Diff）",
                onClick: () => {
                  setActivePrModal({
                    number: Number(pr.number),
                    repo: pr.repository?.nameWithOwner || '',
                  });
                },
              },
              // 标题行：标题 → 状态徽章 → GitHub 跳转按钮，全部同一行
              h(
                "div",
                { className: "dsh-github-pr-title-row" },
                h(
                  "span",
                  { className: "dsh-github-item-title", style: { cursor: "pointer" } },
                  `${pr.isDraft ? "⚪ " : ""}[${pr.repository?.nameWithOwner || 'Repo'}] #${pr.number} ${pr.title}`
                ),
                pr.isDraft ? h("span", { className: "dsh-github-badge dsh-badge-yellow", style: { flexShrink: 0 } }, "DRAFT") : null,
                // 状态徽章：列表含 merged/closed，必须标明才能一眼区分
                (() => {
                  // 状态→色调来自 shared/state-badges（与右侧栏、CLI 输出同一份）
                  var b = prStateBadge(pr.state);
                  if (!b || b.tone === 'neutral') return null;
                  return h("span", { className: "dsh-github-badge dsh-badge-" + b.tone, style: { flexShrink: 0 } }, b.label);
                })(),
                h(
                  "a",
                  {
                    className: "dsh-github-pr-gh-btn",
                    href: pr.url,
                    target: "_blank",
                    rel: "noopener noreferrer",
                    onClick: (e: any) => e.stopPropagation(),
                    title: "在浏览器打开该 PR（不进入在线审阅）",
                  },
                  "GitHub ↗"
                )
              ),
              // 第二行只保留时间，避免与标题行的徽章重复
              formatRelativeTime(pr.updatedAt)
                ? h("div", { className: "dsh-github-item-meta" },
                    h("span", { style: { whiteSpace: "nowrap" } }, formatRelativeTime(pr.updatedAt)))
                : null
            );
          })
        )
      );
    }
  } else if (activeTab === 'orgs') {
    // ---- 组织只读浏览：组织列表 → 组织聚合（仓库/PR/Issue）→ 单仓库下钻 ----
    /** 当前选择对应的作用域键；渲染前必须与 orgDataKey 对齐，杜绝串味 */
    var expectedOrgKey = (selectedOrg || "") + "|" + (drillRepo || "");
    if (!auth?.loggedIn) {
      contentEl = h("div", { className: "dsh-github-empty" }, "当前尚未认证登录 GitHub 账号，无法读取组织信息。请先完成上方的安装或登录指引。");
    } else if (orgLoading) {
      // 请求开始时已清空 orgData，因此「加载中」必然是真空态，不会把旧数据顶上来
      contentEl = h("div", { className: "dsh-github-empty" }, "⏳ 正在读取组织数据…");
    } else if (orgError) {
      contentEl = h("div", null,
        h("div", { className: "dsh-github-empty" }, "⚠️ " + orgError),
        // 错误态必须自带退路：此前只显示一行错误，用户被卡在死页上只能关面板重来
        h("div", { style: { marginTop: "10px", display: "flex", gap: "8px" } },
          h("button", {
            className: "dsh-github-btn-sm",
            onClick: function () {
              setOrgError(null);
              // 列表阶段失败就重拉列表；已在某个组织里则重拉该组织视图。
              // 直接调 loader 而不靠 effect：effect 的守卫依赖 orgsLoaded，
              // 失败后已被置 true，光清错误不会触发重试。
              if (!orgsLoaded || !selectedOrg) {
                setOrgsLoaded(false);
                loadOrgs();
              } else {
                loadOrgOverview(selectedOrg, drillRepo);
              }
            },
          }, "🔄 重新加载"),
          h("button", {
            className: "dsh-github-btn-sm",
            onClick: function () {
              setSelectedOrg(null);
              setDrillRepo(null);
              setOrgData(null);
              setOrgDataKey(null);
              setOrgError(null);
            },
          }, "◀ 返回组织列表"))
      );
    } else if (selectedOrg && orgDataKey !== expectedOrgKey) {
      // 不变量兜底：数据与当前作用域不匹配时宁可等，也不渲染错配内容
      contentEl = h("div", { className: "dsh-github-empty" }, "⏳ 正在对齐组织数据…");
    } else {
      var orgContent: any[] = [];

      // 组织选择胶囊（多组织时显示）
      if (orgs.length > 1) {
        orgContent.push(
          h("div", { key: "orgs", style: { display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" } },
            orgs.map(function (o: any) {
              return h("button", {
                key: o.login,
                className: "dsh-github-pill-btn " + (selectedOrg === o.login ? "active" : ""),
                onClick: function () { setSelectedOrg(o.login); setDrillRepo(null); loadOrgOverview(o.login, null); },
              }, "🏢 " + o.login);
            })
          )
        );
      }

      if (!selectedOrg) {
        orgContent.push(
          h("div", { key: "pick", className: "dsh-github-list" },
            orgs.length === 0
              ? h("div", { className: "dsh-github-empty" }, "当前账号没有加入任何 GitHub 组织。")
              : orgs.map(function (o: any) {
                  return h("div", {
                    key: o.login,
                    className: "dsh-github-item",
                    style: { cursor: "pointer" },
                    onClick: function () { setSelectedOrg(o.login); setDrillRepo(null); loadOrgOverview(o.login, null); },
                  },
                    h("div", { className: "dsh-github-item-title" }, "🏢 " + o.login),
                    o.description ? h("div", { className: "dsh-github-item-desc" }, o.description) : null,
                    h("div", { className: "dsh-github-item-meta" }, h("span", null, "点击查看该组织的仓库与 PR / Issue"))
                  );
                })
          )
        );
        // 组织列表触顶（per_page=100）时如实提示，不做「列表就是全部」的暗示
        if (orgsTruncated) {
          orgContent.push(h("div", {
            key: "orgs-truncated",
            style: { fontSize: "11px", opacity: 0.6, marginTop: "8px", lineHeight: 1.6 },
          }, "⚠️ 所属组织超过 100 个，此处仅显示前 100 个。"));
        }
      } else {
        var d = orgData || { repos: [], prs: [], issues: [] };

        // 面包屑：组织 / 仓库
        orgContent.push(
          h("div", { key: "crumb", style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginBottom: "10px", fontSize: "12px" } },
            h("button", {
              className: "dsh-github-btn-sm",
              style: { padding: "2px 8px", fontSize: "11px" },
              onClick: function () { setSelectedOrg(null); setDrillRepo(null); setOrgData(null); setOrgDataKey(null); },
              title: "返回组织列表",
            }, "◀ 组织"),
            h("span", { style: { opacity: 0.7 } }, drillRepo ? selectedOrg + " / " + drillRepo.split("/")[1] : selectedOrg),
            drillRepo
              ? h("button", {
                  className: "dsh-github-btn-sm",
                  style: { padding: "2px 8px", fontSize: "11px" },
                  onClick: function () { setDrillRepo(null); if (selectedOrg) loadOrgOverview(selectedOrg, null); },
                  title: "回到组织聚合视图",
                }, "▲ 回到组织")
              : null,
            orgLoading ? h("span", { style: { opacity: 0.6, fontSize: "11px" } }, "加载中…") : null
          )
        );

        // 仓库列表（仅组织聚合视图显示）
        if (!drillRepo && d.repos && d.repos.length > 0) {
          orgContent.push(
            h("div", { key: "repos", className: "dsh-github-section" },
              h("div", { className: "dsh-github-section-header" },
                h("h3", null, "📁 组织仓库（" + d.repos.length + (d.reposTruncated ? "+" : "") + "）")),
              h("div", { className: "dsh-github-list" },
                d.repos.map(function (rr: any) {
                  return h("div", {
                    key: rr.nameWithOwner,
                    className: "dsh-github-item",
                    style: { cursor: "pointer" },
                    onClick: function () { if (selectedOrg) { setDrillRepo(rr.nameWithOwner); loadOrgOverview(selectedOrg, rr.nameWithOwner); } },
                    title: "下钻查看该仓库的 PR 与 Issue",
                  },
                    h("div", { className: "dsh-github-item-title" }, rr.nameWithOwner),
                    rr.description ? h("div", { className: "dsh-github-item-desc" }, rr.description) : null,
                    h("div", { className: "dsh-github-item-meta" },
                      rr.isPrivate ? h("span", { className: "dsh-github-badge dsh-badge-yellow" }, "Private") : h("span", { className: "dsh-github-badge dsh-badge-green" }, "Public"),
                      h("span", null, "⭐ " + (rr.stargazerCount || 0)),
                      formatRelativeTime(rr.updatedAt) ? h("span", null, "活跃于 " + formatRelativeTime(rr.updatedAt)) : null)
                  );
                })
              )
            )
          );
        }

        // PR 列表
        orgContent.push(
          h("div", { key: "prs", className: "dsh-github-section" },
            h("div", { className: "dsh-github-section-header" },
              h("h3", null, "🔀 Pull Requests（" + (d.prs || []).length + (d.prsTruncated ? "+" : "") + "）")),
            (d.prs || []).length === 0
              ? h("div", { className: "dsh-github-empty" }, "该范围内暂无 PR")
              : h("div", { className: "dsh-github-list" },
                  d.prs.map(function (p: any) {
                    var pb = prStateBadge(p.state, p.isDraft);
                    return h("div", { key: (p.repository && p.repository.nameWithOwner) + "#" + p.number, className: "dsh-github-item" },
                      h("a", { className: "dsh-github-item-title", href: p.url, target: "_blank", rel: "noopener noreferrer", style: { textDecoration: "none" } },
                        "#" + p.number + " " + p.title),
                      h("div", { className: "dsh-github-item-meta" },
                        h("span", null, (p.repository && p.repository.nameWithOwner) || ""),
                        pb ? h("span", { className: "dsh-github-badge dsh-badge-" + pb.tone }, pb.label) : null,
                        p.author && p.author.login ? h("span", null, "@" + p.author.login) : null,
                        formatRelativeTime(p.updatedAt) ? h("span", null, "更新于 " + formatRelativeTime(p.updatedAt)) : null)
                    );
                  })
                )
          )
        );

        // Issue 列表
        orgContent.push(
          h("div", { key: "issues", className: "dsh-github-section" },
            h("div", { className: "dsh-github-section-header" },
              h("h3", null, "📋 Issues（" + (d.issues || []).length + (d.issuesTruncated ? "+" : "") + "）")),
            (d.issues || []).length === 0
              ? h("div", { className: "dsh-github-empty" }, "该范围内暂无 Issue")
              : h("div", { className: "dsh-github-list" },
                  d.issues.map(function (is: any) {
                    var ib = issueStateBadge(is.state);
                    return h("div", { key: (is.repository && is.repository.nameWithOwner) + "#" + is.number, className: "dsh-github-item" },
                      h("a", { className: "dsh-github-item-title", href: is.url, target: "_blank", rel: "noopener noreferrer", style: { textDecoration: "none" } },
                        "#" + is.number + " " + is.title),
                      h("div", { className: "dsh-github-item-meta" },
                        h("span", null, (is.repository && is.repository.nameWithOwner) || ""),
                        ib ? h("span", { className: "dsh-github-badge dsh-badge-" + ib.tone }, ib.label) : null,
                        is.author && is.author.login ? h("span", null, "@" + is.author.login) : null,
                        is.labels && is.labels.length > 0
                          ? is.labels.slice(0, 3).map(function (lbl: any) { return h("span", { key: lbl.name, className: "dsh-github-badge dsh-badge-yellow" }, lbl.name); })
                          : null,
                        formatRelativeTime(is.updatedAt) ? h("span", null, "更新于 " + formatRelativeTime(is.updatedAt)) : null)
                    );
                  })
                )
          )
        );

        orgContent.push(h("div", { key: "note", style: { fontSize: "11px", opacity: 0.55, marginTop: "10px", lineHeight: 1.6 } },
          "组织视图为只读浏览：点击条目在浏览器打开详情。对该组织仓库的写操作（建 PR / 评论 / 合并等）请让 Agent 调用对应工具并显式传 repo 参数。"));
      }

      contentEl = h("div", null, orgContent);
    }
  } else {
    if (!auth?.loggedIn) {
      contentEl = h("div", { className: "dsh-github-empty" }, "当前尚未认证登录 GitHub 账号，无法读取个人待办 PR 与 Issues。请先完成上方的安装或登录指引。");
    } else {
      var issueStats = (data && data.issueStats) || {
        total: myIssues.length,
        reported: myIssues.filter((i: any) => (i.categories || []).includes('reported')).length,
        assigned: myIssues.filter((i: any) => (i.categories || []).includes('assigned')).length,
        created: myIssues.filter((i: any) => (i.categories || []).includes('created')).length,
      };

      var filteredIssues = myIssues.filter((is: any) => {
        if (issueFilter === 'all') return true;
        var cats = is.categories || [];
        return cats.includes(issueFilter);
      });

      var issuePillsEl = h(
        "div",
        { className: "dsh-github-pills" },
        h(
          "button",
          {
            className: `dsh-github-pill-btn ${issueFilter === 'all' ? 'active' : ''}`,
            onClick: () => setIssueFilter('all'),
          },
          `全部 (${myIssues.length})`
        ),
        h(
          "button",
          {
            className: `dsh-github-pill-btn ${issueFilter === 'reported' ? 'active' : ''}`,
            onClick: () => setIssueFilter('reported'),
          },
          `📥 用户提起的 (${issueStats.reported || 0})`
        ),
        h(
          "button",
          {
            className: `dsh-github-pill-btn ${issueFilter === 'assigned' ? 'active' : ''}`,
            onClick: () => setIssueFilter('assigned'),
          },
          `🎯 分配给我的 (${issueStats.assigned || 0})`
        ),
        h(
          "button",
          {
            className: `dsh-github-pill-btn ${issueFilter === 'created' ? 'active' : ''}`,
            onClick: () => setIssueFilter('created'),
          },
          `✍️ 我创建的 (${issueStats.created || 0})`
        )
      );

      contentEl = h(
        "div",
        null,
        // Issue 侧没有可信总数（三路并集无法用单条查询计数），老实标「已加载」，不假装是总数
        h("h3", { className: "dsh-github-subheading" }, `📝 我发起与参与的 Issues（${filteredIssues.length} 条符合筛选 / 已加载 ${myIssues.length}）`),
        issuePillsEl,
        // 「加载更多」页脚：与 PR 列表同一口径（服务端 issuesTruncated = 还能继续拉）
        data && data.issuesTruncated
          ? h("div", {
              onClick: loadingIssues ? undefined : loadMoreIssues,
              title: loadingIssues ? "正在加载更多 Issue…" : "点击加载更多（滚动到底部也会自动加载）", "aria-busy": loadingIssues ? "true" : "false",
              style: {
                margin: "8px 0",
                padding: "8px 12px",
                borderRadius: "6px",
                fontSize: "11px",
                lineHeight: 1.5,
                textAlign: "center",
                cursor: loadingIssues ? "default" : "pointer",
                background: "rgba(210, 153, 34, 0.12)",
                border: "1px solid rgba(210, 153, 34, 0.35)",
                color: "var(--dsw-alias-state-attention-primary, #9a6700)",
              },
            }, loadingIssues ? "⏳ 正在加载中…" : `⬇️ 下滑或点击加载更多 Issue（已显示 ${myIssues.length} 条）`)
          : null,
        filteredIssues.length === 0
          ? (myIssues.length === 0
              ? h("div", { className: "dsh-github-empty" }, "该账号下暂无任何 Issue 记录")
              : h("div", { className: "dsh-github-empty" }, `当前分类「${issueFilter}」下无结果，共 ${myIssues.length} 条记录（切换到「全部」查看）`))
          : h(
          "div",
          { className: "dsh-github-list" },
          filteredIssues.map((is: any) => {
            var cats = is.categories || [];
            var badges: any[] = [];
            if (cats.includes("reported")) {
              badges.push(h("span", { key: "rep", className: "dsh-github-badge dsh-badge-purple" }, "用户提单"));
            }
            if (cats.includes("assigned")) {
              badges.push(h("span", { key: "asn", className: "dsh-github-badge dsh-badge-blue" }, "分配待办"));
            }
            if (cats.includes("created")) {
              badges.push(h("span", { key: "crt", className: "dsh-github-badge dsh-badge-green" }, "我发起的"));
            }

            return h(
              "div",
              {
                key: is.url || is.number,
                className: "dsh-github-item",
                /*
                 * 只加 cursor，绝不覆盖 display/alignItems/flexWrap。
                 * .dsh-github-item 是 flex-direction:column，任何内联 flex 布局
                 * 都会把标题、徽章、元信息横向挤成一行（PR 卡片上踩过的坑）。
                 */
                style: { cursor: "pointer" },
                title: "点击在线查看该 Issue（正文 / 评论时间线 / 标签与里程碑）",
                onClick: () => {
                  setActiveIssueModal({
                    number: Number(is.number),
                    repo: is.repository?.nameWithOwner || '',
                  });
                },
              },
              // 标题行：标题 → 分类徽章 → 状态徽章 → GitHub 外跳，全部同一行
              h(
                "div",
                { className: "dsh-github-pr-title-row" },
                h(
                  "span",
                  { className: "dsh-github-item-title", style: { cursor: "pointer" } },
                  `[${is.repository?.nameWithOwner || 'Repo'}] #${is.number} ${is.title}`
                ),
                ...badges,
                (() => {
                  // 状态徽章：全局检索含 closed，不标注会让用户把已关闭议题当成待办
                  var b = issueStateBadge(is.state);
                  if (!b || b.tone === 'neutral') return null;
                  return h("span", { className: "dsh-github-badge dsh-badge-" + b.tone, style: { flexShrink: 0 } }, b.label);
                })(),
                h(
                  "a",
                  {
                    className: "dsh-github-pr-gh-btn",
                    href: is.url,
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
                is.author ? h("span", null, `由 @${is.author.login} 提出`) : null,
                is.assignees && is.assignees.length > 0
                  ? h("span", null, `指派: ${is.assignees.map((a: any) => '@' + a.login).join(', ')}`)
                  : null,
                is.labels && is.labels.length > 0
                  ? is.labels.map((lbl: any) => h("span", { key: lbl.name, className: "dsh-github-badge dsh-badge-yellow" }, lbl.name))
                  : null,
                is.updatedAt ? h("span", null, `更新于: ${new Date(is.updatedAt).toLocaleDateString()}`) : null
              )
            );
          })
        )
      );
    }
  }

  var toastEl = toastMsg
    ? h(
        "div",
        {
          style: {
            padding: "8px 12px",
            marginBottom: "12px",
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

  var networkAlertBannerEl = (syncStatus === "failed" || auth?.networkError || (error && data))
    ? h(NetworkAlertBanner, {
        isRightbar: false,
        networkErrorReason: auth?.networkErrorReason || error || "连接 GitHub API 超时或网络不可达，本次未能获取最新数据。",
        lastSyncedAt,
        onRefresh: () => loadData(true),
        onOpenProxy: function () {
          setSettingsInitialSection("proxy");
          setIsSettingsModalOpen(true);
        },
      })
    : null;

  return h(
    "div",
    { className: "dsh-github-panel", ref: panelRef },
    toastEl,
    headerEl,
    networkAlertBannerEl,
    upgradeBannerEl,
    errorEl,
    statsCardsEl,
    authGuideEl,
    tabsEl,
    contentEl,
    settingsModalEl,
    h(GithubHelpModal, {
      isOpen: isHelpModalOpen,
      onClose: () => setIsHelpModalOpen(false),
    }),
    // 操作记录（全局视角）：驾驶舱没有绑定单一工作区，因此 scope 固定为 global
    h(AuditModal, {
      isOpen: isAuditModalOpen,
      onClose: () => setIsAuditModalOpen(false),
      scope: "global",
    }),
    // PR 在线审阅工作台：仅在用户点击某个 PR 时挂载，关闭即卸载（零常驻开销）
    activePrModal
      ? h(PrDetailModal, {
          prNumber: activePrModal.number,
          repoNameWithOwner: activePrModal.repo,
          onClose: () => setActivePrModal(null),
          showToast: showToast,
        })
      : null,
    // Issue 在线查看弹窗：同上，点击即挂载、关闭即卸载
    activeIssueModal
      ? h(IssueDetailModal, {
          issueNumber: activeIssueModal.number,
          repoNameWithOwner: activeIssueModal.repo,
          onClose: () => setActiveIssueModal(null),
          showToast: showToast,
        })
      : null
  );
}
