/**
 * API 路由注册器（纯装配骨架）。
 *
 * 架构说明：具体 handler 按领域拆分在 routes-overview / routes-actions /
 * routes-lifecycle / routes-proxy 四个分组文件中，本文件只负责：
 * 1. 解析 ctx/webServer 与可选依赖（缺省时给默认实现，保持向后兼容）；
 * 2. 构造共享闭包（缓存实例 + bindRoute 生命周期绑定）；
 * 3. 按固定顺序装配各分组。
 *
 * 为什么 bindRoute 必须在这里定义：它闭包引用 ctx（effect 纳管）与 webServer
 * （自愈清理），分组文件只消费注入的 RouteDeps，不感知 Cordis 上下文。
 */
import type { GhExecutor } from '../executor.js';
import { TtlCache, CacheRegistry } from '../cache.js';
import type { AuditStore } from '../audit.js';
import { UpdateChecker } from '../updater.js';
import { UpgradeManager } from '../upgrade-manager.js';
import type { GitHubOverviewData, GlobalOverviewData, OrgOverviewData } from '../types.js';
import { globalCacheTtlMs, sendJson, readJsonBody, type RouteDeps } from './route-helpers.js';
import { registerOverviewRoutes } from './routes-overview.js';
import { registerActionRoutes } from './routes-actions.js';
import { registerLifecycleRoutes } from './routes-lifecycle.js';
import { registerProxyRoutes, type ProxyRouteManager } from './routes-proxy.js';
import { registerOrgRoutes } from './routes-org.js';
import { registerAuditRoutes } from './routes-audit.js';
import type { RepoScope } from '../repo-scope.js';

// 再导出历史公共接口：globalCacheTtlMs 曾被测试直接 import，保持路径稳定避免破坏消费方
export { globalCacheTtlMs };

export function registerApiRoutes(
  ctxOrWebServer: any,
  executor: GhExecutor,
  cacheTtlMs = 15_000,
  updateChecker?: UpdateChecker,
  upgradeManager?: UpgradeManager,
  proxyManager?: ProxyRouteManager,
  /**
   * 显式 webServer 覆盖。
   *
   * 为什么必须显式传：cordis 的服务只有 `inject` 过才会挂在 `ctx` 上，而未 inject 时
   * 读 `ctx.webServer` **不是返回 undefined，而是直接抛错**——
   * `cannot get property "webServer" without inject`（cordis `src/reflect.ts:144-169`
   * 的 Proxy get 陷阱）。所以 `ctx?.webServer` 这种"安全回退"根本不安全：它在
   * CLI/TUI profile 里会把插件从「PENDING」变成「加载失败」。
   */
  webServerOverride?: any,
  /**
   * 操作记录存储。
   *
   * 为什么由调用方注入而不是在这里 new：同一个实例必须**同时**喂给
   * `tools/result` 切面（写入）与本分组（读取），否则内存队列与查询视图是两份，
   * 表现为「刚做完的操作要等重启才出现」——与 `CacheRegistry` 那次的教训同源。
   *
   * 缺省不注册审计路由（测试里大量调用本函数，不该因为没传 store 就落盘到用户主目录）。
   */
  auditStore?: AuditStore,
  /**
   * 仓库作用域（可选）。
   *
   * 为什么放在末位：既有 9 个测试文件按位置调用本函数，插在中间会让
   * `auditStore` 被错当成 scope（静默串值，不会报错）。追加在末尾零破坏。
   */
  repoScope?: RepoScope
) {
  const ctx = ctxOrWebServer;
  // 只对「真 Context」走 ctx.get()：ctx.get 是 Context 原型方法，读它永远安全；
  // 而 `ctx.webServer` 只有确定 ctx 不是 cordis Proxy（即测试用的普通对象）时才能读。
  const isCordisContext = typeof ctx?.get === 'function';
  const webServer = webServerOverride ?? (isCordisContext ? ctx.get('webServer') : (ctx?.webServer ?? ctx));
  if (!webServer || typeof webServer.register !== 'function') return;

  const checker = updateChecker || new UpdateChecker();
  const upgrader = upgradeManager || new UpgradeManager();

  /*
   * 缓存统一由注册表登记：刷新端点只调 `deps.caches.clearAll()`，
   * 新增缓存不必再去改刷新代码（组织视图上线时就漏过这一步）。
   */
  const cacheRegistry = new CacheRegistry();
  const cacheMap = cacheRegistry.register('overview', new TtlCache<GitHubOverviewData>(cacheTtlMs));
  const globalCache = cacheRegistry.register('global', new TtlCache<GlobalOverviewData>(globalCacheTtlMs(cacheTtlMs)));
  /**
   * 组织视图缓存。
   *
   * 为什么必须独立且用与全局驾驶舱同量级的 TTL：组织聚合一次要 spawn 最多 3 个 gh
   * （PR / Issue / 仓库列表），实测秒级；而「切组织-看仓库-下钻-退回」是典型的来回操作，
   * 没有缓存时每次点击都要重等一轮。键是 `org|repo|limit`，切组织只影响自己的条目，
   * 不会让全局驾驶舱缓存失效（两者本来就是不同数据集）。
   */
  const orgCache = cacheRegistry.register('org', new TtlCache<OrgOverviewData>(globalCacheTtlMs(cacheTtlMs)));

  /**
   * 注册单个路由并返回注销器。
   * 正常路径严格只走公开契约 `webServer.register(route)`（清理交由下方 `ctx.effect` 纳管），
   * 不主动读写宿主私有字段；仅在异常崩溃/HMR 遗留导致 `register` 抛重复路由错误时，
   * 尝试按兼容映射表自愈一次再重注册。
   */
  const registerOneRoute = (route: any) => {
    try {
      return webServer.register(route);
    } catch (err: any) {
      const msg = String(err?.message || '');
      const table = route.kind === 'exact' ? webServer.exact : webServer.prefixes;
      if (/duplicate|already registered|exists/i.test(msg) && table && typeof table.delete === 'function' && table.has(route.path)) {
        table.delete(route.path);
        return webServer.register(route);
      }
      throw err;
    }
  };

  /**
   * 将路由生命周期绑定到 Cordis 上下文作用域。
   * 为什么必须包裹在 ctx.effect 中：Cordis 框架要求外部服务的绑定通过 effect 纳管，
   * 当插件被禁用、配置更新热重载或 scope 销毁时，Cordis 会自动执行返回的 disposer，
   * 干净地从 WebServer 中注销路由，彻底杜绝孤儿路由残留与重复注册报错。
   * 当在缺乏 ctx.effect 的简易单元测试环境下运行时，优雅退化为直接注册。
   */
  const bindRoute = (route: any) => {
    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(() => registerOneRoute(route), `github-flow: ${route.kind} ${route.path}`);
    } else {
      registerOneRoute(route);
    }
  };

  // 各分组共享的依赖包：分组内部不再触碰 ctx/webServer 全局
  const deps: RouteDeps = { bindRoute, sendJson, readJsonBody, caches: cacheRegistry, repoScope };

  registerOverviewRoutes(deps, executor, cacheMap, globalCache, checker, repoScope);
  registerActionRoutes(deps, executor, cacheMap, globalCache);
  registerLifecycleRoutes(deps, executor, checker, upgrader);
  registerProxyRoutes(deps, checker, proxyManager, executor);
  // 组织只读浏览（issue #17 的「查看」诉求）：独立分组，纯 GET，无写操作
  registerOrgRoutes(deps, executor, orgCache);
  // 操作记录：同样独立分组，读 + 删除（无写操作产生，写入在 tools/result 切面）
  if (auditStore) registerAuditRoutes(deps, auditStore);
}
