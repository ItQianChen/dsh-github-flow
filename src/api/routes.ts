/**
 * API 路由注册器（纯装配骨架）。
 *
 * 各分组只消费 RouteDeps。宿主认证、工作区注册表与注销器统一在这里接入，
 * 避免新路由单独注册时遗漏安全检查或生命周期绑定。
 */
import type { GhExecutor } from '../executor.js';
import { TtlCache, CacheRegistry } from '../cache.js';
import type { AuditStore } from '../audit.js';
import { UpdateChecker } from '../updater.js';
import { UpgradeManager } from '../upgrade-manager.js';
import type { GitHubOverviewData, GlobalOverviewData, OrgOverviewData } from '../types.js';
import { globalCacheTtlMs, sendJson, readJsonBody, type RouteDeps } from './route-helpers.js';
import { ownerRoute } from './admission.js';
import type { WorkspaceRecord } from '../workspace.js';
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
  repoScope?: RepoScope,
  readOnly = false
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

  // 旧版准入服务可能晚到或热重载。只在需要时读取，不能长期捕获旧服务或已失效的 Peer。
  const getConnection = () => isCordisContext ? ctx.get('connection') : ctx?.connection;
  const listWorkspaces = (): WorkspaceRecord[] => {
    const registry = isCordisContext ? ctx.get('workspaceRegistry') : ctx?.workspaceRegistry;
    if (typeof registry?.list !== 'function') throw new Error('DSH 工作区服务暂不可用');
    // 只保留数据字段；宿主实体有 getter 和方法，不能将实体本身序列化或缓存给客户端。
    return registry.list().map(({ id, path, title, sessionIds, updatedAt }: WorkspaceRecord) =>
      ({ id, path, title, sessionIds: [...sessionIds], updatedAt }));
  };

  const bindRoute: RouteDeps['bindRoute'] = (route) => {
    // 只有 register 返回的注销器能证明所有权。路径冲突交给宿主报告，不删除他人的路由。
    const register = () => webServer.register(ownerRoute(route, getConnection));
    if (typeof ctx?.effect === 'function') ctx.effect(register, `github-flow: ${route.kind} ${route.path}`);
    else register();
  };

  // 各分组共享的依赖包：分组内部不再触碰 ctx/webServer 全局
  const deps: RouteDeps = { bindRoute, sendJson, readJsonBody, caches: cacheRegistry, repoScope, listWorkspaces, readOnly };

  registerOverviewRoutes(deps, executor, cacheMap, globalCache, checker, repoScope);
  registerActionRoutes(deps, executor, cacheMap, globalCache);
  registerLifecycleRoutes(deps, executor, checker, upgrader);
  registerProxyRoutes(deps, checker, proxyManager, executor);
  // 组织只读浏览（issue #17 的「查看」诉求）：独立分组，纯 GET，无写操作
  registerOrgRoutes(deps, executor, orgCache);
  // 操作记录：同样独立分组，读 + 删除（无写操作产生，写入在 tools/result 切面）
  if (auditStore) registerAuditRoutes(deps, auditStore);
}
