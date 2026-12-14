import { type WorkspaceRecord } from '../workspace.js';
import { type RouteDeps } from './route-helpers.js';
type Selector = URLSearchParams | Record<string, unknown>;
type TargetKind = 'worktree' | 'overview' | 'scan' | 'detail';
/** 只使用宿主当前公布的工作区；旧磁盘快照不能代替已撤销或尚未就绪的注册。 */
export declare function panelWorkspaces(deps: RouteDeps, view?: 'matrix' | 'target'): {
    workspaces: WorkspaceRecord[];
    error?: string;
};
/** 同时承接 GET 查询和旧版 POST 快捷入口。null 表示已拒绝，undefined 只表示纯远端查询。 */
export declare function resolvePanelCwd(deps: RouteDeps, input: Selector, res: any, kind?: TargetKind): Promise<string | null | undefined>;
export {};
