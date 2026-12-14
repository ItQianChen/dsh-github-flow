import fs from 'node:fs';
import path from 'node:path';
import { hasGitDir } from '../workspace.js';
import { sendJson } from './route-helpers.js';
function absoluteDirectory(value) {
    // Windows 的单反斜杠路径仍依赖当前盘符，并不唯一标识某个目录。
    return path.isAbsolute(value) && (process.platform !== 'win32' || path.parse(value).root.length > 1);
}
function isCanonicalDirectory(dir) {
    try {
        // 宿主登记的是 realpath。原址失效或换成指向别处的联接后，不能把权限转给新目标。
        return path.relative(dir, fs.realpathSync.native(dir)) === '' && fs.statSync(dir).isDirectory();
    }
    catch {
        return false;
    }
}
/** 只使用宿主当前公布的工作区；旧磁盘快照不能代替已撤销或尚未就绪的注册。 */
export function panelWorkspaces(deps, view = 'matrix') {
    try {
        const rows = deps.listWorkspaces?.();
        if (Array.isArray(rows)) {
            // 右栏状态轮询只在选定工作区后校验其物理目录，避免每次都 stat 所有工作区。
            const workspaces = rows.filter((row) => row.path && absoluteDirectory(row.path) &&
                (view === 'target' || isCanonicalDirectory(row.path)));
            return { workspaces };
        }
    }
    catch {
        // 不把宿主异常（可能包含本机文件名）返回浏览器。
    }
    return { workspaces: [], error: '工作区注册服务不可用，请稍后重试' };
}
/** 同时承接 GET 查询和旧版 POST 快捷入口。null 表示已拒绝，undefined 只表示纯远端查询。 */
export async function resolvePanelCwd(deps, input, res, kind = 'worktree') {
    const reject = (status, error) => {
        sendJson(res, status, { ok: false, error });
        return null;
    };
    const field = (key) => {
        if (!(input instanceof URLSearchParams))
            return input[key];
        const values = input.getAll(key);
        // 一些旧客户端会重复发送同一个 sessionId；仅拒绝互相冲突的值。
        return values.some((v) => v !== values[0]) ? null : values[0];
    };
    const cwd = field('cwd');
    const session = field('sessionId');
    const relative = field('relativePath');
    const repo = field('repo');
    const remote = kind === 'detail' && typeof repo === 'string' && !!repo.trim();
    if (cwd === undefined && session === undefined) {
        if (remote && relative === undefined)
            return undefined;
        return reject(400, '请指定工作区 cwd 或 sessionId');
    }
    if (cwd !== undefined && (typeof cwd !== 'string' || !absoluteDirectory(cwd) || /[\x00-\x1f]/.test(cwd) || cwd.split(/[\\/]/).includes('..'))) {
        return reject(400, 'cwd 必须是工作区的绝对路径');
    }
    if (session !== undefined && (typeof session !== 'string' || !session.trim()))
        return reject(400, '无效的 sessionId');
    if (relative !== undefined && (typeof relative !== 'string' || !relative.trim() || kind === 'scan' ||
        (relative !== '.' && (/[\\:\x00-\x1f]/.test(relative) || relative.split('/').some((s) => !s || s === '.' || s === '..'))))) {
        return reject(400, 'relativePath 必须是候选清单中的相对路径');
    }
    const { workspaces, error } = panelWorkspaces(deps, 'target');
    if (error)
        return reject(503, error);
    const scope = deps.repoScope;
    if (!scope)
        return reject(503, '本地仓库发现服务不可用');
    const eligible = session ? workspaces.filter((ws) => ws.sessionIds.includes(session)) : workspaces;
    if (session && eligible.length !== 1)
        return reject(403, '无法确认会话所属工作区');
    const target = cwd ?? eligible[0].path;
    // 先以注册根匹配，再接触客户端指定的目录。旧端只传绝对子仓库路径，也必须
    // 反推回候选相对路径，不能把这个子目录当成新工作区重新扫描。
    let workspace;
    for (const ws of eligible) {
        const rel = path.relative(ws.path, target);
        if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
            continue;
        if (!workspace || ws.path.length > workspace.path.length)
            workspace = ws;
    }
    if (!workspace || !isCanonicalDirectory(workspace.path))
        return reject(403, '目录不属于有效的已注册工作区');
    const base = workspace.path;
    const legacy = path.relative(base, target).split(path.sep).join('/');
    if (legacy && (relative !== undefined || kind === 'scan'))
        return reject(403, '请从已注册工作区根目录选择仓库');
    if (kind === 'scan')
        return base;
    // 未显式选择、旧客户端只传容器目录时，允许「唯一完整候选」自动选中，
    // 与 repo-scope 的既有语义一致；多候选或扫描不完整时仍要求用户明确选择。
    const explicit = relative !== undefined ? relative : (legacy || undefined);
    if (explicit === undefined && !hasGitDir(base)) {
        if (kind === 'overview' || remote)
            return base;
        try {
            const picked = await scope.resolvePanelRoot(base);
            const autoRoot = path.resolve(base, picked.relativePath);
            if (!isCanonicalDirectory(autoRoot) || !hasGitDir(autoRoot)) {
                return reject(403, '仓库位置已变化，请刷新后重新选择');
            }
            const latestAuto = panelWorkspaces(deps, 'target');
            if (latestAuto.error)
                return reject(503, latestAuto.error);
            if (!latestAuto.workspaces.some((ws) => ws.id === workspace.id && ws.path === base && (!session || ws.sessionIds.includes(session)))) {
                return reject(403, '工作区注册已变化，请重新选择');
            }
            return picked.root;
        }
        catch {
            return reject(400, '当前工作区为非 Git 仓库，请先选择本地仓库（候选见本地仓库列表）');
        }
    }
    const selected = explicit ?? '.';
    try {
        const picked = await scope.resolvePanelRoot(base, selected);
        const expected = path.resolve(base, selected);
        if (picked.relativePath !== selected || path.relative(expected, picked.root) !== '' || !isCanonicalDirectory(expected) || !hasGitDir(expected)) {
            return reject(403, '仓库位置已变化，请刷新后重新选择');
        }
        // 冷扫描可能持续数秒，期间工作区可能被移除或会话已切换，不能沿用原先的写权限。
        const latest = panelWorkspaces(deps, 'target');
        if (latest.error)
            return reject(503, latest.error);
        if (!latest.workspaces.some((ws) => ws.id === workspace.id && ws.path === base && (!session || ws.sessionIds.includes(session)))) {
            return reject(403, '工作区注册已变化，请重新选择');
        }
        return picked.root;
    }
    catch {
        return reject(403, '目标不在当前工作区的有效仓库清单内，请刷新后重新选择');
    }
}
