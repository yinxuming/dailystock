/**
 * TODO52 涨停聚焦数据层
 * 统一封装同花顺涨停聚焦接口：三池、连板天梯、最强风口、实时异动。
 * 所有暴露的解析函数均为纯函数，便于 test_case/test_zt_data.js 在 Node 下验证。
 */
const ZTData = (function () {

    const BASE = 'https://data.10jqka.com.cn/dataapi/limit_up';
    const PAGE_LIMIT = 200;   // 同花顺 limit_up_pool 系列接口 limit 上限 200（一次取全优先）
    const boardCache = new Map();

    /** 日期归一化为 YYYYMMDD */
    function dateNorm(date) {
        return String(date || '').replace(/-/g, '').slice(0, 8);
    }

    /**
     * 市场筛选参数：默认沪深主板+创业板/科创板；勾选 ST 时追加 ST（与复盘池口径一致）。
     * 未开板新股由渲染层按 is_new 字段过滤，接口 filter 不提供独立 bit。
     */
    function filterOf(opts) {
        const parts = ['HS', 'GEM2STAR'];
        if (opts && opts.includeST) parts.push('ST');
        return parts.join(',');
    }

    /** 构造同花顺接口 URL，统一带破缓存参数 */
    function urlFor(path, params) {
        const query = Object.keys(params || {}).map(k =>
            encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
        return BASE + '/' + path + '?' + query + '&_=' + Date.now();
    }

    /** 解析接口公共响应，status_code 非 0 视为失败 */
    function responseData(resp) {
        if (!resp || resp.status_code !== 0) return null;
        return Array.isArray(resp.data) ? resp.data : [];
    }

    /** 连板天梯解析：按 height 倒序，成分股沿用复盘池字段映射 */
    function parseLadder(resp) {
        const rows = responseData(resp) || [];
        return rows.map(group => ({
            height: Number(group.height) || 0,
            number: Number(group.number) || (group.code_list || []).length,
            stocks: (group.code_list || []).map(s => {
                const row = typeof FupanRealtime !== 'undefined'
                    ? FupanRealtime.normalizeRow(s, 'zt') : null;
                return row ? Object.assign(row, { continueNum: Number(s.continue_num) || row.lbCount }) : null;
            }).filter(Boolean)
        })).filter(g => g.height > 0 && g.stocks.length).sort((a, b) => b.height - a.height);
    }

    /** 最强风口解析：板块只保留有涨停股的项，成分股保留涨停原因长文本 */
    function parseWind(resp) {
        const rows = responseData(resp) || [];
        return rows.map(block => ({
            code: String(block.code || ''),
            name: String(block.name || ''),
            change: Number(block.change) || 0,
            limitUpNum: Number(block.limit_up_num) || 0,
            continuousPlateNum: Number(block.continuous_plate_num) || 0,
            high: String(block.high || ''),
            days: Number(block.days) || 0,
            stocks: (block.stock_list || []).map(s => {
                const row = typeof FupanRealtime !== 'undefined'
                    ? FupanRealtime.normalizeRow(s, 'zt') : null;
                if (!row) return null;
                row.reasonType = String(s.reason_type || '');
                row.reasonInfo = String(s.reason_info || '');
                row.isNew = Number(s.is_new) || 0;
                row.isSt = Number(s.is_st) || 0;
                return row;
            }).filter(Boolean)
        })).filter(b => b.name && b.stocks.length).sort((a, b) => b.limitUpNum - a.limitUpNum);
    }

    /** 实时异动解析：保留首封/回封/炸板三类，按时间倒序 */
    function parseChanges(resp) {
        const rows = responseData(resp) || [];
        const seen = new Set();
        return rows.map(raw => {
            const code = String(raw.code || '');
            const type = String(raw.type || '');
            const time = Number(raw.time) || 0;
            const key = code + '|' + type + '|' + time;
            if (!code || seen.has(key)) return null;
            seen.add(key);
            return {
                code,
                name: String(raw.name || ''),
                type,
                typeText: type === 'FIRST_LIMIT' ? '首次涨停'
                    : type === 'LIMIT_BACK' ? '涨停回封'
                        : type === 'LIMIT_FAILED' ? '涨停炸板' : type,
                orderVolume: Number(raw.order_volume) || 0,
                orderAmount: Number(raw.order_amount) || 0,
                turnover: Number(raw.turnover) || 0,
                time
            };
        }).filter(Boolean).sort((a, b) => b.time - a.time);
    }

    /** 交易日列表解析：trade_day/date 返回 [{date:'YYYYMMDD'}] */
    function parseTradeDates(resp) {
        const rows = responseData(resp) || [];
        return rows.map(r => dateNorm(r.date || r.day)).filter(Boolean).sort().slice(-120);
    }

    /**
     * 拉取完整看板数据；当日实时异动单独请求，不进入缓存。
     * 失败项写入 errors，不阻断其他 tab 渲染。
     */
    async function loadBoard(date, opts, request) {
        const d = dateNorm(date);
        const filter = filterOf(opts);
        const key = d + '|' + filter;
        if (!(opts && opts.force) && boardCache.has(key)) return boardCache.get(key);
        if (typeof request !== 'function') throw new Error('缺少请求函数');

        const rawTask = (path, params) => request(urlFor(path, params))
            .then(resp => resp).catch(e => ({ __error: e.message }));
        const POOL_FIELDS = {
            zt: '199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004',
            dt: '199112,10,330333,330334,1968584,3475914,133970',
            zb: '199112,9002,48,1968584,19,3475914,9003',
            continuous: '199112,10,9001,330323,330324,9002,330329,133971,133970,1968584,3475914,9003,9004'
        };
        const poolTask = (path, fields) => rawTask(path, {
            page: 1, limit: PAGE_LIMIT, filter, date: d, field: fields
        }).then(resp => {
            if (resp && resp.__error) return resp;
            if (typeof FupanRealtime !== 'undefined') {
                return FupanRealtime.parsePoolResponse(resp).rows.map(r =>
                    FupanRealtime.normalizeRow(r, path === 'lower_limit_pool' ? 'dt'
                        : path === 'open_limit_pool' ? 'zb' : 'zt')).filter(Boolean);
            }
            return (resp && resp.data && resp.data.info) || [];
        });

        // 主流程：三池 + 连板池 + 天梯 + 风口并发，单项失败只影响对应面板
        const [zt, dt, zb, continuous, ladderResp, windResp] = await Promise.all([
            poolTask('limit_up_pool', POOL_FIELDS.zt),
            poolTask('lower_limit_pool', POOL_FIELDS.dt),
            poolTask('open_limit_pool', POOL_FIELDS.zb),
            poolTask('continuous_limit_pool', POOL_FIELDS.continuous),
            rawTask('continuous_limit_up', { filter, date: d }),
            rawTask('block_top', { filter, date: d })
        ]);

        const errors = [];
        [['涨停池', zt], ['跌停池', dt], ['炸板池', zb],
        ['连板池', continuous], ['连板天梯', ladderResp], ['最强风口', windResp]]
            .forEach(([name, val]) => { if (val && val.__error) errors.push(name + '：' + val.__error); });

        const board = {
            date: d,
            filter,
            zt: Array.isArray(zt) ? zt : [],
            dt: Array.isArray(dt) ? dt : [],
            zb: Array.isArray(zb) ? zb : [],
            continuous: Array.isArray(continuous) ? continuous : [],
            ladder: parseLadder(ladderResp),
            wind: parseWind(windResp),
            errors,
            loadedAt: Date.now()
        };
        boardCache.set(key, board);
        return board;
    }

    /**
     * 拉取实时异动（不缓存）：涨停预警滚动播报使用
     */
    async function loadChanges(request) {
        const resp = await request(urlFor('change', { type: 1 }));
        return parseChanges(resp);
    }

    /**
     * 拉取可选交易日列表
     */
    async function loadTradeDates(request) {
        const resp = await request(urlFor('trade_day/date', { market: 'HS' }));
        return parseTradeDates(resp);
    }

    /** 清缓存（切换日期/强制刷新时使用） */
    function clearCache() {
        boardCache.clear();
    }

    return {
        BASE, dateNorm, filterOf, urlFor, responseData,
        parseLadder, parseWind, parseChanges, parseTradeDates,
        loadBoard, loadChanges, loadTradeDates, clearCache
    };
})();
