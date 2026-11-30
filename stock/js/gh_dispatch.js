/**
 * 私有仓库工作流手动触发（GhDispatch）
 *
 * 背景（TODO50，2026-11-25）：GitHub Actions 的 cron 定时任务排队延迟达数小时，免费额度按
 * 私有仓库运行分钟计。非时间敏感的采集由"每日多次定时兜底"改为"一次定时 + 手动触发"：
 *   - fupan-data.yml        20:20 补采定时已停用 → 复盘页「手动采集」
 *   - call-auction-data.yml 15:05 收盘补采定时已停用 → 集合竞价页「补采收盘」；
 *                            09:05 竞价定时常被延迟到 14:00 后而错过采样窗口 → 「采集竞价」
 *   - dept-cache.yml        每周定时已停用 → 设置-数据缓存「刷新营业部缓存」
 *
 * 能力：
 * 1. trigger(workflow, inputs)：POST workflow_dispatch 到私有仓库
 * 2. PAT 管理：静态页无法无凭据触发私有仓库 Actions，首次 prompt 填写 fine-grained PAT
 *    （仅授权该仓库 Actions 读写），localStorage 持久化（与复盘「手动采集」共用同一 Token），
 *    401/403/404 自动清除以便重填
 * 3. 声明式按钮：带 data-gh-dispatch="工作流文件名" 的元素自动绑定（事件委托，动态渲染的按钮
 *    同样生效），可选 data-gh-inputs='{"k":"v"}'（JSON 入参）、data-gh-tip（确认文案）、
 *    data-gh-ok（成功提示）
 * 4. commitFile（TODO51）：通过 GitHub Contents API 直接把文件提交到公开仓库
 *    yinxuming/dailystock（复盘实时采集后回写 stock/data/fupan/ 缓存），不消耗 Actions 额度。
 *    PAT 需同时授权两个仓库：Actions 读写（触发工作流）+ Contents 读写（回写缓存）。
 */
const GhDispatch = (function () {

    const REPO = 'yinxuming/dailystock_full';   // 私有仓库（采集工作流所在）
    const PUBLIC_REPO = 'yinxuming/dailystock'; // 公开仓库（复盘缓存回写 + Pages 部署）
    const REF = 'main';                          // dispatch / 提交分支
    const TOKEN_KEY = 'fupan_collect_token';     // localStorage Token 键（沿用复盘手动采集的键）

    function getToken() {
        try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
    }

    function clearToken() {
        try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* 忽略 */ }
    }

    /** 首次使用：prompt 填写 PAT 并持久化；取消返回空串 */
    function askToken() {
        const input = window.prompt(
            '未配置手动触发 Token。\n\n' +
            '静态页需凭 GitHub fine-grained PAT 才能触发工作流、回写公开仓库缓存。\n' +
            '请在 GitHub → Settings → Developer settings → Fine-grained tokens 创建：\n' +
            '· Repository access 勾选 ' + REPO + ' 与 ' + PUBLIC_REPO + '\n' +
            '· 权限：Actions: Read and write；Contents: Read and write\n\n' +
            '将该 Token 粘贴到此（仅存本机浏览器 localStorage，各手动按钮共用）：');
        if (!input) return '';
        const token = String(input).trim();
        try { localStorage.setItem(TOKEN_KEY, token); } catch (e) { /* 忽略 */ }
        return token;
    }

    /**
     * 取 Token（无则弹窗让用户填写）
     * @returns {Promise<{token:string}|{canceled:true}>}
     */
    async function ensureToken() {
        let token = getToken();
        if (!token) {
            token = askToken();
            if (!token) return { canceled: true };
        }
        return { token };
    }

    /**
     * 带 Token 的 GitHub API 请求 + 失败归一化
     * @param {string} token PAT
     * @param {string} url 完整 API 地址
     * @param {Object} [init] fetch init（method/body）
     * @param {{keepToken?: boolean, notFoundIsNull?: boolean}} [opts]
     *   keepToken=失败时不清 Token（如部署触发失败不应清掉有效的提交 Token）
     *   notFoundIsNull=404 视为"文件不存在"返回 null（Contents API 读文件用）
     * @returns {Promise<Object|null>} 解析后的 JSON；notFoundIsNull 时 404 返回 null
     * @throws {{status:number, message:string, tokenInvalid?:boolean}} 失败
     */
    async function apiCall(token, url, init, opts) {
        const o = opts || {};
        let resp;
        try {
            resp = await fetch(url, Object.assign({
                headers: {
                    'Accept': 'application/vnd.github+json',
                    'Authorization': 'Bearer ' + token,
                    'Content-Type': 'application/json'
                }
            }, init || {}));
        } catch (e) {
            throw { status: 0, message: e.message };
        }
        if (resp.ok) {
            try { return await resp.json(); } catch (e) { return {}; }
        }
        let text = '';
        try { text = await resp.text(); } catch (e) { /* 忽略 */ }
        if (resp.status === 404 && o.notFoundIsNull) return null;
        const tokenInvalid = resp.status === 401 || resp.status === 403 || resp.status === 404;
        if (tokenInvalid && !o.keepToken) clearToken();
        throw { status: resp.status, message: text, tokenInvalid };
    }

    /**
     * 触发工作流
     * @param {string} workflow - 工作流文件名（如 'dept-cache.yml'）
     * @param {Object} [inputs] - workflow_dispatch 入参
     * @param {{repo?: string, keepToken?: boolean}} [opts] repo=目标仓库（缺省私有仓库）；
     *   keepToken=失败不清 Token
     * @returns {Promise<{ok:boolean, canceled?:boolean, tokenInvalid?:boolean, status?:number, message?:string}>}
     *   canceled=用户取消填写 Token；tokenInvalid=Token 失效（已清除）
     */
    async function trigger(workflow, inputs, opts) {
        const t = await ensureToken();
        if (t.canceled) return { ok: false, canceled: true };
        try {
            await apiCall(t.token,
                'https://api.github.com/repos/' + ((opts && opts.repo) || REPO) + '/actions/workflows/' + workflow + '/dispatches', {
                    method: 'POST',
                    body: JSON.stringify(Object.assign({ ref: REF }, { inputs: inputs || {} }))
                }, { keepToken: !!(opts && opts.keepToken) });
            return { ok: true };
        } catch (e) {
            return { ok: false, tokenInvalid: e.tokenInvalid, status: e.status || undefined, message: e.message };
        }
    }

    /** UTF-8 文本 -> base64（GitHub Contents API 要求；TextEncoder 处理中文，不依赖已废弃的 unescape） */
    function b64encode(text) {
        const bytes = new TextEncoder().encode(String(text));
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    }

    /** base64 -> UTF-8 文本（兼容带换行的 content） */
    function b64decode(b64) {
        const bin = atob(String(b64 || '').replace(/\s+/g, ''));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    }

    /**
     * 通过 Contents API 把一个文件写入指定仓库的分支（TODO51：复盘缓存回写公开仓库，
     * 不依赖 GitHub Actions 额度，也不需要 Issue/标签审批）
     * @param {string} repo - 如 'yinxuming/dailystock'
     * @param {string} path - 仓库内路径，如 'stock/data/fupan/days/20261127.json'
     * @param {(currentText: string|null) => (string|null)} buildText - 接收文件当前内容（不存在为 null），
     *   返回新内容；返回 null 表示无需写入
     * @param {string} message - 提交说明
     * @param {string} [branch] - 分支，缺省 main
     * @returns {Promise<{ok:boolean, canceled?:boolean, tokenInvalid?:boolean, status?:number, message?:string, skipped?:boolean}>}
     */
    async function commitFile(repo, path, buildText, message, branch) {
        const t = await ensureToken();
        if (t.canceled) return { ok: false, canceled: true };
        const ref = branch || REF;
        const base = 'https://api.github.com/repos/' + repo + '/contents/' + path.replace(/^\/+/, '');
        try {
            let cur = null;
            try {
                cur = await apiCall(t.token, base + '?ref=' + encodeURIComponent(ref), { method: 'GET' },
                    { notFoundIsNull: true });
            } catch (e) {
                if (e.status === 404) cur = null;   // 文件不存在（或令牌对该仓库无读权限，交由写入阶段报权限错误）
                else throw e;
            }
            const curText = cur && cur.content ? b64decode(cur.content) : null;
            const next = buildText(curText);
            if (next === null || next === undefined) return { ok: true, skipped: true };
            if (curText === next) return { ok: true, skipped: true };
            await apiCall(t.token, base, {
                method: 'PUT',
                body: JSON.stringify({
                    message: message,
                    content: b64encode(next),
                    branch: ref,
                    sha: cur && cur.sha ? cur.sha : undefined
                })
            });
            return { ok: true };
        } catch (e) {
            return { ok: false, tokenInvalid: e.tokenInvalid, status: e.status || undefined, message: e.message };
        }
    }

    /**
     * 失败结果统一提示（成功与取消不弹窗，成功态由调用方处理）
     * @param {Object} res - trigger 返回值
     * @param {string} [fallbackTip] - 失败时附加的兜底操作提示
     */
    function notifyError(res, fallbackTip) {
        if (!res || res.ok || res.canceled) return;
        const tip = fallbackTip ? '\n' + fallbackTip : '';
        if (res.tokenInvalid) {
            alert('Token 无效或无权限（HTTP ' + res.status + '）：' + (res.message || '') +
                '\n已清除，请重新填写正确的 PAT。');
            return;
        }
        if (res.status) {
            alert('触发失败（HTTP ' + res.status + '）：' + (res.message || '') + tip);
            return;
        }
        alert('触发失败：' + (res.message || '') + tip);
    }

    /** 声明式按钮点击处理（事件委托，动态渲染的按钮同样生效） */
    async function onDelegatedClick(btn) {
        const workflow = btn.getAttribute('data-gh-dispatch');
        if (!workflow) return;
        let inputs = {};
        try {
            inputs = JSON.parse(btn.getAttribute('data-gh-inputs') || '{}') || {};
        } catch (e) { inputs = {}; }
        const tip = btn.getAttribute('data-gh-tip');
        if (tip && !confirm(tip)) return;
        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = '触发中...';
        try {
            const res = await trigger(workflow, inputs);
            if (res.ok) {
                alert(btn.getAttribute('data-gh-ok') || ('已触发工作流 ' + workflow));
            } else {
                notifyError(res, '可到私有仓库 GitHub Actions 页面手动运行 ' + workflow + '。');
            }
        } finally {
            btn.disabled = false;
            btn.textContent = original;
        }
    }

    function init() {
        document.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('[data-gh-dispatch]') : null;
            if (btn) onDelegatedClick(btn);
        });
    }
    init();

    return { trigger, notifyError, commitFile, PUBLIC_REPO };
})();
