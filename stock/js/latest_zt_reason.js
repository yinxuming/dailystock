/**
 * 最近涨停原因缓存模块（TODO70）
 *
 * 目标：接口未返回有效 reason_type 时，按 code 从公开仓库缓存的
 * `stock/data/fupan/latest_zt_reason_type.json` 中兜底显示最近涨停原因。
 *
 * 使用策略：
 * - 一定以接口为准：调用方先看接口字段，无效时才调用 resolve()；
 * - 本地缓存按北京今天命名，当日有效，过期自动丢弃；
 * - 当日最多拉取一次远端 JSON，所有页面共用同一次 localStorage 缓存；
 * - 拉取失败不缓存，下次刷新仍可重试。
 */
const LatestZTReason = (function () {

    // 公开仓库缓存路径（与 stock/data/fupan/latest_zt_reason_type.json 一致）
    const DATA_URL = 'https://yinxuming.github.io/dailystock/stock/data/fupan/latest_zt_reason_type.json';
    // localStorage key 前缀，后接 YYYYMMDD；换版本可避免旧结构复用
    const CACHE_PREFIX = 'latest_zt_reason_v1_';

    let cacheDate = bjToday();
    let cacheMap = null;
    let loadedFromLocal = false;
    let fetchStarted = false;
    let readyPromise = null;

    /** 北京今天 YYYYMMDD（UTC+8 显式换算，避免本地时区影响） */
    function bjToday() {
        const d = new Date(Date.now() + 8 * 3600 * 1000);
        return d.toISOString().slice(0, 10).replace(/-/g, '');
    }

    /** 当前缓存是否仍对应北京今天 */
    function isCacheFresh() {
        return cacheMap !== null && cacheDate === bjToday();
    }

    /** 读取当日本地缓存；不存在/结构异常返回 null */
    function readLocalCache(date) {
        try {
            const raw = localStorage.getItem(CACHE_PREFIX + date);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
            }
        } catch (e) { /* 缓存异常视为无缓存 */ }
        return null;
    }

    /** 写入当日本地缓存（失败静默，保证主流程不受影响） */
    function writeLocalCache(date, map) {
        try {
            localStorage.setItem(CACHE_PREFIX + date, JSON.stringify(map));
        } catch (e) { /* 存储满时只保留内存缓存 */ }
    }

    /** 远端 JSON -> {code: reason_type}；兼容极少数接口返回 {data:{}} 结构 */
    function normalize(data) {
        if (!data || typeof data !== 'object') return {};
        const source = (data.data && typeof data.data === 'object') ? data.data : data;
        const out = {};
        Object.keys(source).forEach(code => {
            const reason = source[code];
            if (code && reason !== null && reason !== undefined && reason !== '') {
                out[String(code)] = String(reason);
            }
        });
        return out;
    }

    /**
     * 异步拉取缓存；已有当日本地缓存时不发请求。
     * @returns {Promise<Object>} code -> reason_type
     */
    function load() {
        const today = bjToday();
        if (isCacheFresh()) return Promise.resolve(cacheMap);
        if (cacheDate !== today) {
            cacheDate = today;
            cacheMap = null;
            loadedFromLocal = false;
        }
        if (!loadedFromLocal) {
            const local = readLocalCache(today);
            if (local && Object.keys(local).length) {
                cacheMap = local;
                loadedFromLocal = true;
                return Promise.resolve(cacheMap);
            }
        }
        if (readyPromise) return readyPromise;
        fetchStarted = true;
        readyPromise = fetch(DATA_URL, { cache: 'no-cache' })
            .then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
            .then(normalize)
            .then(map => {
                cacheMap = map;
                writeLocalCache(today, map);
                loadedFromLocal = true;
                return map;
            })
            .catch(e => {
                // 失败不缓存，保留 null，下一次页面渲染仍可重试
                console.warn('最近涨停原因缓存拉取失败（不影响接口数据）:', e.message);
                readyPromise = null;
                fetchStarted = false;
                return {};
            });
        return readyPromise;
    }

    /** 纯读缓存：未加载/无数据返回 null */
    function get(code) {
        if (!isCacheFresh()) return null;
        const key = String(code || '').trim();
        if (!key) return null;
        const v = cacheMap[key];
        return (v !== null && v !== undefined && String(v).trim() !== '') ? String(v) : null;
    }

    /**
     * 接口无效值兜底；接口已有有效值时直接原样返回。
     * @param {string} code 股票代码
     * @param {*} apiValue 接口返回的 reason_type
     * @returns {string} 展示用涨停原因（可能为空串）
     */
    function resolve(code, apiValue) {
        const text = apiValue === null || apiValue === undefined ? '' : String(apiValue).trim();
        if (text && text.toLowerCase() !== 'null' && text.toLowerCase() !== 'none' && text !== '暂无') {
            return text;
        }
        return get(code) || '';
    }

    /**
     * 统一股票对象取值：兼容接口 reason_type / 规范化 reasonType 两种字段名。
     * 供涨跌停池原因列、连板梯队 hover 等共用，避免各处重复判断字段。
     * @param {Object|string} row 股票对象或股票代码
     * @param {*} apiValue 当 row 为代码时传入的接口原因值
     * @returns {string} 展示用涨停原因
     */
    function reasonOfStock(row, apiValue) {
        if (row && typeof row === 'object') {
            const value = row.reasonType === undefined ? row.reason_type : row.reasonType;
            return resolve(row.code, value);
        }
        return resolve(row, apiValue);
    }

    // 页面加载后自动预取；不影响同页后续渲染，接口有效数据始终优先
    load();

    return {
        DATA_URL,
        load,
        get,
        resolve,
        reasonOfStock,
        ready: load,
        date: () => cacheDate,
        cacheFresh: isCacheFresh
    };
})();

// 显式挂到 window，保证 Node/vm 测试与跨脚本场景都能稳定读取
if (typeof window !== 'undefined') window.LatestZTReason = LatestZTReason;
