import type { ShowToast } from './toast.js';
import { type PanelRepoTarget } from './utils.js';
/** 切换与旧版兼容请求必须指向同一个工作区、同一份子仓库。 */
export declare function switchPanelBranch({ cwd, relativePath }: PanelRepoTarget, branch: string): Promise<string>;
/**
 * 分支查看与快速切换下拉选择器组件
 */
export declare function BranchSelectorDropdown(props: PanelRepoTarget & {
    currentBranch: string;
    branchesData?: any;
    onBranchSwitched?: (branch: string) => void;
    showToast?: ShowToast;
}): any;
