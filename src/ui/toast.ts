declare const React: any;

type ToastTone = 'ok' | 'fail' | 'warning' | 'info';
export type ShowToast = (tone: ToastTone, message: string) => void;

/** 提示色来自动作结果，不解析文案。主面板和右栏分别持有自己的消息与计时器。 */
export function usePanelToast() {
  const [notice, setNotice] = React.useState(null as { tone: ToastTone; message: string } | null);
  const showToast: ShowToast = React.useCallback((tone: ToastTone, message: string) => {
    setNotice({ tone, message });
  }, []);

  // 下一条消息可能在五秒内到达，不能让上一条的定时器提前关掉它。
  React.useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const h = React.createElement;
  const toastEl = notice && h('div', { className: 'dsh-github-toast', 'data-tone': notice.tone },
    h('span', { role: notice.tone === 'fail' ? 'alert' : 'status' }, notice.message),
    h('button', { type: 'button', 'aria-label': '关闭提示', onClick: () => setNotice(null) }, '✕')
  );
  return { showToast, toastEl };
}
