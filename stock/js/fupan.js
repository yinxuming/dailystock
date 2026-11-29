/**
 * 每日复盘控制器（Fupan）
 *
 * 职责：
 * 1. 四个子tab的状态管理与切换：大盘 / 板块轮动 / 涨跌停 / 评分预测
 * 2. 交易日选择（下拉，可选项来自summary可用日期列表）与数据联动刷新
 * 3. 懒加载：首次进入tab时才拉取数据（主应用main.js在switchTab时回调onTabActivated）
 * 4. 加载/错误状态管理
 *
 * 数据流：datePicker变更 → loadDate(date) → FupanData.getDay(date) → 当前子tab渲染
 * 模块分层：FupanData（数据）→ FupanRenderer（渲染）→ Fupan（控制）
 */
const Fupan = (function () {

    // 子tab标识与渲染函数映射（新增子tab在此扩展，控制器与渲染解耦）
    const SUB_TABS = {
        market: { title: '大盘', render: (el, day, date) => FupanRenderer.renderMarket(el, day, date) },
        sectors: { title: '板块轮动', render: (el, day, date) => FupanRenderer.renderSectors(el, day, date, getDate) },
        zt: { title: '涨跌停', render: (el, day, date) => FupanRenderer.renderZT(el, day, date) },
        score: { title: '评分预测', render: (el, day, date) => FupanRenderer.renderScore(el, day, date) }
    };

    // 子tab记忆持久化key
    const ACTIVE_SUB_KEY = 'fupan_active_sub';

    // 手动采集：私有仓库的 fupan 采集工作流（PAT 获取/失效处理统一在 GhDispatch，见 gh_dispatch.js）
    // TODO50：20:20 补采定时已停用，首采被守卫跳过/失败/当日数据不完整时由此按钮手动触发
    const COLLECT_WORKFLOW = 'fupan-data.yml';              // 采集工作流文件名

    // 运行状态
    let initialized = false;      // 事件是否已绑定
    let loaded = false;           // 数据是否已加载（懒加载标记）
    let loading = false;          // 加载中（防重入）
    let currentDate = null;       // 当前展示的交易日 YYYY-MM-DD
    let currentSub = 'market';    // 当前子tab
    let pendingDate = null;       // URL指定的预置日期（onTabActivated前由main.js设置）

    // DOM引用（init时缓存）
    let datePicker, loadingEl, loadingText, errorEl, errorText;

    // TODO51：实时直连自动刷新（仅实时模式 + 交易日盘中 + 当日数据 + 复盘页激活）
    let liveTimer = null;
    let lastLiveAt = 0;

    // ===== 状态提示 =====

    /**
     * 显示加载状态
     * @param {string} msg 提示文本
     */
    function showLoading(msg) {
        loadingText.textContent = msg || '正在加载复盘数据...';
        loadingEl.style.display = '';
        errorEl.style.display = 'none';
    }

    /** 隐藏加载状态 */
    function hideLoading() {
        loadingEl.style.display = 'none';
    }

    /**
     * 显示错误状态
     * @param {string} msg 错误文本
     */
    function showError(msg) {
        errorText.textContent = msg;
        errorEl.style.display = '';
        hideLoading();
    }

    /** 隐藏错误状态 */
    function hideError() {
        errorEl.style.display = 'none';
    }

    // ===== 数据加载与渲染 =====

    /**
     * 获取指定交易日数据（供渲染层多日回溯复用，含缓存）
     * @param {string} date 日期
     * @returns {Promise<Object>} 单日数据
     */
    function getDate(date) {
        return FupanData.getDay(date);
    }

    /**
     * 加载指定交易日数据并渲染当前子tab
     * 主流程：置加载态 → 取day数据 → 填充日期元信息 → 渲染当前子tab → 上报URL同步
     * @param {string} date 交易日 YYYY-MM-DD
     * @param {boolean} force 是否强制刷新（跳过缓存）
     */
    async function loadDate(date, force = false) {
        if (loading) return;
        loading = true;
        showLoading('正在加载 ' + date + ' 复盘数据...');
        try {
            const day = await FupanData.getDay(date, force);
            currentDate = date;
            renderSub(currentSub, day);
            updateMeta(day);
            hideLoading();
            // TODO12：日期变化上报（URL hash同步 ?date=xxx）
            reportSubChange(date);
        } catch (e) {
            console.error('复盘数据加载失败:', e);
            showError('复盘数据加载失败: ' + e.message + '（当日采集可能未完成，可稍后刷新重试）');
        } finally {
            loading = false;
        }
    }

    /**
     * 渲染指定子tab
     * @param {string} sub 子tab标识
     * @param {Object} day 单日数据
     */
    function renderSub(sub, day) {
        const conf = SUB_TABS[sub];
        if (!conf) return;
        // 面板由data属性定位（index.html中无id，与switchSub显隐控制同一属性）
        const panel = document.querySelector(`[data-fp-sub-panel="${sub}"]`);
        if (!panel) return;
        conf.render(panel, day, currentDate);
    }

    /**
     * 更新页面元信息（数据日期 + 生成时间）
     * @param {Object} day 单日数据
     */
    function updateMeta(day) {
        const metaEl = document.getElementById('fpMeta');
        if (metaEl) {
            metaEl.textContent = `数据日期 ${day.date} · 生成于 ${day.generatedAt || '--'}`;
        }
    }

    // ===== 初始化日期选择器 =====

    /**
     * 初始化日期下拉（可选项=summary可用交易日，倒序最新在前）
     * @param {string} [preferred] 优先选中的日期（URL date参数预置 > 默认最新）
     */
    async function initDatePicker(preferred) {
        let dates = [];
        try {
            dates = await FupanData.getAvailableDates();
        } catch (e) {
            console.warn('summary 不可用:', e.message);
        }
        // TODO51：GitHub 缓存完全缺失时，实时模式用今日兜底，允许点「实时采集」生成缓存
        if (FupanData.isRealtimeMode() && !dates.includes(StockAPI.todayStr())) {
            dates.push(StockAPI.todayStr());
            dates.sort();
        }
        if (!dates.length) {
            showError('暂无复盘数据：请等待私有仓库 fupan-data 工作流完成首次采集，或切换数据源为实时直连');
            return null;
        }
        // 倒序填充（最新在前）
        datePicker.innerHTML = dates.slice().reverse()
            .map(d => `<option value="${d}">${d.slice(5).replace('-', '/')}（${weekdayLabel(d)}）</option>`)
            .join('');
        const target = preferred && dates.includes(preferred) ? preferred : dates[dates.length - 1];
        datePicker.value = target;
        return target;
    }

    /**
     * 日期对应的中文星期
     * @param {string} dateStr YYYY-MM-DD
     * @returns {string} 如 周一
     */
    function weekdayLabel(dateStr) {
        const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
        return names[new Date(dateStr + 'T00:00:00').getDay()];
    }

    // ===== 子tab切换 =====

    /**
     * 上报子tab/日期变化（main.js监听后同步URL hash，TODO12）
     * @param {string|null} [date] 当前交易日（复盘页带date参数）
     */
    function reportSubChange(date) {
        document.dispatchEvent(new CustomEvent('dailystock:subchange', {
            detail: { page: 'fupan', sub: currentSub, date: date === undefined ? currentDate : date }
        }));
    }

    /**
     * 切换子tab
     * 主流程：按钮高亮 → 面板显隐 → 若已加载数据则重渲染该tab（面板innerHTML每次重建）→ 上报URL同步
     * @param {string} sub 子tab标识
     */
    function switchSub(sub) {
        if (!SUB_TABS[sub]) return;
        currentSub = sub;
        // 按钮高亮
        document.querySelectorAll('[data-fp-sub]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.fpSub === sub);
        });
        // 面板显隐
        document.querySelectorAll('[data-fp-sub-panel]').forEach(panel => {
            panel.style.display = panel.dataset.fpSubPanel === sub ? '' : 'none';
        });
        // 已有数据时渲染当前tab（首次进入页面时4个面板均空，由loadDate渲染）
        if (currentDate) {
            // 取缓存数据重渲染（loadDate已保证缓存存在，历史日不发网络请求）
            FupanData.getDay(currentDate)
                .then(day => renderSub(sub, day))
                .catch(() => { /* 数据异常时保持空面板 */ });
        }
        // 持久化子tab记忆
        try {
            localStorage.setItem(ACTIVE_SUB_KEY, sub);
        } catch (e) { /* 忽略 */ }
        // TODO12：上报子tab变化（URL hash同步 #/fupan/{sub}?date=...）
        reportSubChange();
    }

    // ===== 手动采集入口 =====

    /**
     * 强制整体刷新：重拉summary并重建日期下拉 → 加载最新交易日数据
     * 解决根因：当日缓存（summary/当日day）只在"当天时间戳"有效，
     * 手动采集当天新增的交易日不会让旧缓存自动失效，需此处强制重拉后才会出现新日期。
     */
    async function hardRefresh() {
        hideError();
        try {
            // 1. 强制重拉 summary（同时更新内存+当日缓存），新采集交易日才会进入下拉
            await FupanData.getSummary(true);
            // 2. 重建日期下拉，选中最新交易日
            await initDatePicker();
            const latest = await FupanData.getLatestDate();
            if (latest) await loadDate(latest, true);  // force 强制重拉当日day缓存
        } catch (e) {
            showError('刷新失败: ' + e.message);
        }
    }

    /**
     * 手动触发私有仓库复盘采集工作流
     * 主流程：交易日+收盘判断 → 当日数据完整性判断 → PAT校验 → workflow_dispatch
     * PAT 获取/持久化/失效清除统一由 GhDispatch 处理（与竞价、营业部缓存等手动按钮共用）。
     */
    async function handleManualCollect() {
        const now = new Date();
        const dow = now.getDay();
        if (dow === 0 || dow === 6) {
            alert('今日为周末，非交易日，无需采集');
            return;
        }
        if (now.getHours() < 15) {
            alert('当前未到 15:00 收盘，需收盘后复盘数据稳定方可采集');
            return;
        }
        const today = now.getFullYear() + '-' +
            String(now.getMonth() + 1).padStart(2, '0') + '-' +
            String(now.getDate()).padStart(2, '0');
        // 当日数据完整性判断（涨停池为空=未采集或异常）
        let complete = false;
        try {
            const day = await FupanData.getDay(today);
            complete = !!(day && day.ztpool && day.ztpool.length);
        } catch (e) { complete = false; }
        if (complete) {
            alert('今日（' + today + '）复盘数据已完整，无需重复采集。\n（定时工作流已自动跳过完整历史）');
            return;
        }
        // 触发 workflow_dispatch（PAT 获取/失效处理见 GhDispatch）
        const res = await GhDispatch.trigger(COLLECT_WORKFLOW);
        if (res.ok) {
            alert('已触发采集工作流。\n约 5-10 分钟采集完成后，本页将自动刷新以显示今日复盘数据。');
            // 立即重拉summary/日期下拉（届时新交易日才能选中）
            hardRefresh();
            return;
        }
        GhDispatch.notifyError(res, '可到私有仓库 GitHub Actions 页面手动运行 fupan-data 工作流。');
    }

    // ===== TODO51：实时直连 / 缓存回写 =====

    /**
     * 盘中自动刷新：按间隔调用实时取数（内部节流），数据变化时重渲染当前子tab。
     * 仅在实时模式 + 交易日盘中 + 当前展示日=今天 + 复盘页激活时执行，
     * 历史日/评分预测（依赖收盘数据）不在此刷新。
     */
    async function autoRefreshLive() {
        if (!FupanData.isRealtimeMode() || !currentDate || currentDate !== StockAPI.todayStr()) return;
        const page = document.getElementById('page-fupan');
        if (!page || !page.classList.contains('active')) return;
        if (typeof FupanRealtime === 'undefined' || !FupanRealtime.isTradingWindow()) return;
        if (loading) return;
        try {
            const day = await FupanData.collectRealtime(currentDate, false);
            if (!day || day.realtimeAt === lastLiveAt) return;  // 间隔内无新数据，不重渲染
            lastLiveAt = day.realtimeAt;
            renderSub(currentSub, day);
            updateMeta(day);
        } catch (e) {
            console.warn('实时自动刷新失败:', e.message);
        }
    }

    /** 启动/停止实时自动刷新定时器（30s 轮询，由 FupanData 内部按用户间隔节流） */
    function syncLiveTimer() {
        if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
        if (FupanData.isRealtimeMode()) {
            liveTimer = setInterval(autoRefreshLive, 30000);
        }
    }

    /**
     * 实时采集当前交易日数据并生成同步 Issue，协作者加标签后自动回写公开仓库缓存。
     * 适用于 GitHub 额度耗尽导致缓存缺失/过时的场景；无需 Actions 额度取数。
     */
    async function handleLiveCollect() {
        const date = datePicker.value || currentDate || StockAPI.todayStr();
        const btn = document.getElementById('btnFpLiveCollect');
        if (btn) { btn.disabled = true; btn.textContent = '采集中...'; }
        hideError();
        try {
            const day = await FupanData.collectRealtime(date, true);
            if (!day || !Array.isArray(day.ztpool) || !day.ztpool.length) {
                alert('实时接口未取到当日涨停数据，可能非交易日或该日期无数据，未生成同步请求。');
                return;
            }
            // reason_info 为 AI 长文本，不进入 GitHub 缓存（TODO51.2.3）
            const payload = FupanRealtime.stripVolatile(day);
            const body = '## 复盘缓存实时采集同步请求（TODO51）\n\n'
                + '由复盘页「实时采集」按钮直连同花顺接口生成，请协作者添加 `sync-fupan-cache` 标签自动回写公开仓库缓存。\n\n'
                + '```json\n' + JSON.stringify(payload) + '\n```\n';
            const url = 'https://github.com/yinxuming/dailystock/issues/new?'
                + 'title=' + encodeURIComponent('[复盘缓存同步] ' + day.date)
                + '&body=' + encodeURIComponent(body)
                + '&labels=' + encodeURIComponent('sync-fupan-cache');
            window.open(url, '_blank');
            alert('已实时采集 ' + day.date + ' 并缓存在本机。\n'
                + '已打开 GitHub Issue 页面：提交后由协作者添加 sync-fupan-cache 标签，'
                + '工作流将自动回写公开仓库缓存。');
            await loadDate(date, false);
        } catch (e) {
            console.error('实时采集失败:', e);
            showError('实时采集失败: ' + e.message + '（请检查代理配置）');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '实时采集'; }
        }
    }

    /**
     * 绑定页面事件（幂等，仅首次执行）
     */
    function bindEvents() {
        if (initialized) return;
        initialized = true;

        // DOM引用缓存
        datePicker = document.getElementById('fpDatePicker');
        loadingEl = document.getElementById('fpLoading');
        loadingText = document.getElementById('fpLoadingText');
        errorEl = document.getElementById('fpError');
        errorText = document.getElementById('fpErrorText');

        // 子tab切换
        document.querySelectorAll('[data-fp-sub]').forEach(btn => {
            btn.addEventListener('click', () => switchSub(btn.dataset.fpSub));
        });

        // 日期切换
        datePicker.addEventListener('change', () => {
            const val = datePicker.value;
            if (val) loadDate(val);
        });

        // 刷新按钮（强制刷新当日数据 + 重拉summary/日期下拉）
        document.getElementById('btnFpRefresh').addEventListener('click', () => {
            hardRefresh();
        });

        // 手动采集按钮（触发私有仓库采集工作流：收盘后当日数据不完整时）
        document.getElementById('btnFpCollect').addEventListener('click', () => {
            handleManualCollect();
        });

        // TODO51：数据源切换（记住选择）；实时采集 + 回写缓存 Issue
        const ds = document.getElementById('fpDataSource');
        if (ds) {
            ds.value = FupanData.getDataSource();
            ds.addEventListener('change', () => {
                FupanData.setDataSource(ds.value);
                syncLiveTimer();
                hardRefresh();
            });
        }
        const liveBtn = document.getElementById('btnFpLiveCollect');
        if (liveBtn) liveBtn.addEventListener('click', handleLiveCollect);

        // 重试按钮
        document.getElementById('btnFpRetry').addEventListener('click', () => {
            hideError();
            const target = datePicker.value || currentDate;
            if (target) loadDate(target, true);
        });
    }

    /**
     * tab激活入口（主应用main.js在switchTab('fupan')时回调）
     * 首次激活：绑定事件 → 初始化日期下拉 → 加载最新交易日；重复激活直接返回
     */
    function onTabActivated() {
        bindEvents();
        syncLiveTimer();
        if (loaded) return;
        loaded = true;

        // 恢复子tab记忆（默认大盘）
        let saved = 'market';
        try {
            saved = localStorage.getItem(ACTIVE_SUB_KEY) || 'market';
        } catch (e) { /* 忽略 */ }
        if (!SUB_TABS[saved]) saved = 'market';
        switchSub(saved);

        // 主流程：初始化日期下拉（URL预置日期优先）→ 加载对应交易日
        (async () => {
            try {
                const target = await initDatePicker(pendingDate);
                pendingDate = null;
                if (target) loadDate(target);
            } catch (e) {
                showError('复盘数据初始化失败: ' + e.message);
            }
        })();
    }

    /**
     * 外部URL参数直接指定子tab（?page=fupan&sub=zt 或 #/fupan/zt）
     * 在onTabActivated之前由main.js调用，激活时生效
     * @param {string} sub 子tab标识
     */
    function presetSub(sub) {
        if (SUB_TABS[sub]) {
            try { localStorage.setItem(ACTIVE_SUB_KEY, sub); } catch (e) { /* 忽略 */ }
        }
    }

    /**
     * 外部URL参数直接指定交易日（#/fupan/zt?date=2026-09-11）
     * 在onTabActivated之前由main.js调用，初始化日期下拉时生效
     * @param {string} date 交易日 YYYY-MM-DD
     */
    function presetDate(date) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
            pendingDate = date;
        }
    }

    return { onTabActivated, presetSub, presetDate, switchSub };
})();
