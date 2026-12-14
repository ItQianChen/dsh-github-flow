import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from './route-helpers.js';

// 只描述本插件实际消费的宿主契约，不把特定版本的 DSH 包带进插件依赖树。
interface Peer {
  readonly principal: { readonly kind: string };
  readonly signal: AbortSignal;
}

type Rejection = 401 | 403 | 503;
interface Connection {
  admit(request: IncomingMessage): { peer: Peer } | { rejection: Rejection };
}

export interface PanelRoute {
  kind: 'exact';
  path: `/api/github/${string}`;
  handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>;
}

/**
 * 新 WebServer 已在分发前认证，不能再用另一份凭据替换它交付的身份。
 * 旧版的精确路由先于 /api 前缀匹配，必须自行调用宿主的同步准入，不能仅检查 Origin。
 * 即使只读也会使用主机的 gh 身份、工作树及共享缓存，因此面板整体只对 owner 开放。
 */
function rejectionFor(req: IncomingMessage, peer: Peer | undefined, getConnection: () => Connection | undefined): Rejection | undefined {
  try {
    if (peer === undefined) {
      const connection = getConnection();
      if (!connection || typeof connection.admit !== 'function') return 503;
      const result = connection.admit(req);
      if ('rejection' in result) {
        return result.rejection === 401 || result.rejection === 403 ? result.rejection : 503;
      }
      peer = result.peer;
    }
    if (!peer?.principal || !peer.signal) return 503;
    if (peer.signal.aborted !== false) return 401;
    return peer.principal.kind === 'owner' ? undefined : 403;
  } catch {
    // 准入服务缺失、重载或返回未知形状都不能解释成授权，也不应把内部错误回显给页面。
    return 503;
  }
}

export function ownerRoute(route: PanelRoute, getConnection: () => Connection | undefined) {
  return {
    kind: route.kind,
    path: route.path,
    auth: 'required' as const,
    handler(req: IncomingMessage, res: ServerResponse, peer?: Peer) {
      const status = rejectionFor(req, peer, getConnection);
      if (status === undefined) return route.handler(req, res);

      // 在解析业务请求体、读缓存和创建监听器之前拒绝；沿用宿主状态码及 no-store 语义。
      req.resume?.();
      const error = status === 401 ? 'DSH 登录已失效，请重新连接'
        : status === 403 ? '当前身份无权访问 GitHub 面板' : 'DSH 认证服务暂不可用';
      sendJson(res, status, { ok: false, error, message: error });
    },
  };
}
