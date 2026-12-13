import type { ShowToast } from './toast.js';
/**
 * 分支查看与快速切换下拉选择器组件
 */
export declare function BranchSelectorDropdown(props: {
    currentBranch: string;
    cwd: string | null;
    branchesData?: any;
    onBranchSwitched?: (branch: string) => void;
    showToast?: ShowToast;
}): any;
