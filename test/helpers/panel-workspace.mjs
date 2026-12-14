import { realpathSync } from 'node:fs';
import { RepoScope } from '../../lib/repo-scope.js';
import { RepoDiscovery } from '../../lib/repo-discovery.js';

// 路由单测只注册自己的真实夹具目录，不依赖开发机上的 DSH 工作区、最近会话或磁盘快照。
export function panelWorkspace(executor, directory) {
  return {
    listWorkspaces: () => [{ id: 'fixture', title: 'fixture', path: realpathSync.native(directory), sessionIds: [], updatedAt: '' }],
    repoScope: new RepoScope(executor, new RepoDiscovery(executor)),
  };
}
