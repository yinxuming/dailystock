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
        if (!metaEl) return;
        let src;
        if (day.__realtime) {
            // 实时直连：显示取数时刻，让用户一眼看出数据不是 GitHub 缓存
            const t = day.realtimeAt ? new Date(day.realtimeAt) : null;
            const hhmmss = t ? [t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':') : '--';
            // 部分数据的完整说明放 tooltip：可见文本过长会把 header-actions 内部挤成 3 行，顶部错乱
            src = '实时直连 ' + hhmmss + (day.partial ? '（仅三池）' : '');
            metaEl.title = day.partial ? '实时直连仅取到三池数据（无指数/板块/评分），完整数据请用 GitHub 缓存或实时采集' : '';
        } else {
            src = 'GitHub缓存 · 生成于 ' + (day.generatedAt || '--');
            metaEl.title = '';
        }
        metaEl.textContent = `数据日期 ${day.date} · ${src}`;
    }

    // ===== 初始化日期选择器 =====

    /**
     * 初始化日期下拉（可选项=summary可用交易日，倒序最新在前）
     * @param {string} [preferred] 优先选中的日期（URL date参数预置 > 默认最新）
     */
    /**
     * 实时模式下日期下拉需要补的交易日：GitHub 最后一个缓存日之后到今天（含），
     * 去掉周末；交易日历已加载时同时去掉节假日。这些日期切过去会走实时直连。
     * @param {string[]} dates summary 已有的交易日（升序）
     * @returns {Promise<string[]>} 需要补的日期（升序）
     */
    async function realtimeExtraDates(dates) {
        const today = StockAPI.todayStr();
        const last = dates.length ? dates[dates.length - 1] : null;
        if (last === today) return [];
        let isTradingDay = null;
        try {
            if (typeof TradingCalendar !== 'undefined' && TradingCalendar.isTradingDay) {
                await TradingCalendar.ensureHolidaysLoaded();
                isTradingDay = d => TradingCalendar.isTradingDay(d);
            }
        } catch (e) { /* 日历不可用则只按周末过滤 */ }
        return FupanRealtime.missingTradingDates(last, today, isTradingDay || undefined);
    }

    async function initDatePicker(preferred) {
        let dates = [];
        try {
            dates = await FupanData.getAvailableDates();
        } catch (e) {
            console.warn('summary 不可用:', e.message);
        }
        dates = dates.slice().sort();
        // TODO51：实时模式把 GitHub 缓存之后的交易日补进下拉（Actions 没额度期间也能选到最近的交易日）
        if (typeof FupanRealtime !== 'undefined' && FupanData.isRealtimeMode()) {
            (await realtimeExtraDates(dates)).forEach(d => { if (!dates.includes(d)) dates.push(d); });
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
            // 2. 重建日期下拉：保持用户当前选中的日期（选中它仍然有效时），否则取最新交易日
            const keep = currentDate || datePicker.value;
            const target = await initDatePicker(keep);
            if (target) await loadDate(target, true);  // force 强制重拉当日day缓存
            else showError('暂无可用的复盘日期');
        } catch (e) {
            showError('刷新失败: ' + e.message);
        }
    }

    /**
     * 本地日期格式化 YYYY-MM-DD（不用 toISOString，避免时区把本地日期错移一天）
     * @param {Date} d 日期对象
     * @returns {string} YYYY-MM-DD
     */
    function localDateStr(d) {
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
            + '-' + String(d.getDate()).padStart(2, '0');
    }

    /**
     * 最近一个"已定型"交易日（与后端 fetch.expected_trade_date 同口径，TODO63）
     * 当日为交易日且已过 15:00 → 当日；否则（周末/节假日/未收盘）向前追溯 1 个交易日。
     * @param {Date} now 当前时间
     * @param {(d: Date) => boolean} isTradeDay 交易日判定（已加载交易日历时含节假日）
     * @returns {string} YYYY-MM-DD
     */
    function latestSettledTradeDate(now, isTradeDay) {
        if (isTradeDay(now) && now.getHours() >= 15) return localDateStr(now);
        const cur = new Date(now.getTime());
        for (let i = 0; i < 10; i++) {
            cur.setDate(cur.getDate() - 1);
            if (isTradeDay(cur)) return localDateStr(cur);
        }
        return localDateStr(now);  // 极端兜底：日历异常时不返回空
    }

    /**
     * 手动采集前置判定（纯函数，供单测）：先判最近交易日缓存，再判当前日期
     * 与后端 TODO63 保持一致：缓存缺失（含无法确认）→ 触发补采；缓存存在且非交易日 → 提示无需采集。
     * @param {Date} now 当前时间
     * @param {(d: Date) => boolean} isTradeDay 交易日判定
     * @param {string[]|null} cachedDates GitHub 缓存中的交易日列表（null=无法确认）
     * @returns {{today:string, latest:string, cached:boolean, action:string}}
     *          action: backfill / nonTradeDay / beforeClose / verifyToday
     */
    function decideManualCollect(now, isTradeDay, cachedDates) {
        const today = localDateStr(now);
        const latest = latestSettledTradeDate(now, isTradeDay);
        const cached = !!(cachedDates && cachedDates.indexOf(latest) >= 0);
        if (!cached) return { today, latest, cached, action: 'backfill' };
        if (!isTradeDay(now)) return { today, latest, cached, action: 'nonTradeDay' };
        if (now.getHours() < 15) return { today, latest, cached, action: 'beforeClose' };
        return { today, latest, cached, action: 'verifyToday' };
    }

    /**
     * 手动触发私有仓库复盘采集工作流
     * 主流程：判定最近已定型交易日 → 无缓存先补采（不拦周末/未收盘）→
     *         有缓存才判非交易日/未收盘 → 当日完整性判断 → workflow_dispatch
     * PAT 获取/持久化/失效清除统一由 GhDispatch 处理（与竞价、营业部缓存等手动按钮共用）。
     */
    async function handleManualCollect() {
        // 1. 交易日判定：优先用交易日历（含节假日），不可用时降级按周末过滤
        let isTradeDay = d => { const wd = d.getDay(); return wd !== 0 && wd !== 6; };
        try {
            if (typeof TradingCalendar !== 'undefined' && TradingCalendar.ensureHolidaysLoaded) {
                await TradingCalendar.ensureHolidaysLoaded();
                isTradeDay = d => TradingCalendar.isTradingDay(d);
            }
        } catch (e) { /* 日历加载失败：降级周末过滤 */ }
        // 2. 取 GitHub 静态缓存的交易日列表（强制重拉，失败则用本机缓存；两者都失败=无法确认）
        let cachedDates = null;
        try {
            const summary = await FupanData.getSummary(true);
            cachedDates = (summary.days || []).map(d => d.date);
        } catch (e) {
            try {
                const summary = await FupanData.getSummary();
                cachedDates = (summary.days || []).map(d => d.date);
            } catch (e2) { cachedDates = null; }
        }
        const now = new Date();
        const decision = decideManualCollect(now, isTradeDay, cachedDates);

        // 3. 最近交易日无缓存（或无法确认）→ 先触发补采，不再被周末/未收盘提示拦住
        if (decision.action === 'backfill') {
            const label = decision.latest === decision.today ? '今日' : '最近交易日 ' + decision.latest;
            const res = await GhDispatch.trigger(COLLECT_WORKFLOW);
            if (res.ok) {
                alert(label + ' 无缓存或数据不完整，已触发补采工作流。\n约 5-10 分钟采集完成后，本页将自动刷新。');
                hardRefresh();
                return;
            }
            GhDispatch.notifyError(res, '可到私有仓库 GitHub Actions 页面手动运行 fupan-data 工作流。');
            return;
        }
        if (decision.action === 'nonTradeDay') {
            alert('今日为周末，非交易日，无需采集');
            return;
        }
        if (decision.action === 'beforeClose') {
            alert('当前未到 15:00 收盘，需收盘后复盘数据稳定方可采集');
            return;
        }
        // 4. 当日已收盘且有缓存：完整性判断（涨停池为空=未采集或异常）
        let complete = false;
        try {
            const day = await FupanData.getDay(decision.today);
            complete = !!(day && day.ztpool && day.ztpool.length);
        } catch (e) { complete = false; }
        if (complete) {
            alert('今日（' + decision.today + '）复盘数据已完整，无需重复采集。\n（定时工作流已自动跳过完整历史）');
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
     * 页面在后台不可见（document.hidden）时跳过，避免后台空耗代理请求；
     * 切回可见时由 visibilitychange 监听强制补刷 1 次（forceOnce）。
     */
    async function autoRefreshLive(forceOnce) {
        if (document.hidden) return;
        if (!FupanData.isRealtimeMode() || !currentDate || currentDate !== StockAPI.todayStr()) return;
        const page = document.getElementById('page-fupan');
        if (!page || !page.classList.contains('active')) return;
        if (typeof FupanRealtime === 'undefined' || !FupanRealtime.isTradingWindow()) return;
        if (loading) return;
        try {
            const day = await FupanData.collectRealtime(currentDate, forceOnce === true);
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

    // 页面后台不可见时 30s 轮询直接跳过（autoRefreshLive 首行守卫）；
    // 切回可见时补刷 1 次：当日盘中强制绕过间隔节流，历史日仍按节流/缓存逻辑处理
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') autoRefreshLive(true);
    });

    /**
     * 实时采集当前选中交易日的数据，并直接回写公开仓库缓存（TODO51.1.2）。
     * 主流程：直连同花顺接口取数并本机缓存 → 经确认后用 GitHub Contents API 提交
     *   stock/data/fupan/days/YYYYMMDD.json 与 summary.json 到公开仓库 → 触发 Pages 部署。
     * 全程不依赖 GitHub Actions 额度（取数走代理，提交走 PAT）。
     * 仅"数据已定型"才允许回写：当日需 15:00 收盘后；盘中只更新本机不回写。
     */
    async function handleLiveCollect() {
        const date = datePicker.value || currentDate || StockAPI.todayStr();
        const btn = document.getElementById('btnFpLiveCollect');
        const setBtn = (on) => {
            if (btn) { btn.disabled = on; btn.textContent = on ? '处理中...' : '实时采集'; }
        };
        const dow = new Date(date + 'T00:00:00').getDay();
        if (dow === 0 || dow === 6) {
            alert(date + ' 是周末，非交易日，无复盘数据。');
            return;
        }
        setBtn(true);
        hideError();
        try {
            const day = await FupanData.collectRealtime(date, true);
            if (!day || !Array.isArray(day.ztpool) || !day.ztpool.length) {
                alert('实时接口未取到 ' + date + ' 的涨停数据，可能是不含 ST 等的极端行情或非交易日（节假日），未回写缓存。');
                return;
            }
            await loadDate(date, true);
            // 数据定型才可回写：当日须 15:00 收盘后
            if (date === StockAPI.todayStr() && new Date().getHours() < 15) {
                alert('已实时采集 ' + date + ' 并缓存在本机（盘中数据仍在变化，未回写 GitHub 缓存）。\n'
                    + '收盘后（15:00）再点「实时采集」即可写入公开仓库缓存。');
                return;
            }
            const partial = !!day.partial;
            if (!confirm(
                '将把 ' + date + ' 的复盘数据写入公开仓库 ' + GhDispatch.PUBLIC_REPO + ' 并触发 Pages 部署？\n\n'
                + '· 涨停 ' + day.ztpool.length + ' 只 / 跌停 ' + day.dtpool.length + ' 只 / 炸板 ' + day.zbpool.length + ' 只\n'
                + (partial
                    ? '· 注意：该日 GitHub 无缓存，写入的只有三池数据（涨跌停池、同花顺概念/涨停原因、分时预览），'
                      + '大盘指数、板块轮动、评分预测为空。\n'
                      + '  如需完整数据，待 Actions 额度恢复后用「触发GitHub采集」重采该日。\n'
                    : '· 该日 GitHub 已有缓存，仅在原数据上补充同花顺字段。\n')
                + '· reason_info（AI 长文本）与分时数组不会写入，只在点击时实时拉取。')) {
                return;
            }
            // reason_info 为 AI 长文本、time_preview 体积大：均不进入 GitHub 缓存（TODO51.2.3）
            const payload = FupanRealtime.stripVolatile(day);
            const json = JSON.stringify(payload);
            const repo = GhDispatch.PUBLIC_REPO;
            const dayPath = 'stock/data/fupan/days/' + date.replace(/-/g, '') + '.json';
            const dayRes = await GhDispatch.commitFile(repo, dayPath, () => json,
                'data: sync fupan cache ' + date + ' (realtime direct)');
            if (!dayRes.ok) {
                GhDispatch.notifyError(dayRes, '可到 GitHub 仓库 ' + repo + ' 手动提交 ' + dayPath + '。');
                return;
            }
            // summary.json：并入/替换该日条目（口径与私有仓库 update_summary 一致），保持近 60 个交易日
            const entry = FupanData.buildSummaryEntry(payload);
            const sumRes = await GhDispatch.commitFile(repo, 'stock/data/fupan/summary.json', cur => {
                let sum = null;
                try { sum = cur ? JSON.parse(cur) : null; } catch (e) { sum = null; }
                const days = (sum && Array.isArray(sum.days) ? sum.days : []).filter(d => !d || d.date !== entry.date);
                days.push(entry);
                days.sort((a, b) => (a.date < b.date ? -1 : 1));
                return JSON.stringify({ generatedAt: FupanRealtime.nowStr(), days: days.slice(-60) });
            }, 'data: update fupan summary ' + date + ' (realtime direct)');
            if (!sumRes.ok) {
                GhDispatch.notifyError(sumRes, '当日数据已写入，但 summary.json 未更新（日期下拉可能缺该日）。');
                return;
            }
            FupanData.upsertSummaryEntry(entry);
            // 触发公开仓库 Pages 部署（失败不清 Token：那只是部署权限问题，提交是成功的）
            const dep = await GhDispatch.trigger('deploy.yml', {}, { repo: repo, keepToken: true });
            alert('已把 ' + date + ' 写入公开仓库缓存。\n'
                + (dep.ok
                    ? '已触发 Pages 部署，约 1~2 分钟后所有用户都能在 GitHub缓存 模式下看到该日。'
                    : '但 Pages 部署触发失败（' + (dep.message || ('HTTP ' + dep.status)) + '），'
                      + '请到公开仓库 Actions 手动运行 deploy.yml。'));
        } catch (e) {
            console.error('实时采集失败:', e);
            showError('实时采集失败: ' + e.message + '（请检查代理配置）');
        } finally {
            setBtn(false);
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

    return { onTabActivated, presetSub, presetDate, switchSub,
        // TODO63：手动采集前置判定纯函数（单测用，也可供其他入口复用）
        latestSettledTradeDate, decideManualCollect };
})();
