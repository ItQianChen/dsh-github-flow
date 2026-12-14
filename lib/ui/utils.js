/** 手选与唯一候选共用一份目标；不完整清单中的唯一候选也必须等用户明确选择。 */
export function selectedPanelRepo(scan, choice) {
    const list = scan?.repositories;
    if (!Array.isArray(list))
        return undefined;
    const selected = list.find((item) => item.relativePath === choice);
    return selected ?? (list.length === 1 && scan?.complete === true ? list[0] : undefined);
}
export function panelRepoQuery({ cwd, relativePath }) {
    if (!cwd)
        return '';
    return 'cwd=' + encodeURIComponent(cwd) + (relativePath ? '&relativePath=' + encodeURIComponent(relativePath) : '');
}
/** 文件列表和 Diff 都传仓库相对路径，DSH 打开资源时需要会话相对路径。 */
export function panelSessionFilePath(filePath, relativePath) {
    if (!relativePath || relativePath === '.' || /^([A-Za-z]:|[\\/])/.test(filePath))
        return filePath;
    return relativePath.replace(/\\/g, '/') + '/' + filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}
export function isPanelAccessError(status) {
    return status === 401 || status === 403 || status === 503;
}
/** 宿主可能直接返回纯文本拒绝；不要把认证失败解释成 gh 未登录或要求重启插件。 */
export function panelHttpError(status, reason) {
    if (status === 401)
        return 'DSH 登录已失效（401），请重新连接 DSH。';
    if (status === 403)
        return reason ? reason + '（403）' : 'DSH 拒绝访问（403），请检查当前身份和工作区权限。';
    if (status === 503)
        return (reason || 'DSH 服务暂不可用') + '（503），请稍后刷新检查状态。';
    if (reason)
        return reason;
    if (status === 404)
        return '接口不存在（404），请检查插件版本并重启 DSH。';
    return `未能确认请求结果（HTTP ${status}），请先刷新面板核实状态。`;
}
/**
 * 面板单次请求。仅宿主明确表示路由缺失（404 空体或 not found）才走一次兼容接口。
 * 业务 404 表示处理器已运行；网络中断、重定向或异常回执也不能证明写操作未执行。
 */
export async function requestPanelJson(url, options = {}) {
    const { body, fallback, signal } = options;
    let res;
    let text;
    try {
        res = await fetch(url, {
            signal,
            redirect: 'error',
            ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
        });
        text = (await res.text()).trim();
    }
    catch (error) {
        if (signal?.aborted)
            throw error;
        throw new Error(body ? '连接中断，操作结果未确认，请先刷新面板核实状态。' : '无法连接 DSH，请检查连接后刷新。');
    }
    if (fallback && res.status === 404 && (!text || text.toLowerCase() === 'not found')) {
        return requestPanelJson('/api/github/action', { body: fallback, signal });
    }
    let json;
    if (text.startsWith('{')) {
        try {
            json = JSON.parse(text);
        }
        catch { /* 非法响应与空响应都不能当作成功 */ }
    }
    if (!res.ok || json?.ok !== true) {
        const reason = json?.error || json?.message;
        const message = panelHttpError(res.status, typeof reason === 'string' ? reason : undefined);
        throw Object.assign(new Error(message), { status: res.status });
    }
    return json;
}
/**
 * 字节 → 人类可读。**只用于展示**：记账与预算判断一律在服务端按字节做
 * （中文 3 字节/字，前端按字符数算会少算 3 倍）。
 *
 * 必须有 KB / B 档：早先「操作记录弹窗」与「设置页」各写了一份 MB-only 的实现，
 * 10 KB 的用量显示成 `0.0 MB`——用户看到的是「占用一直是 0，记了也不涨」
 * （2026-11-27 截图实证：26 行 / 10309 B 显示 `0.0 MB`）。
 * 只修了弹窗那一份，设置页继续错；所以这里收敛成**唯一实现**，两处都调它。
 */
export function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024)
        return b + " B";
    if (b < 1048576)
        return (b / 1024).toFixed(1) + " KB";
    var mb = b / 1048576;
    return (mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)) + " MB";
}
export function formatRelativeTime(iso) {
    if (!iso || typeof iso !== "string")
        return "";
    var t = Date.parse(iso);
    if (isNaN(t))
        return "";
    var diff = Date.now() - t;
    if (diff < 0)
        return "刚刚";
    var MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
    if (diff < MIN)
        return "刚刚";
    if (diff < HOUR)
        return Math.floor(diff / MIN) + "分钟前";
    if (diff < DAY)
        return Math.floor(diff / HOUR) + "小时前";
    if (diff < 7 * DAY)
        return Math.floor(diff / DAY) + "天前";
    var d = new Date(t);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
export function rollupCiStatus(checks) {
    if (!Array.isArray(checks) || checks.length === 0)
        return null;
    var hasFail = false, hasPending = false;
    for (var i = 0; i < checks.length; i++) {
        var c = checks[i] || {};
        var status = String(c.status || "").toLowerCase();
        var conclusion = String(c.conclusion || "").toLowerCase();
        if (conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled")
            hasFail = true;
        else if (conclusion === "success" || conclusion === "skipped" || conclusion === "neutral") { }
        else if (status === "in_progress" || status === "queued" || conclusion === "pending" || (!conclusion && status))
            hasPending = true;
    }
    if (hasFail)
        return "fail";
    if (hasPending)
        return "pending";
    return "pass";
}
export function reviewDecisionBadge(decision) {
    var d = String(decision || "").toUpperCase();
    if (d === "APPROVED")
        return { text: "已批准", kind: "green" };
    if (d === "CHANGES_REQUESTED")
        return { text: "需修改", kind: "red" };
    if (d === "REVIEW_REQUIRED")
        return { text: "待审查", kind: "yellow" };
    return null;
}
export function eventLabel(event) {
    var e = String(event || "");
    if (e === "push")
        return "⇡ push";
    if (e === "schedule")
        return "定时";
    if (e === "workflow_dispatch")
        return "手动";
    if (e === "pull_request")
        return "PR";
    return e || "";
}
/**
 * 确定性失败的特征（客户端侧兜底判定）。
 *
 * 为什么这里还要再写一份：后端 GhExecutor 已统一分类并通过 errorKind 分流，
 * 但浏览器端拿不到 errorKind，只能看到拼接后的错误文本。这类错误重试一万次
 * 也不会变好（仓库就是关着 Issues），必须阻止阶梯退避把 7 秒白白烧掉。
 * 与服务端共用同一组特征串，改动时两边同步。
 */
var DETERMINISTIC_HINT_RE = /repository has disabled|Could not resolve to a Repository|Branch not found|HTTP 403|Not Found \(HTTP 404\)|rate limit/i;
/**
 * 带有阶梯退避重试（Backoff Retry）的通用异步拉取函数
 *
 * 核心设计理由与约束：
 * 1. 应对代理节点不稳定、TLS 握手卡顿、短时网络抖动（半秒至两秒微断流）；
 * 2. 阶梯退避时序：第 1 次失败等 1s (1000ms)，第 2 次等 2s (2000ms)，第 3 次等 4s (4000ms)，附加 0~200ms Jitter；
 * 3. 智能区分软硬错误：401/403/404/400 确定性错误坚决不重试，仅在网络超时、不可达、或带有 networkError 时重试；
 * 4. 严格响应外部 AbortSignal，组件卸载或用户手动打断时立即退出等待，绝无内存泄漏。
 */
export async function fetchWithRetry(url, options = {}, config = {}) {
    // 概览 GET 可以吸收暂时性抖动；带副作用的请求不能因网络错误自动重放。
    var maxRetries = /^(GET|HEAD)$/i.test(options.method || 'GET') ? (config.maxRetries ?? 3) : 0;
    var baseDelayMs = config.baseDelayMs !== undefined ? config.baseDelayMs : 1000;
    var signal = config.signal || options.signal;
    var attempt = 0;
    while (true) {
        attempt++;
        var currentRes = null;
        var currentJson = null;
        var failureReason = "";
        var shouldRetry = false;
        try {
            if (signal && signal.aborted) {
                throw new Error("Aborted");
            }
            currentRes = await fetch(url, { ...options, signal });
            // DSH 面板的 503 可能是准入服务未就绪，不能按上游 GitHub 的临时故障自动重试。
            if (currentRes.status === 401 || currentRes.status === 403 || currentRes.status === 404 || currentRes.status === 400 ||
                (currentRes.status === 503 && url.startsWith('/api/github/'))) {
                currentJson = currentRes.headers?.get('content-type')?.includes('application/json')
                    ? await currentRes.json().catch(() => ({})) : {};
                return { res: currentRes, json: currentJson };
            }
            if (!currentRes.ok) {
                failureReason = "HTTP " + currentRes.status + " " + currentRes.statusText;
                shouldRetry = true;
            }
            else {
                currentJson = await currentRes.json().catch(() => null);
                // 业务层软错误检测（后端返回了 200，但标记了 networkError 或 partialFailure）
                var isNetworkError = Boolean(currentJson && (currentJson.partialFailure ||
                    currentJson.data?.partialFailure ||
                    currentJson.data?.networkError ||
                    currentJson.data?.auth?.networkError));
                if (isNetworkError) {
                    failureReason = currentJson.error || currentJson.data?.networkErrorReason || "云端接口网络抖动";
                    // 后端已把「确定性失败」（仓库关了 Issues / 仓库不存在 / 无权限）从
                    // networkError 里剥离，只留真正的传输层故障。但历史版本或第三方实现
                    // 仍可能把确定性文本塞进同一条链路，这里再兜一道：命中即放弃重试。
                    shouldRetry = !DETERMINISTIC_HINT_RE.test(String(failureReason));
                }
                else {
                    // 成功获取完整且无网络错误的数据
                    return { res: currentRes, json: currentJson };
                }
            }
        }
        catch (err) {
            if ((signal && signal.aborted) || err.name === "AbortError") {
                throw err;
            }
            failureReason = err.message || "网络连接中断或超时";
            shouldRetry = true;
        }
        // 判断是否已耗尽重试次数
        if (!shouldRetry || attempt > maxRetries) {
            if (currentRes) {
                return { res: currentRes, json: currentJson || {} };
            }
            throw new Error(failureReason || "网络请求失败");
        }
        // 计算阶梯退避等待时间：baseDelayMs * 2^(attempt - 1) + Jitter 自适应微扰
        var exponentialDelay = baseDelayMs * Math.pow(2, attempt - 1);
        var maxJitter = Math.min(200, Math.floor(exponentialDelay * 0.2));
        var jitter = Math.floor(Math.random() * (maxJitter + 1));
        var totalDelay = exponentialDelay + jitter;
        if (config.onRetry) {
            config.onRetry(attempt, totalDelay, failureReason);
        }
        // 可中断的睡眠等待
        await new Promise((resolve, reject) => {
            var timer = setTimeout(resolve, totalDelay);
            if (signal) {
                signal.addEventListener("abort", () => {
                    clearTimeout(timer);
                    reject(new Error("Aborted"));
                }, { once: true });
            }
        });
    }
}
export function parseGitStatText(statText) {
    if (!statText || typeof statText !== "string")
        return null;
    var lines = statText.split("\n");
    var files = [];
    var summary = null;
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line)
            continue;
        var summaryMatch = line.match(/(\d+)\s+files?\s+changed(?:,\s+(\d+)\s+insertions?\(\+\))?(?:,\s+(\d+)\s+deletions?\(-\))?/i);
        if (summaryMatch) {
            summary = {
                filesChanged: parseInt(summaryMatch[1], 10),
                insertions: parseInt(summaryMatch[2] || "0", 10),
                deletions: parseInt(summaryMatch[3] || "0", 10),
            };
            continue;
        }
        var pipeIdx = line.indexOf("|");
        if (pipeIdx > 0) {
            var left = line.slice(0, pipeIdx).trim();
            var right = line.slice(pipeIdx + 1).trim();
            if (left.startsWith('"') && left.endsWith('"') && left.length >= 2) {
                left = left.slice(1, -1);
            }
            if (/^Bin\b/i.test(right)) {
                files.push({ path: left, total: 0, additions: 0, deletions: 0, isBinary: true, rawRight: right });
            }
            else {
                var numMatch = right.match(/^(\d+)(.*)$/);
                if (numMatch) {
                    var total = parseInt(numMatch[1], 10);
                    var graph = numMatch[2].trim();
                    var plusCount = 0;
                    var minusCount = 0;
                    for (var j = 0; j < graph.length; j++) {
                        if (graph[j] === "+")
                            plusCount++;
                        else if (graph[j] === "-")
                            minusCount++;
                    }
                    var additions = 0;
                    var deletions = 0;
                    if (plusCount === 0 && minusCount === 0) {
                        additions = total;
                    }
                    else if (minusCount === 0) {
                        additions = total;
                        deletions = 0;
                    }
                    else if (plusCount === 0) {
                        additions = 0;
                        deletions = total;
                    }
                    else {
                        if (plusCount + minusCount === total) {
                            additions = plusCount;
                            deletions = minusCount;
                        }
                        else {
                            var addExact = Math.round((total * plusCount) / (plusCount + minusCount));
                            additions = addExact;
                            deletions = Math.max(0, total - addExact);
                        }
                    }
                    files.push({ path: left, total, additions, deletions, isBinary: false });
                }
            }
        }
    }
    if (files.length === 0 && !summary)
        return null;
    return { files, summary };
}
