/**
 * 每日复盘数据模块（FupanData）
 *
 * 职责：
 * 1. 拉取后端采集落盘的复盘JSON（GitHub Pages静态部署，同源fetch，无需代理）
 *    - data/fupan/summary.json       多日汇总（趋势图数据源）
 *    - data/fupan/days/YYYYMMDD.json 单日完整数据（四子tab数据源）
 * 2. 本地缓存缺失兜底：依次直连 GitHub Pages 路径(带 stock/ 前缀)→本地路径→线上镜像绝对地址
 *    （与页面同源可达，无需代理；实测主代理 vercel 在部分网络下 42s 超时不可达，故静态文件不走代理），
 *    全部失败才回退代理兜底。镜像基址可由 localStorage 'fupan_remote_base' 覆盖。
 * 2. 缓存策略：
 *    - 历史交易日数据（< 今天）：localStorage永久缓存（历史数据不变）
 *    - 当日数据：当日缓存（复用StockAPI.getDailyCache，当日CI更新后次日自动失效）
 *    - summary：当日缓存
 *    - 实时字段（分时预览/涨停原因/详情/涨停题材分类）：独立缓存，盘中实时请求，收盘后24小时有效，不写回GitHub
 * 3. 数据加工：可用交易日列表、趋势序列提取、数值格式化
 *
 * 数据结构（后端fupan模块落盘）：
 * - summary: {generatedAt, days:[{date, ztCount, dtCount, zbCount, sealRate, lbCount,
 *            maxLB, maxLBStock, upCount, downCount, totalAmount, avgChange, medianChange,
 *            promotionRate, yesterdayAvgChange, phase}]}
 * - day:    {date, generatedAt, market:{indices, activity, allA}, sectors:{industry, concept},
 *            ztpool, dtpool, zbpool, ladder, promotion, sentiment, scores, stats}
 */
const FupanData = (function () {

    // 本地数据文件基础路径（本地服务器根=stock_analysis 时有效；GitHub Pages 下用带 stock/ 前缀路径，见候选列表）
    const DATA_BASE = 'data/fupan/';
    const SUMMARY_URL = DATA_BASE + 'summary.json';

    // 线上 GitHub Pages 镜像基址（本地缓存缺失时的兜底数据源，同源直连可达）
    // 本地调试时 fupan 缓存往往滞后（如仅到 2026-09-10），而线上镜像每日更新；
    // 本地 404 时自动回退到此地址拉取，避免集合竞价/复盘因缺缓存而"没数据"。
    // 可由 localStorage 键 'fupan_remote_base' 覆盖（便于切换镜像或私有部署）。
    function remoteBase() {
        try {
            const v = localStorage.getItem('fupan_remote_base');
            if (v) return v.replace(/\/+$/, '') + '/';
        } catch (e) { /* 忽略 */ }
        return 'https://yinxuming.github.io/dailystock/stock/data/fupan/';
    }

    // 缓存key
    const SUMMARY_CACHE_KEY = 'fupan_summary';
    const DAY_CACHE_PREFIX = 'fupan_day_'; // + YYYYMMDD

    // TODO51：数据源选择（github=静态缓存 / realtime=同花顺实时直连）与刷新间隔（分钟）
    const DATA_SOURCE_KEY = 'fupan_data_source';
    const REALTIME_INTERVAL_KEY = 'fupan_realtime_interval';
    const REALTIME_LAST_PREFIX = 'fupan_realtime_last_'; // + YYYYMMDD，节流用
    const VOLATILE_CACHE_PREFIX = 'fupan_volatile_';     // + YYYYMMDD，实时增强字段独立缓存
    const VOLATILE_TTL_MS = 24 * 60 * 60 * 1000;         // 已收盘后实时字段缓存24小时
    const DEFAULT_SOURCE = 'github';
    const DEFAULT_REALTIME_INTERVAL = 3;

    // 内存缓存（会话内避免重复解析大JSON）
    let summaryCache = null;          // summary对象
    let dayCache = new Map();         // dateStr -> day对象（内存）
    let inFlight = new Map();         // dateStr -> Promise（去重并发请求）
    let realtimeDayCache = new Map(); // dateStr -> 实时day（会话内，配合间隔节流）
    let volatileDayCache = new Map(); // compact -> {savedAt, pools}，实时增强字段缓存
    let volatileInFlight = new Map(); // compact -> Promise，实时增强请求去重

    // ===== 内部工具 =====

    /**
     * 日期格式转换：YYYY-MM-DD -> YYYYMMDD
     * @param {string} dateStr 日期字符串（YYYY-MM-DD）
     * @returns {string} 紧凑日期（YYYYMMDD）
     */
    function toCompact(dateStr) {
        return String(dateStr).replace(/-/g, '');
    }

    /**
     * 判断日期字符串是否早于今天（历史交易日）
     * @param {string} dateStr YYYY-MM-DD
     * @returns {boolean} true=历史日期
     */
    function isHistoryDate(dateStr) {
        return dateStr < StockAPI.todayStr();
    }

    /**
     * fetch JSON（带超时）
     * @param {string} url 请求地址
     * @param {number} timeout 超时ms
     * @returns {Promise<Object>} 解析后的JSON
     */
    async function fetchJson(url, timeout = 15000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        try {
            const resp = await fetch(url, { signal: controller.signal, cache: 'no-cache' });
            if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + url);
            return await resp.json();
        } finally {
            clearTimeout(timer);
        }
    }

    // ===== TODO51：数据源与实时直连 =====

    /** 当前数据源：github（默认，静态缓存） / realtime（同花顺实时直连） */
    function getDataSource() {
        const v = getSetting(DATA_SOURCE_KEY, DEFAULT_SOURCE);
        return v === 'realtime' ? 'realtime' : 'github';
    }

    /**
     * 切换数据源（记住选择）：切到 realtime 时清空实时节流状态确保立即取数
     * @param {'github'|'realtime'} v
     */
    function setDataSource(v) {
        const mode = v === 'realtime' ? 'realtime' : 'github';
        setSetting(DATA_SOURCE_KEY, mode);
        realtimeDayCache.clear();
        try { localStorage.removeItem(REALTIME_LAST_PREFIX + toCompact(StockAPI.todayStr())); } catch (e) { /* 忽略 */ }
    }

    /** 实时刷新间隔（分钟，1~30） */
    function getRealtimeInterval() {
        const n = Number(getSetting(REALTIME_INTERVAL_KEY, DEFAULT_REALTIME_INTERVAL));
        return Number.isFinite(n) ? Math.max(1, Math.min(30, n)) : DEFAULT_REALTIME_INTERVAL;
    }

    function setRealtimeInterval(minutes) {
        const n = Number(minutes);
        const v = Number.isFinite(n) ? Math.max(1, Math.min(30, Math.round(n))) : DEFAULT_REALTIME_INTERVAL;
        setSetting(REALTIME_INTERVAL_KEY, v);
        return v;
    }

    /** 是否处于实时直连模式（盘中才真正刷新，见 getDay） */
    function isRealtimeMode() {
        return getDataSource() === 'realtime';
    }

    /** 实时结果是否仍在上次刷新间隔内（避免频繁请求） */
    function realtimeFresh(compact) {
        const cached = realtimeDayCache.get(compact);
        if (!cached) return null;
        let last = 0;
        try { last = Number(localStorage.getItem(REALTIME_LAST_PREFIX + compact)) || 0; } catch (e) { /* 忽略 */ }
        if (Date.now() - last < getRealtimeInterval() * 60 * 1000) return cached;
        return null;
    }

    /** 落盘实时结果 + 时间戳（当日缓存，跨天自动失效） */
    function saveRealtime(compact, day) {
        realtimeDayCache.set(compact, day);
        StockAPI.setDailyCache(DAY_CACHE_PREFIX + compact, day);
        try { localStorage.setItem(REALTIME_LAST_PREFIX + compact, String(Date.now())); } catch (e) { /* 忽略 */ }
    }

    /**
     * 单日数据落盘：历史日永久缓存（localStorage），当日走当日缓存
     * @param {string} dateStr YYYY-MM-DD
     * @param {Object} data 单日数据
     */
    function persistDay(dateStr, data) {
        const compact = toCompact(dateStr);
        if (dateStr < StockAPI.todayStr()) {
            try {
                localStorage.setItem(DAY_CACHE_PREFIX + compact, JSON.stringify(data));
            } catch (e) {
                // 存储满时清理全部复盘日缓存后重试一次
                cleanAllDayCache();
                try { localStorage.setItem(DAY_CACHE_PREFIX + compact, JSON.stringify(data)); } catch (e2) { /* 放弃落盘，仅内存缓存 */ }
            }
        } else {
            StockAPI.setDailyCache(DAY_CACHE_PREFIX + compact, data);
        }
    }

    /** 本机已有的单日缓存（内存 → 历史日永久缓存 → 当日缓存），无则 null */
    function cachedDay(dateStr) {
        if (dayCache.has(dateStr)) return dayCache.get(dateStr);
        const compact = toCompact(dateStr);
        try {
            if (dateStr < StockAPI.todayStr()) {
                const raw = localStorage.getItem(DAY_CACHE_PREFIX + compact);
                return raw ? JSON.parse(raw) : null;
            }
            return StockAPI.getDailyCache(DAY_CACHE_PREFIX + compact) || null;
        } catch (e) { return null; }
    }

    /**
     * 该日是否确定不在 GitHub 缓存里（summary 已加载且 days 不含该日）
     * summary 未加载时返回 false（未知，按原流程先试静态文件）
     */
    function isMissingOnGithub(dateStr) {
        return !!(summaryCache && Array.isArray(summaryCache.days)
            && !summaryCache.days.some(d => d.date === dateStr));
    }

    /** 生成 summary 单日条目（口径与私有仓库 update_summary 一致） */
    function buildSummaryEntry(day) {
        return FupanRealtime.buildSummaryEntry(day);
    }

    /**
     * 把单日条目并入本机 summary 缓存（回写公开仓库后，Pages 部署完成前也能在日期下拉看到）
     * @param {Object} entry buildSummaryEntry 的返回值
     */
    function upsertSummaryEntry(entry) {
        if (!entry || !entry.date) return;
        if (!summaryCache || !Array.isArray(summaryCache.days)) {
            summaryCache = { generatedAt: FupanRealtime.nowStr(), days: [] };
        }
        const days = summaryCache.days.filter(d => d.date !== entry.date);
        days.push(entry);
        days.sort((a, b) => (a.date < b.date ? -1 : 1));
        summaryCache = { generatedAt: FupanRealtime.nowStr(), days };
        StockAPI.setDailyCache(SUMMARY_CACHE_KEY, summaryCache);
    }

    /**
     * 实时拉取指定交易日数据：同花顺 4 接口 + 当日大盘快照 → 与 GitHub 缓存合并 → 本机缓存
     * - 当日：三池/涨跌家数/指数按间隔节流刷新（盘中会变化）
     * - 历史日：收盘后数据已定型，本机永久缓存，命中后不再请求
     * 不改动 GitHub 缓存（回写由 Fupan 的「实时采集」流程完成）。
     * @param {string} dateStr YYYY-MM-DD
     * @param {boolean} [force=true] 忽略刷新节流
     * @param {{noBase?: boolean}} [opts] noBase=已知 GitHub 无该日缓存，跳过静态文件探测
     */
    async function collectRealtime(dateStr, force = true, opts = {}) {
        const compact = toCompact(dateStr);
        const history = dateStr < StockAPI.todayStr();
        if (!force) {
            const fresh = realtimeFresh(compact);
            if (fresh) { dayCache.set(dateStr, fresh); return fresh; }
            if (history) {
                const cached = cachedDay(dateStr);
                if (cached) { dayCache.set(dateStr, cached); return cached; }
            }
        }
        const inKey = 'rt:' + compact;
        if (inFlight.has(inKey)) return inFlight.get(inKey);
        const task = (async () => {
            // 基准数据：调用方显式传入 > 本机已有 day（保留评分/龙虎榜/行业等不可实时刷新的字段）
            let base = (opts && opts.base) || cachedDay(dateStr) || null;
            if (!base && !(opts && opts.noBase)) {
                try { base = await loadStaticDay(dateStr); } catch (e) { base = null; }
            }
            const day = await FupanRealtime.fetchRealtimeDay(
                compact, base, (url) => StockAPI.request(url),
                Object.assign({}, opts, { market: !history, enrichOnly: !!(opts && opts.enrichOnly) }),
                typeof StockAPI.requestText === 'function' ? (url) => StockAPI.requestText(url) : null);
            dayCache.set(dateStr, day);
            if (history) persistDay(dateStr, day);
            else saveRealtime(compact, day);
            return day;
        })();
        inFlight.set(inKey, task);
        try { return await task; } finally { inFlight.delete(inKey); }
    }

    // 同花顺字段增强失败过的日期（会话内不再重试，避免反复打接口）
    const enrichFailed = new Set();

    /** 深拷贝 day（实时增强不污染传入的 GitHub 缓存对象） */
    function cloneDay(obj) {
        return JSON.parse(JSON.stringify(obj || {}));
    }

    /** 北京时间 Date（UTC+8 显式换算，避免本地时区影响） */
    function bjDate(ts) {
        return new Date((ts ?? Date.now()) + 8 * 3600 * 1000);
    }

    /** 北京今天 YYYYMMDD */
    function bjToday() {
        return bjDate().toISOString().slice(0, 10).replace(/-/g, '');
    }

    /**
     * TODO69：board_group_data 是否已定型，允许进入实时字段缓存。
     * 当天16点前同花顺接口可能仍返回上一交易日数据，不能落盘。
     */
    function boardGroupCacheSettled(compact, savedAt) {
        if (!compact) return false;
        const today = bjToday();
        if (compact !== today) return compact < today;
        return bjDate(savedAt).getUTCHours() >= 16;
    }

    /**
     * 是否盘中：仅今天 + 交易时段按实时处理；其余时段按已收盘处理。
     * @param {string} dateStr YYYY-MM-DD
     * @returns {boolean}
     */
    function isIntraday(dateStr) {
        return dateStr === StockAPI.todayStr()
            && typeof FupanRealtime !== 'undefined'
            && typeof FupanRealtime.isTradingWindow === 'function'
            && FupanRealtime.isTradingWindow();
    }

    /**
     * 读取实时字段缓存（内存 → localStorage）。
     * @param {string} compact YYYYMMDD
     * @returns {{savedAt:number, pools:Object}|null}
     */
    function volatileCached(compact) {
        if (volatileDayCache.has(compact)) return volatileDayCache.get(compact);
        try {
            const raw = localStorage.getItem(VOLATILE_CACHE_PREFIX + compact);
            if (!raw) return null;
            const payload = JSON.parse(raw);
            if (!payload || !Number.isFinite(payload.savedAt) || !payload.pools) return null;
            // TODO69：同一天16点前的题材分类可能是前一天数据，读取缓存时先剥掉
            if (!boardGroupCacheSettled(compact, payload.savedAt)) payload.boardGroups = [];
            volatileDayCache.set(compact, payload);
            return payload;
        } catch (e) { return null; }
    }

    /**
     * 实时字段缓存是否仍在24小时有效期内（时间倒流视为失效）。
     * @param {Object} payload volatileCached 的结果
     * @returns {boolean}
     */
    function isVolatileFresh(payload) {
        if (!payload || !Number.isFinite(payload.savedAt)) return false;
        const age = Date.now() - payload.savedAt;
        return age >= 0 && age < VOLATILE_TTL_MS;
    }

    /**
     * 从一个池中提取需要实时请求、且不进入 GitHub 缓存的字段。
     * @param {Array} list 池数组
     * @returns {Array} 精简后的逐股字段
     */
    function pickVolatileRows(list) {
        return (Array.isArray(list) ? list : [])
            .filter(s => s && s.code && (s.timePreview || s.reasonInfo || s.reasonType || s.thsBoardGroupNames))
            .map(s => ({
                code: String(s.code),
                timePreview: s.timePreview || null,
                reasonType: s.reasonType || '',
                reasonInfo: s.reasonInfo || '',
                sealRateYear: s.sealRateYear ?? null,
                thsConcepts: Array.isArray(s.thsConcepts) ? s.thsConcepts : [],
                thsBoardGroupNames: Array.isArray(s.thsBoardGroupNames) ? s.thsBoardGroupNames : []
            }));
    }

    /**
     * 把缓存的实时字段按代码回填到 day，不覆盖三池/统计/评分。
     * @param {Object} day 目标 day
     * @param {Object} payload volatileCached 的结果
     * @returns {Object} 回填后的新 day
     */
    function applyVolatile(day, payload) {
        const out = cloneDay(day);
        const pools = (payload && payload.pools) || {};
        const apply = (list, rows) => {
            const map = new Map((rows || []).map(r => [String(r.code), r]));
            (Array.isArray(list) ? list : []).forEach(s => {
                if (!s || !s.code) return;
                const v = map.get(String(s.code));
                if (!v) return;
                if (v.timePreview) s.timePreview = v.timePreview;
                if (v.reasonType) s.reasonType = v.reasonType;
                if (v.reasonInfo) s.reasonInfo = v.reasonInfo;
                if (v.sealRateYear !== null && v.sealRateYear !== undefined) s.sealRateYear = v.sealRateYear;
                if (v.thsConcepts && v.thsConcepts.length) s.thsConcepts = v.thsConcepts;
                if (v.thsBoardGroupNames && v.thsBoardGroupNames.length) s.thsBoardGroupNames = v.thsBoardGroupNames;
            });
        };
        apply(out.ztpool, pools.zt);
        apply(out.dtpool, pools.dt);
        apply(out.zbpool, pools.zb);
        if (payload && Array.isArray(payload.boardGroups) && payload.boardGroups.length) {
            out.thsBoardGroupData = cloneDay(payload.boardGroups);
        }
        out.thsEnriched = true;
        out.realtimeAt = payload.savedAt;
        return out;
    }

    /**
     * 保存整天实时增强结果（仅逐股实时字段，不落 GitHub 缓存）。
     * @param {string} compact YYYYMMDD
     * @param {Object} day 已增强的 day
     * @returns {Object} 回填后的 day
     */
    function saveVolatile(compact, day) {
        // TODO69：同一天16点前不缓存题材分类，防止接口返回的前一天数据污染缓存
        const settled = boardGroupCacheSettled(compact);
        const payload = {
            savedAt: Date.now(),
            boardGroups: settled && Array.isArray(day && day.thsBoardGroupData)
                ? cloneDay(day.thsBoardGroupData) : [],
            pools: {
                zt: pickVolatileRows(day && day.ztpool),
                dt: pickVolatileRows(day && day.dtpool),
                zb: pickVolatileRows(day && day.zbpool)
            }
        };
        const any = payload.pools.zt.length || payload.pools.dt.length || payload.pools.zb.length || payload.boardGroups.length;
        if (!any) return day;
        volatileDayCache.set(compact, payload);
        try {
            localStorage.setItem(VOLATILE_CACHE_PREFIX + compact, JSON.stringify(payload));
        } catch (e) { /* 存储满时仅保留内存缓存 */ }
        return applyVolatile(day, payload);
    }

    /**
     * 把单只股票详情并入实时字段缓存（详情弹窗按需取数后复用）。
     * @param {string} compact YYYYMMDD
     * @param {string} code 股票代码
     * @param {Object} detail 详情字段
     */
    function saveVolatileDetail(compact, code, detail) {
        const payload = volatileCached(compact) || { savedAt: Date.now(), pools: { zt: [], dt: [], zb: [] } };
        if (!payload.pools || !Array.isArray(payload.pools.zt)) payload.pools = { zt: [], dt: [], zb: [] };
        let row = payload.pools.zt.find(r => String(r.code) === String(code));
        if (!row) {
            row = { code: String(code), timePreview: null, reasonType: '', reasonInfo: '', sealRateYear: null, thsConcepts: [], thsBoardGroupNames: [] };
            payload.pools.zt.push(row);
        }
        if (detail.timePreview) row.timePreview = detail.timePreview;
        if (detail.reasonType) row.reasonType = detail.reasonType;
        if (detail.reasonInfo) row.reasonInfo = detail.reasonInfo;
        if (detail.sealRateYear !== null && detail.sealRateYear !== undefined) row.sealRateYear = detail.sealRateYear;
        payload.savedAt = Date.now();
        volatileDayCache.set(compact, payload);
        try {
            localStorage.setItem(VOLATILE_CACHE_PREFIX + compact, JSON.stringify(payload));
        } catch (e) { /* 存储满时仅保留内存缓存 */ }
    }

    /**
     * 统一实时字段增强入口：github 缓存模式与 realtime 模式都会调用。
     * 盘中每次实时请求；已收盘后命中24小时缓存，过期再请求。
     * 只补同花顺字段（概念/涨停原因/近一年封板率/分时预览/涨停题材分类），不替换三池、统计、评分。
     * @param {string} dateStr YYYY-MM-DD
     * @param {Object} data 基准 day
     * @param {{force?: boolean}} [opts] force=true 跳过缓存强制实时请求
     * @returns {Promise<Object>} 增强后的 day；失败时原样返回
     */
    async function enrichVolatileIfNeeded(dateStr, data, opts = {}) {
        if (!data) return data;
        const compact = toCompact(dateStr);
        const force = !!(opts && opts.force);
        const intraday = isIntraday(dateStr);

        // 收盘后先查24小时缓存：即使该日题材分类为空也复用，避免空结果反复请求
        if (!intraday && !force) {
            const cached = volatileCached(compact);
            if (isVolatileFresh(cached)) return applyVolatile(data, cached);
        }
        const zt = Array.isArray(data.ztpool) ? data.ztpool : [];
        const hasBoard = Array.isArray(data.thsBoardGroupData) && data.thsBoardGroupData.length > 0
            && zt.some(s => Array.isArray(s.thsBoardGroupNames) && s.thsBoardGroupNames.length > 0);
        const needEnrich = !hasBoard || zt.some(s => !s.timePreview || !s.reasonInfo || !s.reasonType);
        if (!needEnrich && !force) return data;
        if (enrichFailed.has(dateStr) && !force) return data;

        const key = 'volatile:' + compact;
        if (volatileInFlight.has(key)) return volatileInFlight.get(key);
        const task = (async () => {
            try {
                const enhanced = await collectRealtime(dateStr, true, { base: data, noBase: true, enrichOnly: true });
                return saveVolatile(compact, enhanced);
            } catch (e) {
                enrichFailed.add(dateStr);
                console.warn('实时字段增强失败，按缓存原样展示:', dateStr, e.message);
                return data;
            }
        })();
        volatileInFlight.set(key, task);
        try { return await task; } finally { volatileInFlight.delete(key); }
    }

    /** 兼容旧调用名：统一走实时字段增强入口 */
    async function enrichIfNeeded(dateStr, data) {
        return enrichVolatileIfNeeded(dateStr, data);
    }

    /** 清除实时节流与实时字段缓存，下次强制重拉（手动刷新按钮用） */
    function clearRealtimeThrottle(dateStr) {
        const compact = toCompact(dateStr);
        realtimeDayCache.delete(compact);
        volatileDayCache.delete(compact);
        volatileInFlight.delete('volatile:' + compact);
        enrichFailed.delete(dateStr);
        try {
            localStorage.removeItem(REALTIME_LAST_PREFIX + compact);
            localStorage.removeItem(VOLATILE_CACHE_PREFIX + compact);
        } catch (e) { /* 忽略 */ }
    }

    /**
     * 按需拉取单只股票的实时详情（分时预览/涨停原因），用于缓存模式下的弹窗。
     * 已收盘后复用24小时内的实时字段缓存；盘中按实时请求。
     * @param {string} dateStr YYYY-MM-DD
     * @param {string} code 股票代码
     * @returns {Promise<Object>} 详情字段
     */
    async function getStockDetail(dateStr, code) {
        const compact = toCompact(dateStr);
        const day = dayCache.get(dateStr);
        const stock = day && (day.ztpool || []).find(s => String(s.code) === String(code));
        const knownType = (stock && stock.reasonType) || '';
        // 空字符串 reasonInfo 不代表"已取过"：同花顺最强风口可能没返回，需要重试
        if (stock && stock.timePreview && stock.reasonInfo) {
            return { timePreview: stock.timePreview, reasonType: stock.reasonType, reasonInfo: stock.reasonInfo, sealRateYear: stock.sealRateYear };
        }

        if (!isIntraday(dateStr)) {
            const payload = volatileCached(compact);
            if (isVolatileFresh(payload)) {
                let found = null;
                ['zt', 'dt', 'zb'].some(k => {
                    const rows = (payload.pools && payload.pools[k]) || [];
                    const hit = rows.find(r => String(r.code) === String(code));
                    if (hit) { found = hit; return true; }
                    return false;
                });
                if (found) {
                    const detail = {
                        timePreview: found.timePreview || null,
                        reasonType: found.reasonType || knownType || '',
                        reasonInfo: found.reasonInfo || '',
                        sealRateYear: found.sealRateYear ?? null
                    };
                    if (stock) Object.assign(stock, detail);
                    return detail;
                }
            }
        }

        const detail = await FupanRealtime.fetchStockDetail(code, compact, (url) => StockAPI.request(url));
        if (!detail.reasonType && knownType) detail.reasonType = knownType;
        if (stock) Object.assign(stock, detail);
        saveVolatileDetail(compact, code, detail);
        return detail;
    }

    // ===== 数据获取 =====

    /**
     * 仅从静态 JSON（GitHub Pages/本地）获取单日数据，不走实时直连
     * @param {string} dateStr YYYY-MM-DD
     */
    async function loadStaticDay(dateStr) {
        let data = null;
        const ymd = toCompact(dateStr);
        const candidates = [
            'stock/data/fupan/days/' + ymd + '.json',
            DATA_BASE + 'days/' + ymd + '.json',
            remoteBase() + 'days/' + ymd + '.json'
        ];
        for (const url of candidates) {
            try {
                data = await fetchJson(url);
                break;
            } catch (e) { /* 尝试下一个路径 */ }
        }
        if (!data) {
            console.warn('复盘缓存直连均失败，回退代理:', dateStr);
            data = await StockAPI.request(remoteBase() + 'days/' + ymd + '.json');
        }
        if (!data || !data.date) throw new Error('复盘数据格式异常: ' + dateStr);
        return data;
    }

    /**
     * 获取多日汇总数据（当日缓存，趋势图数据源）
     * @param {boolean} force 是否跳过缓存强制刷新
     * @returns {Promise<Object>} summary对象 {generatedAt, days[]}
     */
    async function getSummary(force = false) {
        if (!force && summaryCache) return summaryCache;
        if (!force) {
            const cached = StockAPI.getDailyCache(SUMMARY_CACHE_KEY);
            if (cached && cached.days && cached.days.length > 0) {
                summaryCache = cached;
                return cached;
            }
        }
        let data = null;
        // 静态 JSON 同源可达：依次直连 GitHub Pages 路径→本地路径→线上镜像绝对地址
        for (const url of ['stock/data/fupan/summary.json', SUMMARY_URL, remoteBase() + 'summary.json']) {
            try {
                data = await fetchJson(url);
                break;
            } catch (e) { /* 尝试下一个路径 */ }
        }
        if (!data) {
            // 兜底：代理（特殊网络环境）
            console.warn('summary 直连均失败，回退代理');
            data = await StockAPI.request(remoteBase() + 'summary.json');
        }
        if (!data || !Array.isArray(data.days)) throw new Error('summary数据格式异常');
        summaryCache = data;
        StockAPI.setDailyCache(SUMMARY_CACHE_KEY, data);
        return data;
    }

    /**
     * 获取指定交易日完整数据（历史永久缓存 / 当日当日缓存）
     * @param {string} dateStr 日期 YYYY-MM-DD
     * @param {boolean} force 是否跳过缓存强制刷新
     * @returns {Promise<Object>} 单日复盘数据
     */
    async function getDay(dateStr, force = false) {
        const compact = toCompact(dateStr);
        const rt = typeof FupanRealtime !== 'undefined' && isRealtimeMode();

        // TODO51：实时模式 + 交易日盘中 + 今天 → 实时刷新（按间隔节流；失败回落静态缓存）
        const liveNow = rt && dateStr === StockAPI.todayStr() && FupanRealtime.isTradingWindow();
        if (liveNow) {
            try {
                return await collectRealtime(dateStr, force);
            } catch (e) {
                console.warn('实时直连失败，回落 GitHub 缓存:', e.message);
            }
        }

        // 实时模式 + 该日确定不在 GitHub 缓存（如 Actions 额度耗尽期间的交易日）：
        // 直接走实时直连（同花顺接口支持历史日期），历史日结果永久本机缓存，不再请求
        if (rt && !liveNow && isMissingOnGithub(dateStr)) {
            try {
                return await collectRealtime(dateStr, force, { noBase: true });
            } catch (e) {
                console.warn('实时直连失败:', e.message);
                throw new Error(dateStr + ' 无 GitHub 缓存，实时直连也失败（' + e.message + '）。请检查代理配置后刷新');
            }
        }

        // 本机缓存（内存 / 历史日永久缓存 / 当日缓存）
        if (!force) {
            const cached = cachedDay(dateStr);
            if (cached) {
                dayCache.set(dateStr, cached);
                return await enrichVolatileIfNeeded(dateStr, cached, { force });
            }
        }

        // 去重并发：同一天数据正在请求中时复用同一Promise
        if (inFlight.has(dateStr)) return inFlight.get(dateStr);

        const task = (async () => {
            try {
                let data = null;
                try {
                    data = await loadStaticDay(dateStr);
                } catch (e) {
                    // 实时模式：GitHub 没有该日缓存 → 用实时直连兜底（收盘后数据同样完整可缓存）
                    if (!rt) throw e;
                    data = await collectRealtime(dateStr, true, { noBase: true });
                }
                dayCache.set(dateStr, data);
                persistDay(dateStr, data);
                return await enrichVolatileIfNeeded(dateStr, data, { force });
            } finally {
                inFlight.delete(dateStr);
            }
        })();
        inFlight.set(dateStr, task);
        return task;
    }

    /**
     * 清理全部复盘日数据缓存（localStorage满时兜底）
     */
    function cleanAllDayCache() {
        try {
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && key.startsWith(DAY_CACHE_PREFIX)) keys.push(key);
            }
            keys.forEach(key => localStorage.removeItem(key));
            console.warn('已清理' + keys.length + '条复盘日缓存（存储空间不足）');
        } catch (e) { /* 忽略 */ }
    }

    // ===== 数据加工 =====

    /**
     * 获取可用交易日列表（升序）
     * @returns {Promise<string[]>} 日期数组 YYYY-MM-DD
     */
    async function getAvailableDates() {
        const summary = await getSummary();
        return summary.days.map(d => d.date).sort();
    }

    /**
     * 获取最新交易日
     * @returns {Promise<string>} YYYY-MM-DD
     */
    async function getLatestDate() {
        const dates = await getAvailableDates();
        if (!dates.length) throw new Error('暂无复盘数据（可能首次采集未完成）');
        return dates[dates.length - 1];
    }

    /**
     * 获取最近N日交易日列表（升序，含dateStr）
     * @param {string} dateStr 截止日期 YYYY-MM-DD
     * @param {number} n 天数
     * @returns {Promise<string[]>} 日期数组
     */
    async function getRecentDates(dateStr, n) {
        const dates = await getAvailableDates();
        const idx = dates.indexOf(dateStr);
        if (idx === -1) return dates.slice(-n);
        return dates.slice(Math.max(0, idx + 1 - n), idx + 1);
    }

    /**
     * 从summary提取趋势序列（截止dateStr的近n日）
     * @param {string} dateStr 截止日期
     * @param {number} n 天数
     * @param {string} field summary.days字段名（ztCount/dtCount/totalAmount/...）
     * @returns {Promise<{labels: string[], values: number[]}>}
     */
    async function getTrend(dateStr, n, field) {
        const summary = await getSummary();
        const days = summary.days.slice().sort((a, b) => a.date < b.date ? -1 : 1);
        const idx = days.findIndex(d => d.date === dateStr);
        const end = idx === -1 ? days.length : idx + 1;
        const slice = days.slice(Math.max(0, end - n), end);
        return {
            labels: slice.map(d => d.date.slice(5)),  // MM-DD
            values: slice.map(d => {
                const v = d[field];
                return (v === null || v === undefined) ? null : v;
            })
        };
    }

    // ===== 格式化工具（渲染层复用） =====

    /**
     * 格式化成交额（元 -> 亿/万亿）
     * @param {number} amount 金额（元）
     * @returns {string} 格式化文本
     */
    function formatAmount(amount) {
        if (amount === null || amount === undefined || isNaN(amount)) return '--';
        if (amount >= 1e12) return (amount / 1e12).toFixed(2) + '万亿';
        if (amount >= 1e8) return (amount / 1e8).toFixed(1) + '亿';
        if (amount >= 1e4) return (amount / 1e4).toFixed(1) + '万';
        return String(Math.round(amount));
    }

    /**
     * 格式化为亿元数值（不带单位，最多2位小数）
     * @param {number} amount 金额（元）
     * @returns {string} 如 7.85 / -12.30
     */
    function formatYi(amount) {
        if (amount === null || amount === undefined || isNaN(amount)) return '--';
        return (amount / 1e8).toFixed(2);
    }

    // ===== 用户设置持久化（TODO5.6.2：所有勾选/下拉状态记住） =====

    /**
     * 读取持久化设置（带默认值）
     * @param {string} key 存储key
     * @param {*} def 默认值
     * @returns {*} 存储值（JSON反序列化）或默认值
     */
    function getSetting(key, def) {
        try {
            const raw = localStorage.getItem(key);
            if (raw === null) return def;
            return JSON.parse(raw);
        } catch (e) {
            return def;
        }
    }

    /**
     * 写入持久化设置（JSON序列化）
     * @param {string} key 存储key
     * @param {*} value 值
     */
    function setSetting(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (e) { /* 存储满等异常时忽略 */ }
    }

    // ===== 关注板块（与板块资金tab共享localStorage，同源） =====

    /**
     * 读取关注板块名称集合
     * 来源：板块资金tab的板块配置（selectedSectors_industry/selectedSectors_concept）
     * @param {string} [board] industry/concept（不传=行业+概念合集）
     * @returns {Set<string>} 关注板块名集合（无配置时返回空集合）
     */
    function getWatchedSectors(board) {
        const keys = board ? ['selectedSectors_' + board] : ['selectedSectors_industry', 'selectedSectors_concept'];
        const set = new Set();
        keys.forEach(k => {
            try {
                const raw = localStorage.getItem(k);
                if (raw) JSON.parse(raw).forEach(n => set.add(n));
            } catch (e) { /* 忽略脏数据 */ }
        });
        return set;
    }

    /**
     * 是否存在关注板块配置（用于"仅显示关注板块"勾选时的空态提示）
     * @returns {boolean}
     */
    function hasWatchedSectors() {
        return getWatchedSectors().size > 0;
    }

    /**
     * 格式化百分比（0-1小数 -> xx.x%）
     * @param {number} rate 比率（0-1）
     * @returns {string} 格式化文本
     */
    function formatRate(rate) {
        if (rate === null || rate === undefined || isNaN(rate)) return '--';
        return (rate * 100).toFixed(1) + '%';
    }

    /**
     * 涨跌幅显示值：null -> '--'（停牌/无数据），否则保留1位小数
     * @param {number} v 涨跌幅
     * @returns {string} 格式化文本
     */
    function formatChange(v) {
        if (v === null || v === undefined || isNaN(v)) return '--';
        return (v > 0 ? '+' : '') + v.toFixed(2);
    }

    /**
     * 涨跌幅颜色class（红涨绿跌）
     * @param {number} v 涨跌幅
     * @returns {string} change-up/change-down/change-zero
     */
    function changeClass(v) {
        if (v === null || v === undefined || isNaN(v) || v === 0) return 'change-zero';
        return v > 0 ? 'change-up' : 'change-down';
    }

    return {
        getSummary,
        getDay,
        getAvailableDates,
        getLatestDate,
        getRecentDates,
        getTrend,
        // 格式化工具
        formatAmount,
        formatYi,
        formatRate,
        formatChange,
        changeClass,
        // 设置持久化
        getSetting,
        setSetting,
        // 关注板块
        getWatchedSectors,
        hasWatchedSectors,
        // 缓存管理
        cleanAllDayCache,
        // TODO51：数据源与实时直连
        getDataSource,
        setDataSource,
        isRealtimeMode,
        getRealtimeInterval,
        setRealtimeInterval,
        collectRealtime,
        enrichVolatileIfNeeded,
        clearRealtimeThrottle,
        getStockDetail,
        // summary / 日期辅助（回写缓存、实时模式补日期）
        isMissingOnGithub,
        buildSummaryEntry,
        upsertSummaryEntry,
        // TODO69：题材分类缓存16点定型判定（测试/上层复用）
        boardGroupCacheSettled
    };
})();
