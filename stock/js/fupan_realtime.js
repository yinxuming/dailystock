/**
 * 每日复盘实时直连适配（FupanRealtime，TODO51）
 *
 * 背景：GitHub Actions 免费额度耗尽后，复盘缓存无法更新；本模块改用同花顺涨停聚焦接口
 * 在浏览器实时取数，Proxy（StockAPI.request）转发，不依赖 GitHub Actions。
 *
 * 数据源（doc/接口API/同花顺涨停聚焦API接口/同花顺涨停聚焦API接口.md）：
 *   - /dataapi/limit_up/limit_up_pool    涨停池：9001=涨停原因、9003=近一年封板率、9004=分时预览
 *   - /dataapi/limit_up/lower_limit_pool 跌停池
 *   - /dataapi/limit_up/open_limit_pool  炸板池
 *   - /dataapi/limit_up/block_top        最强风口：同花顺概念 + reason_info（详细原因长文本）
 *   - /open/api/draw_lots/v1/rank/board_group_data  涨停题材分类树（TODO66）
 *   - /open/api/draw_lots/v1/rank/summary_image     当日涨停完整分类简图（仅生成URL）
 *
 * 设计：
 * 1. 一次刷新固定 5 个同花顺请求（3 池 + 最强风口 + 涨停题材分类），当日再并发 2 个大盘快照请求
 *    （东财指数 JSON + 乐咕涨跌家数 HTML），池接口用大 limit 尽量避免翻页；
 * 2. reason_info 仅内存/本机缓存，不写入回写 GitHub 的 payload（体积过大）；
 * 3. 同一股票详情（分时预览/原因）按需拉取并缓存，避免每次渲染重复请求；
 * 4. 所有映射为纯函数，test_case/test_fupan_realtime.js 可在 Node 下直接验证。
 */
const FupanRealtime = (function () {

    const THS_BASE = 'https://data.10jqka.com.cn/dataapi/limit_up';
    // 涨停题材分类接口（TODO66）：与涨停聚焦页 rank 榜单同源
    const THS_RANK_BASE = 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank';
    // 大盘实时快照：指数走东财 ulist.np（与 Python 采集器同口径）；
    // 涨跌家数走乐咕市场活跃度页（akshare stock_market_activity_legu 同源，实时刷新）。
    const EM_INDEX_BASE = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
    const LEGU_ACTIVITY_URL = 'https://legulegu.com/stockdata/market-activity';
    const INDEX_NAMES = {
        '000001': '上证指数', '399001': '深证成指', '399006': '创业板指',
        '000688': '科创50', '899050': '北证50', '000985': '中证全A'
    };
    const INDEX_SECIDS = ['1.000001', '0.399001', '0.399006', '1.000688', '0.899050', '1.000985'];
    const POOL_PATHS = {
        zt: 'limit_up_pool',
        dt: 'lower_limit_pool',
        zb: 'open_limit_pool'
    };
    // 涨停池字段串照抄接口文档 2.1（含 9004 才有 time_preview）；跌停/炸板精简到必要字段
    const POOL_FIELDS = {
        zt: '199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004',
        dt: '199112,10,330333,330334,1968584,3475914,133970',
        zb: '199112,9002,48,1968584,19,3475914,9003'
    };
    const FILTER = 'HS,GEM2STAR,ST';   // 含 ST：与东财涨停池口径对齐（东财池含 ST 股）
    const PAGE_LIMIT = 200;   // 一次拿全，避免分页多请求（涨停通常 <100）
    const MAX_PAGES = 5;      // 极端行情下最多翻 5 页，防止请求失控

    // 股票详情缓存：key='YYYYMMDD|code'，避免分时预览/原因弹窗重复请求
    const detailCache = new Map();

    /** 数值安全转换：'' / null / 非数字 -> null；0 保留 */
    function num(v) {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }

    /** 秒级时间戳字符串 -> HH:mm:ss（接口为北京时间，UTC+8 换算，不依赖浏览器时区） */
    function fmtTime(sec) {
        const n = num(sec);
        if (n === null || n <= 0) return null;
        const d = new Date(n * 1000 + 8 * 3600 * 1000);
        if (isNaN(d.getTime())) return null;
        return d.toISOString().slice(11, 19);
    }

    /** 同花顺 high_days 数值编码解码：板数=value>>16，天数=value&0xffff */
    function decodeHighDays(v) {
        const n = num(v);
        if (n === null || n <= 0) return null;
        return Math.floor(n / 65536);
    }

    /** 股票代码规范化（接口返回通常已是 6 位纯数字） */
    function normCode(v) {
        const c = String(v === null || v === undefined ? '' : v).trim();
        return /^\d{1,6}$/.test(c) ? c.padStart(6, '0') : c;
    }

    /**
     * 构造池接口 URL
     * @param {'zt'|'dt'|'zb'} pool 池类型
     * @param {string} date YYYYMMDD
     * @param {number} [page] 页码
     * @param {number} [limit] 每页条数
     * @param {string} [fields] 覆盖默认字段串（详情按需取分时/原因时用）
     */
    function poolUrl(pool, date, page = 1, limit = PAGE_LIMIT, fields) {
        const path = POOL_PATHS[pool];
        if (!path) throw new Error('未知池类型: ' + pool);
        const f = fields || POOL_FIELDS[pool];
        return THS_BASE + '/' + path
            + '?page=' + page + '&limit=' + limit
            + '&field=' + encodeURIComponent(f)
            + '&filter=' + encodeURIComponent(FILTER)
            + '&order_field=' + (pool === 'zt' ? '330324' : (pool === 'dt' ? '330334' : '199112'))
            + '&order_type=0&date=' + date + '&_=' + Date.now();
    }

    /** 最强风口 URL（一次拿全部概念板块 + 成分股 reason_info） */
    function blockTopUrl(date) {
        return THS_BASE + '/block_top?filter=' + encodeURIComponent(FILTER) + '&date=' + date + '&_=' + Date.now();
    }

    /** 涨停题材分类列表 URL（TODO66：date=YYYYMMDD） */
    function boardGroupUrl(date) {
        return THS_RANK_BASE + '/board_group_data?date=' + String(date || '').replace(/-/g, '');
    }

    /** 当日涨停完整分类简图 URL（TODO66：仅生成链接，不解析图片） */
    function summaryImageUrl(date) {
        return THS_RANK_BASE + '/summary_image?date=' + String(date || '').replace(/-/g, '');
    }

    /** 大盘指数实时 URL（东财 ulist.np，字段口径与 fupan/collectors.py 一致） */
    function indexSpotUrl() {
        return EM_INDEX_BASE
            + '?fltt=2&invt=2&fields=f2,f3,f4,f6,f12,f14'
            + '&secids=' + INDEX_SECIDS.join(',')
            + '&_t=' + Date.now();
    }

    /**
     * 解析东财指数快照：只保留复盘展示的 6 个指数，缺字段不落 0（避免渲染假数据）
     * @param {Object} resp 东财 ulist.np 响应
     * @returns {Array} [{code,name,close,change,changeAmount,amount}]
     */
    function parseIndexSpot(resp) {
        const node = (resp && resp.data) || {};
        const raw = Array.isArray(node.diff)
            ? node.diff
            : (node.diff && typeof node.diff === 'object' ? Object.values(node.diff) : []);
        const byCode = new Map();
        raw.forEach(item => { if (item && item.f12 !== undefined) byCode.set(String(item.f12), item); });
        return Object.keys(INDEX_NAMES).map(code => {
            const item = byCode.get(code);
            if (!item) return null;
            return {
                code,
                name: INDEX_NAMES[code],
                close: num(item.f2),
                change: num(item.f3),
                changeAmount: num(item.f4),
                amount: num(item.f6)
            };
        }).filter(Boolean);
    }

    /**
     * 解析乐咕市场活跃度页：表格为真实涨跌停/平盘/停牌，meta description 作兜底。
     * 前端不引 DOMParser，直接从代理返回的 HTML 文本取数，避免额外依赖。
     * @param {string} html 乐咕页面 HTML
     * @returns {Object} market.activity 字段
     */
    function parseActivityHtml(html) {
        if (!html || typeof html !== 'string') return {};
        const out = {};
        const tableNum = label => {
            const re = new RegExp('<td[^>]*>\\s*' + label + '\\s*</td>\\s*<td[^>]*>\\s*([\\d.]+)\\s*</td>', 'i');
            const m = re.exec(html);
            return m ? num(m[1]) : null;
        };
        const pairs = {
            upCount: '上涨', downCount: '下跌', flatCount: '平盘',
            limitUp: '涨停', realLimitUp: '真实涨停',
            limitDown: '跌停', realLimitDown: '真实跌停', suspend: '停牌'
        };
        Object.keys(pairs).forEach(key => {
            const v = tableNum(pairs[key]);
            if (v !== null) out[key] = key.indexOf('Count') >= 0 || key.indexOf('imit') >= 0 || key === 'suspend'
                ? Math.round(v) : v;
        });
        const act = /<span class="metric-label">\s*活跃度\s*<\/span>\s*<span class="metric-value">\s*([\d.]+)%?/.exec(html);
        if (act) out.activity = num(act[1]);
        // meta 兜底：部分页面改版后表格类名可能变化，description 仍保留涨跌家数
        const meta = /<meta name="description" content="([^"]+)"/.exec(html);
        if (meta) {
            const desc = meta[1];
            const fallback = [
                ['upCount', /(\d+)家上涨/], ['downCount', /(\d+)家下跌/],
                ['limitUp', /(\d+)家涨停/], ['limitDown', /(\d+)家跌停/]
            ];
            fallback.forEach(([key, re]) => {
                if (out[key] === undefined) {
                    const m = re.exec(desc);
                    if (m) out[key] = num(m[1]);
                }
            });
        }
        return out;
    }

    /**
     * 单条原始记录 -> 复盘 day 池条目（保留东财缓存已有字段，由 mergeRealtime 补齐）
     */
    function normalizeRow(raw, pool) {
        if (!raw) return null;
        const code = normCode(raw.code);
        if (!code) return null;
        const change = num(raw.change_rate);
        const price = num(raw.latest ?? raw.price);
        const row = {
            code,
            name: raw.name || '',
            change,
            price,
            turnover: num(raw.turnover_rate),
            floatMV: num(raw.currency_value),
            amount: num(raw.turnover),
            sealFund: num(raw.order_amount)
        };
        if (pool === 'zt') {
            row.firstSealTime = fmtTime(raw.first_limit_up_time);
            row.lastSealTime = fmtTime(raw.last_limit_up_time);
            row.openCount = num(raw.open_num) ?? 0;
            row.lbCount = num(raw.continue_num) ?? decodeHighDays(raw.high_days) ?? 1;
            row.stats = raw.high || '';
            row.limitType = raw.limit_up_type || '';
            row.reasonType = raw.reason_type || '';
            row.sealRateYear = num(raw.limit_up_suc_rate);
            row.timePreview = Array.isArray(raw.time_preview)
                ? raw.time_preview.map(num) : null;
        } else if (pool === 'dt') {
            row.firstSealTime = fmtTime(raw.first_limit_down_time);
            row.lastSealTime = fmtTime(raw.last_limit_down_time);
            row.lbCount = 1;
        } else {
            row.limitPrice = price !== null && change !== null && change > -100
                ? +(price / (1 + change / 100)).toFixed(2) : null;
            row.firstSealTime = fmtTime(raw.first_limit_up_time);
            row.openCount = num(raw.open_num) ?? 1;
            row.sealRateYear = num(raw.limit_up_suc_rate);
        }
        return row;
    }

    /** 解析池响应：status_code=0 且 data.info 为数组才有效 */
    function parsePoolResponse(resp) {
        if (!resp || resp.status_code !== 0 || !resp.data) return { rows: [], total: 0 };
        const info = Array.isArray(resp.data.info) ? resp.data.info : [];
        const total = num(resp.data.page && resp.data.page.total) || info.length;
        return { rows: info, total };
    }

    /**
     * 从最强风口响应建立 代码 -> {concepts, reasonInfo, reasonType} 映射
     * 概念取板块 name；一只股票可属多个概念板块
     */
    function buildBlockMaps(resp) {
        const concepts = new Map();
        const reasonInfo = new Map();
        const reasonType = new Map();
        const blocks = (resp && resp.status_code === 0 && Array.isArray(resp.data)) ? resp.data : [];
        blocks.forEach(block => {
            const blockName = block && block.name;
            (block && Array.isArray(block.stock_list) ? block.stock_list : []).forEach(s => {
                const code = normCode(s && s.code);
                if (!code) return;
                if (blockName) {
                    const arr = concepts.get(code) || [];
                    if (!arr.includes(blockName)) arr.push(blockName);
                    concepts.set(code, arr);
                }
                if (s.reason_info && !reasonInfo.has(code)) reasonInfo.set(code, String(s.reason_info));
                if (s.reason_type && !reasonType.has(code)) reasonType.set(code, String(s.reason_type));
            });
        });
        return { concepts, reasonInfo, reasonType };
    }

    /**
     * 解析涨停题材分类列表（TODO66）：data.tab_list[] -> 可落盘分类树 + 代码到题材名映射。
     * 接口失败/结构异常时返回空结构，不影响三池原有逻辑。
     * @param {Object} resp board_group_data 响应
     * @returns {{tabs:Array, byCode:Map}} tabs 可 JSON 序列化；byCode 供逐股投影
     */
    function parseBoardGroupData(resp) {
        const tabs = [];
        const byCode = new Map();
        const list = (resp && resp.status_code === 0 && resp.data && Array.isArray(resp.data.tab_list))
            ? resp.data.tab_list : [];
        list.forEach(tab => {
            const tabName = String((tab && tab.tab_name) || '').trim();
            if (!tabName) return;
            const boardList = (Array.isArray(tab.board_list) ? tab.board_list : []).map(board => {
                const stocks = (Array.isArray(board && board.tab_data) ? board.tab_data : []).map(s => {
                    const code = normCode(s && (s.stock_code || s.ths_code));
                    if (code) {
                        const groups = byCode.get(code) || [];
                        if (!groups.includes(tabName)) groups.push(tabName);
                        byCode.set(code, groups);
                    }
                    return {
                        code,
                        name: String((s && s.stock_name) || ''),
                        rise: num(s && s.rise)
                    };
                }).filter(s => s.code);
                return {
                    boardName: String((board && board.board_name) || ''),
                    boardNum: num(board && board.board_num),
                    stockNum: num(board && board.stock_num) ?? stocks.length,
                    stocks
                };
            });
            const counted = boardList.reduce((n, b) => n + b.stocks.length, 0);
            tabs.push({
                tabName,
                stockNum: num(tab && tab.stock_num) ?? counted,
                boardList
            });
        });
        return { tabs, byCode };
    }

    /**
     * 把题材分类名按代码投影到池条目（TODO66：分类粒度 ths_zt 直接读取该字段）。
     * @param {Object} day 目标 day
     * @param {Map} byCode parseBoardGroupData 的 byCode
     */
    function applyBoardGroups(day, byCode) {
        if (!day || !byCode || !byCode.size) return;
        ['ztpool', 'dtpool', 'zbpool'].forEach(key => {
            (Array.isArray(day[key]) ? day[key] : []).forEach(s => {
                if (!s || !s.code) return;
                const groups = byCode.get(String(s.code));
                if (groups && groups.length) s.thsBoardGroupNames = groups.slice();
            });
        });
    }

    /**
     * 空 day 骨架：GitHub 完全没有缓存时也能渲染四个子tab。
     * 结构必须与私有仓库 fetch_day 落盘一致（indices 是数组、ladder 是数组），
     * 否则 renderMarket 的 .slice() 等会直接抛错。
     */
    function skeletonDay(dateNorm) {
        const d = String(dateNorm || '').replace(/-/g, '');
        const date = d.length === 8 ? (d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)) : d;
        return {
            date,
            generatedAt: '',
            market: { indices: [], activity: {}, allA: {} },
            sectors: { industry: { topUp: [], topDown: [] }, concept: { topUp: [], topDown: [] } },
            ztpool: [], dtpool: [], zbpool: [],
            ladder: [],
            promotion: { overall: {}, bySector: [], yesterdayPerf: {} },
            sentiment: { phase: '--', metrics: {}, summary: '' },
            scores: { model: '', weights: {}, top5: [], vetoed: [], all: [] },
            stats: {}
        };
    }

    /** 北京时间 YYYY-MM-DD HH:mm:ss（不依赖浏览器 locale） */
    function nowStr() {
        const d = new Date(Date.now() + 8 * 3600 * 1000);
        const p = n => String(n).padStart(2, '0');
        return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate())
            + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    }

    /**
     * 由 day 生成 summary.json 的单日条目（字段口径与私有仓库 update_summary 一致）
     * @param {Object} day 单日数据
     * @returns {Object} summary.days 条目
     */
    function buildSummaryEntry(day) {
        const stats = (day && day.stats) || {};
        const act = ((day && day.market) || {}).activity || {};
        const allA = ((day && day.market) || {}).allA || {};
        const promo = ((day && day.promotion) || {}).yesterdayPerf || {};
        return {
            date: day.date,
            ztCount: stats.ztCount ?? null, dtCount: stats.dtCount ?? null, zbCount: stats.zbCount ?? null,
            sealRate: stats.sealRate ?? null, lbCount: stats.lbCount ?? null,
            maxLB: stats.maxLB ?? null, maxLBStock: stats.maxLBStock ?? null,
            upCount: act.upCount ?? null, downCount: act.downCount ?? null,
            totalAmount: allA.totalAmount ?? null, avgChange: allA.avgChange ?? null,
            medianChange: allA.medianChange ?? null,
            promotionRate: stats.promotionRate ?? null,
            yesterdayAvgChange: promo.avgChange ?? null,
            phase: ((day && day.sentiment) || {}).phase ?? null
        };
    }

    /**
     * 实时模式下日期下拉需要补的交易日：从 lastDate 之后到 today（含），
     * 去掉周末；传入 isTradingDay 时再去掉节假日。
     * @param {string|null} lastDate 已有缓存的最后一个交易日 YYYY-MM-DD（无缓存传 null）
     * @param {string} today YYYY-MM-DD
     * @param {(d: string) => boolean} [isTradingDay]
     * @param {number} [maxDays=45] 最多向后补的自然日数
     * @returns {string[]} 升序日期数组
     */
    function missingTradingDates(lastDate, today, isTradingDay, maxDays = 45) {
        const out = [];
        const end = new Date(today + 'T00:00:00');
        let cur = lastDate ? new Date(lastDate + 'T00:00:00') : new Date(end.getTime() - 10 * 86400000);
        if (lastDate) cur = new Date(cur.getTime() + 86400000);   // 有缓存：从最后一个缓存日的次日起
        for (; cur <= end; cur = new Date(cur.getTime() + 86400000)) {
            const dow = cur.getDay();
            if (dow === 0 || dow === 6) continue;
            const s = cur.getFullYear() + '-' + String(cur.getMonth() + 1).padStart(2, '0')
                + '-' + String(cur.getDate()).padStart(2, '0');
            if (isTradingDay && !isTradingDay(s)) continue;
            out.push(s);
        }
        return out;
    }

    /**
     * 把实时大盘快照合并进 day.market：只覆盖有值的字段，接口失败时继续用缓存旧值。
     * @param {Object} day 目标 day（原地修改）
     * @param {Object} market fetchMarketSnapshot 结果
     * @returns {Object} day
     */
    function applyMarketSnapshot(day, market) {
        if (!day || !market) return day;
        const cur = day.market || (day.market = { indices: [], activity: {}, allA: {} });
        if (Array.isArray(market.indices) && market.indices.length) cur.indices = market.indices;
        if (market.activity && Object.keys(market.activity).length) {
            cur.activity = Object.assign({}, cur.activity || {}, market.activity);
        }
        if (market.allA && Object.keys(market.allA).length) {
            cur.allA = Object.assign({}, cur.allA || {}, market.allA);
        }
        return day;
    }

    /**
     * 拉取大盘实时快照：指数 JSON + 乐咕活跃度 HTML（文本请求不可用时只取指数）。
     * 单项失败不影响其他项：指数失败时活动数据仍可展示，反之亦然。
     * @param {Function} request StockAPI.request（JSON）
     * @param {Function} [requestText] StockAPI.requestText（HTML）
     * @returns {Promise<Object|null>} {indices, activity, allA}；全部失败返回 null
     */
    async function fetchMarketSnapshot(request, requestText) {
        const out = { indices: [], activity: {}, allA: {} };
        let html = null;
        try {
            if (typeof request === 'function') out.indices = parseIndexSpot(await request(indexSpotUrl()));
        } catch (e) {
            console.warn('实时指数拉取失败:', e.message);
        }
        if (typeof requestText === 'function') {
            try { html = await requestText(LEGU_ACTIVITY_URL); }
            catch (e) { console.warn('实时涨跌家数拉取失败:', e.message); }
        }
        out.activity = parseActivityHtml(html);

        // 中证全A涨跌幅作为盘中等权中位数/均值的近似值（收盘缓存仍用全A逐股真实统计）
        const allIdx = out.indices.find(i => i.code === '000985');
        if (allIdx && allIdx.change !== null) {
            out.allA.medianChange = allIdx.change;
            out.allA.avgChange = allIdx.change;
        }
        // 全市场成交额=上证+深成+北证（与 Python market_total_amount 同口径）
        const need = ['000001', '399001', '899050'];
        const amounts = need.map(code => (out.indices.find(i => i.code === code) || {}).amount);
        if (amounts.every(a => a !== null && a !== undefined)) {
            out.allA.totalAmount = +amounts.reduce((s, a) => s + a, 0).toFixed(2);
        }
        return (out.indices.length || Object.keys(out.activity).length || Object.keys(out.allA).length) ? out : null;
    }

    /** 深拷贝（避免污染传入的 base） */
    function clone(obj) {
        return JSON.parse(JSON.stringify(obj || {}));
    }

    /**
     * 合并实时池与大盘快照到基准 day：
     * - 池/当日统计/情绪计数实时更新；
     * - 指数/涨跌家数/全A成交额有实时快照时覆盖，失败保留缓存；板块与评分沿用缓存；
     * - 缓存已有逐股字段（行业/龙虎榜/封成比/recentZt）按代码回填，避免重复请求；
     * - 涨停题材分类树与逐股题材名写入 day，供 TODO66 新分类粒度使用。
     * @param {Object} [market] fetchMarketSnapshot 结果
     * @param {{tabs:Array, byCode:Map}} [boardGroups] parseBoardGroupData 结果
     */
    function mergeRealtime(base, pools, blocks, dateNorm, market, boardGroups) {
        const d = String(dateNorm || '').replace(/-/g, '');
        // 缓存日期为 YYYY-MM-DD，调用入参为 YYYYMMDD，统一紧凑格式再比较
        const baseOk = base && String(base.date || '').replace(/-/g, '') === d;
        const day = clone(baseOk ? base : skeletonDay(d));
        const bzt = (base && Array.isArray(base.ztpool)) ? base.ztpool : [];
        const byCode = new Map(bzt.map(s => [String(s.code), s]));
        const maps = blocks || { concepts: new Map(), reasonInfo: new Map(), reasonType: new Map() };

        day.ztpool = (pools.zt || []).map(s => {
            const old = byCode.get(s.code) || {};
            const merged = Object.assign({}, old, s);
            merged.thsConcepts = maps.concepts.get(s.code) || old.thsConcepts || [];
            merged.reasonType = merged.reasonType || maps.reasonType.get(s.code) || '';
            merged.reasonInfo = maps.reasonInfo.get(s.code) || old.reasonInfo || '';
            return merged;
        });
        day.dtpool = (pools.dt || []).map(s => Object.assign({}, s));
        day.zbpool = (pools.zb || []).map(s => Object.assign({}, s));
        if (boardGroups && Array.isArray(boardGroups.tabs) && boardGroups.tabs.length) {
            day.thsBoardGroupData = clone(boardGroups.tabs);
        }
        applyBoardGroups(day, boardGroups && boardGroups.byCode);

        const zc = day.ztpool.length;
        const dc = day.dtpool.length;
        const zbc = day.zbpool.length;
        const maxLB = day.ztpool.reduce((m, s) => Math.max(m, s.lbCount || 1), 0);
        const maxLBStock = (day.ztpool.find(s => (s.lbCount || 1) === maxLB) || {}).name || '';
        day.stats = Object.assign({}, day.stats || {}, {
            ztCount: zc, dtCount: dc, zbCount: zbc,
            sealRate: zc + zbc ? +(zc / (zc + zbc)).toFixed(4) : null,
            maxLB, maxLBStock,
            lbCount: day.ztpool.filter(s => (s.lbCount || 1) >= 2).length
        });
        const metrics = (day.sentiment && day.sentiment.metrics) || {};
        day.sentiment = Object.assign(day.sentiment || {}, {
            metrics: Object.assign(metrics, {
                ztCount: zc, dtCount: dc, zbCount: zbc,
                sealRate: day.stats.sealRate, maxLB
            })
        });
        applyMarketSnapshot(day, market);
        day.generatedAt = nowStr();
        day.dataSource = 'ths-realtime';   // 标记来源：三池来自同花顺实时接口
        day.partial = !baseOk;             // 无 GitHub 基准：仅三池，指数/板块/评分为空
        day.thsEnriched = true;
        day.__realtime = true;
        day.realtimeAt = Date.now();
        return day;
    }

    /**
     * 对 GitHub 已有缓存的 day 只补同花顺字段（涨停原因/近一年封板率/分时预览/所属概念），
     * **不替换三池、不改统计与评分**——同花顺池与东财池口径不完全一致，替换会改变涨停数等指标。
     * 用于实时模式下浏览有缓存的历史日，让"同花顺概念/涨停原因/同花顺涨停"分类有数据。
     * @param {Object} base GitHub 缓存的 day
     * @param {{zt?: Array, dt?: Array, zb?: Array}} pools 实时池行
     * @param {Object} maps buildBlockMaps 结果
     * @param {Object} [market] fetchMarketSnapshot 结果
     * @param {{tabs:Array, byCode:Map}} [boardGroups] parseBoardGroupData 结果
     * @returns {Object} 新对象（不改入参）
     */
    function enrichRealtime(base, pools, maps, market, boardGroups) {
        const day = clone(base || skeletonDay(''));
        const indexBy = rows => {
            const m = new Map();
            (rows || []).forEach(r => { if (r && r.code) m.set(String(r.code), r); });
            return m;
        };
        const byPool = { zt: indexBy(pools && pools.zt), dt: indexBy(pools && pools.dt), zb: indexBy(pools && pools.zb) };
        const m = maps || { concepts: new Map(), reasonInfo: new Map(), reasonType: new Map() };
        const apply = (list, key) => (Array.isArray(list) ? list : []).forEach(s => {
            if (!s || !s.code) return;
            const t = byPool[key].get(String(s.code));
            if (t) {
                if (t.reasonType) s.reasonType = t.reasonType;
                if (t.sealRateYear !== null && t.sealRateYear !== undefined) s.sealRateYear = t.sealRateYear;
                if (t.timePreview) s.timePreview = t.timePreview;
            }
            const c = m.concepts.get(String(s.code));
            if (c && c.length) s.thsConcepts = c;
            const ri = m.reasonInfo.get(String(s.code));
            if (ri) s.reasonInfo = ri;
            const rt = m.reasonType.get(String(s.code));
            if (rt && !s.reasonType) s.reasonType = rt;
        });
        apply(day.ztpool, 'zt');
        apply(day.dtpool, 'dt');
        apply(day.zbpool, 'zb');
        if (boardGroups && Array.isArray(boardGroups.tabs) && boardGroups.tabs.length) {
            day.thsBoardGroupData = clone(boardGroups.tabs);
        }
        applyBoardGroups(day, boardGroups && boardGroups.byCode);
        applyMarketSnapshot(day, market);
        day.thsEnriched = true;
        day.realtimeAt = Date.now();
        return day;
    }

    /**
     * 拉取一个池（含分页兜底）；失败返回 null 让调用方用缓存数据兜底
     */
    async function fetchPool(pool, dateNorm, request, fields) {
        try {
            let rows = [];
            let page = 1;
            let total = 0;
            for (; page <= MAX_PAGES; page++) {
                const resp = await request(poolUrl(pool, dateNorm, page, PAGE_LIMIT, fields));
                if (resp && resp.status_code !== undefined && resp.status_code !== 0) {
                    throw new Error('接口返回 status_code=' + resp.status_code + ': ' + (resp.status_msg || ''));
                }
                const parsed = parsePoolResponse(resp);
                rows = rows.concat(parsed.rows);
                total = parsed.total;
                if (!parsed.rows.length || rows.length >= total || rows.length >= page * PAGE_LIMIT) break;
            }
            return rows.map(r => normalizeRow(r, pool)).filter(Boolean);
        } catch (e) {
            console.warn('实时池拉取失败:', pool, e.message);
            return null;
        }
    }

    /**
     * 实时取整天数据：3 个池 + 最强风口 + 涨停题材分类 + 可选大盘快照并发；
     * 任一接口失败只影响对应部分，其余用 base 缓存兜底（"原有逻辑走兜底"）。
     * @param {Function} [requestText] StockAPI.requestText（乐咕 HTML 文本请求）
     * @param {{enrichOnly?: boolean, market?: boolean}} [opts] market=true 时拉大盘实时快照
     */
    async function fetchRealtimeDay(dateNorm, base, request, opts, requestText) {
        const d = String(dateNorm || '').replace(/-/g, '');
        const marketTask = (opts && opts.market)
            ? fetchMarketSnapshot(request, requestText)
            : Promise.resolve(null);
        const [zt, dt, zb, blocksResp, boardResp, market] = await Promise.all([
            fetchPool('zt', d, request),
            fetchPool('dt', d, request),
            fetchPool('zb', d, request),
            request(blockTopUrl(d)).catch(e => {
                console.warn('最强风口拉取失败:', e.message);
                return null;
            }),
            request(boardGroupUrl(d)).catch(e => {
                console.warn('涨停题材分类拉取失败:', e.message);
                return null;
            }),
            marketTask
        ]);
        const maps = buildBlockMaps(blocksResp);
        const boardGroups = parseBoardGroupData(boardResp);
        // enrichOnly：GitHub 已有该日完整缓存，只补同花顺字段（不动三池/统计/评分）
        if (opts && opts.enrichOnly && base && Array.isArray(base.ztpool) && base.ztpool.length) {
            return enrichRealtime(base, { zt: zt || [], dt: dt || [], zb: zb || [] }, maps, market, boardGroups);
        }
        const pools = {
            zt: zt || (base && base.ztpool) || [],
            dt: dt || (base && base.dtpool) || [],
            zb: zb || (base && base.zbpool) || []
        };
        return mergeRealtime(base, pools, maps, d, market, boardGroups);
    }

    /**
     * 按需取单只股票详情（分时预览 + 涨停原因长文本），用于 GitHub 缓存模式下点列触发。
     * 缓存到 detailCache，避免重复请求。
     */
    async function fetchStockDetail(code, dateNorm, request) {
        const d = String(dateNorm || '').replace(/-/g, '');
        const c = normCode(code);
        const key = d + '|' + c;
        if (detailCache.has(key)) return detailCache.get(key);
        const fields = '199112,10,9001,9003,9004';
        const [rows, blocksResp] = await Promise.all([
            fetchPool('zt', d, request, fields),
            request(blockTopUrl(d)).catch(() => null)
        ]);
        const row = (rows || []).find(s => s.code === c) || {};
        const maps = buildBlockMaps(blocksResp);
        const detail = {
            code: c,
            timePreview: row.timePreview || null,
            reasonType: row.reasonType || maps.reasonType.get(c) || '',
            reasonInfo: maps.reasonInfo.get(c) || '',
            sealRateYear: row.sealRateYear ?? null
        };
        // 空结果不缓存：接口偶发未返回 reason_info 时，下次点击仍可重试
        if (detail.reasonInfo || detail.timePreview) detailCache.set(key, detail);
        return detail;
    }

    /** 清理详情缓存（切日期/强制刷新时调用） */
    function clearDetailCache() {
        detailCache.clear();
    }

    /**
     * 是否处于实时刷新交易时段：交易日（周一~周五）9:30-11:30、13:00-15:00
     * 用户浏览器本地时间（用户均在A股时区）；非交易时段不自动刷新，避免浪费请求
     */
    function isTradingWindow(now) {
        const t = now || new Date();
        const day = t.getDay();
        if (day === 0 || day === 6) return false;
        const minutes = t.getHours() * 60 + t.getMinutes();
        return (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30)
            || (minutes >= 13 * 60 && minutes < 15 * 60);
    }

    /**
     * 回写 GitHub 缓存前去掉大字段（reason_info 长文本、分时数组、实时标记）
     */
    function stripVolatile(day) {
        const out = clone(day);
        const strip = obj => {
            if (!obj || typeof obj !== 'object') return;
            if (Array.isArray(obj)) {
                obj.forEach(strip);
                return;
            }
            delete obj.reasonInfo;
            delete obj.timePreview;
            delete obj.__realtime;
            delete obj.realtimeAt;
            Object.keys(obj).forEach(k => strip(obj[k]));        };
        strip(out);
        return out;
    }

    return {
        THS_BASE, POOL_PATHS, POOL_FIELDS,
        num, fmtTime, decodeHighDays, normCode,
        poolUrl, blockTopUrl, boardGroupUrl, summaryImageUrl, indexSpotUrl,
        normalizeRow, parsePoolResponse, buildBlockMaps, parseBoardGroupData,
        parseIndexSpot, parseActivityHtml,
        skeletonDay, buildSummaryEntry, missingTradingDates, nowStr,
        mergeRealtime, enrichRealtime, stripVolatile, applyMarketSnapshot, fetchMarketSnapshot,
        fetchPool, fetchRealtimeDay, fetchStockDetail, clearDetailCache,
        isTradingWindow
    };
})();
