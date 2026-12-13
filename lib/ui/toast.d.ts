type ToastTone = 'ok' | 'fail' | 'warning' | 'info';
export type ShowToast = (tone: ToastTone, message: string) => void;
/** 提示色来自动作结果，不解析文案。主面板和右栏分别持有自己的消息与计时器。 */
export declare function usePanelToast(): {
    showToast: ShowToast;
    toastEl: any;
};
export {};
