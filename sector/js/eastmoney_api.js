/**
 * 东方财富API数据源模块
 * 通过代理或直连方式调用东方财富公开接口，获取板块分时资金流数据
 *
 * 接口说明：
 * - 使用 push2delay.eastmoney.com（有CORS头，支持直连；push2.eastmoney.com 服务器端请求会被拒绝）
 * - 板块列表：push2delay.eastmoney.com/api/qt/clist/get (fs=m:90+t:2 行业, fs=m:90+t:3 概念)
 * - 分时资金流：push2delay.eastmoney.com/api/qt/stock/fflow/kline/get (secid=90.BKxxxx, klt=1)
 * - 分时价格：push2his.eastmoney.com/api/qt/stock/trends2/get (secid=90.BKxxxx)
 */

const EastMoneyAPI = {

    // 板块类型映射：fs参数
    SECTOR_FS_MAP: {
        industry: 'm:90+t:2',   // 行业板块
        concept: 'm:90+t:3'     // 概念板块
    },

    // 板块名称到代码的缓存映射
    _sectorCodeMap: {
        industry: null,
        concept: null
    },

    // ===== 当日「题材-时间点」增量缓存（2026-12-24，下个交易日前有效）=====
    // 缓存 key 前缀 + 北京时间交易日 YYYY-MM-DD：跨日 key 变化即自然失效。
    // 结构：{ date, codes: { 'BK0478': { '09:31': 1.23, ... } } }（timeShort → 主力净流入亿元）
    // 每轮刷新只请求「缓存最新点 → 当前交易分钟」缺失的点，已追平的题材 0 请求，
    // 大幅降低请求数与响应体积，从根源避免东财按出口 IP 时间窗限流（502）。
    POINTS_CACHE_PREFIX: 'em_points_',
    _localCodeMap: { industry: null, concept: null },  // 内存态本地 sector_codes 映射

    // JSONP回调计数器
    _jsonpCounter: 0,

    // API失败熔断时间戳（2026-12-14 新增）：全部代理+直连失败后 1 分钟内直接抛错，
    // 不再发起任何网络请求——熔断到期后下一个请求自动重试（半开），成功即解除熔断。
    // 2026-12-24：全链路熔断从 5 分钟缩短为 1 分钟，避免一次限流把后续刷新冻结太久；
    // 频率控制改由下方域名级熔断 + 全局请求节流承担（对齐后端 em_client.py 策略）
    _breakerUntil: 0,
    _BREAKER_MS: 60 * 1000,

    // ===== 东财直连策略（2026-12-24，移植后端 src/em_client.py 已验证方案）=====
    // 根因：东财 push2/push2delay 对出口 IP 按时间窗口内请求次数限流（约 4~5 次即 502），
    // 完整 Chrome UA + Referer 会加剧风控。后端已验证「简单 UA、无 Referer、域名轮换、
    // 请求间退避、连续失败早停」可稳定产出 240 点分时，前端对齐同一策略。
    EM_HEADERS: { 'X-Override-User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    EM_HOSTS_CLIST: ['https://push2.eastmoney.com', 'https://push2delay.eastmoney.com'],
    EM_HOSTS_KLINE: ['https://push2delay.eastmoney.com', 'https://push2.eastmoney.com'],
    EM_RETRY_DELAY_MS: 3000,     // 相邻请求最小间隔（对齐后端 REQUEST_DELAY=3，退避让限流窗口重置）
    EM_BREAK_THRESHOLD: 3,       // 单域名连续失败阈值
    EM_COOLDOWN_MS: 300000,      // 单域名熔断冷却 300s
    EM_BATCH_FAIL_STREAK: 5,     // 批量拉取连续失败早停阈值（对齐后端 FLOW_BATCH_FAIL_STREAK）
    MAX_INTRADAY_SECTORS: 40,    // 单次分时最多拉取板块数（覆盖预设，避免 topN=500 打爆限流）
    _hostFails: Object.create(null),
    _hostCooldown: Object.create(null),
    _lastReqAt: 0,
    _queue: Promise.resolve(),

    /**
     * 构建代理URL（如果配置了代理）
     * 代理格式: 代理地址/proxy?target=encodeURIComponent(原始URL)
     * @param {string} originalUrl - 原始东方财富API URL
     * @param {string} proxyBase - 代理服务器地址
     * @returns {string} 经过代理转换的URL
     */
    _proxyUrl(originalUrl, proxyBase) {
        const proxy = proxyBase || CONFIG.apiProxy;
        if (proxy) {
            return `${proxy}/proxy?target=${encodeURIComponent(originalUrl)}`;
        }
        return originalUrl;
    },

    /**
     * 请求统一入口（2026-12-30）：无论是否走代理都用 fetch，取消 JSONP 分流
     * 直连也复用节流/域名轮换/简单 UA/熔断策略，不再绕过保护直接发 <script>；
     * 仅当 CORS 直连也被拦时才由 _fetchJson 兜底尝试 JSONP。
     * @param {string} url - 请求URL（不含callback参数）
     * @param {number} timeout - 超时时间(ms)
     * @returns {Promise<object>} 响应数据
     */
    _jsonp(url, timeout = 10000) {
        return this._fetchJson(url, timeout);
    },

    /**
     * 获取有效代理列表（主代理 + 备用多代理，兼容旧 apiProxyBackup 单值字段）
     * @returns {string[]} 代理基地址列表（已去空）
     */
    _getProxies() {
        const backups = Array.isArray(CONFIG.apiProxyBackups) && CONFIG.apiProxyBackups.length
            ? CONFIG.apiProxyBackups
            : (CONFIG.apiProxyBackup ? [CONFIG.apiProxyBackup] : []);
        return [CONFIG.apiProxy, ...backups].filter(Boolean);
    },

    /**
     * 返回当前代理模式描述（供设置面板显示「当前模式」）
     * @returns {string} 直连 / 代理(主) / 代理(主 + 备用N)
     */
    getProxyMode() {
        if (!CONFIG.apiProxy) return '直连东财';
        const proxies = this._getProxies();
        return proxies.length > 1 ? `代理(主 + 备用${proxies.length - 1})` : '代理(主)';
    },

    /**
     * 重置全部熔断状态（手动刷新时调用）：全局熔断 + 域名级冷却/失败计数
     * 避免用户点「刷新数据」后仍被域名级 300s 冷却挡住、拿不到当日实时数据
     */
    resetCircuit() {
        this._breakerUntil = 0;
        this._hostFails = Object.create(null);
        this._hostCooldown = Object.create(null);
    },

    /** 清空当日「题材-时间点」增量缓存（「获取完整分时」强制全量重拉时调用） */
    clearPointsCache() {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.removeItem(this._pointsCacheKey());
            }
        } catch (e) { /* 忽略 */ }
    },

    /**
     * 串行请求节流队列：保证任意两次东财请求间隔 >= EM_RETRY_DELAY_MS，
     * 避免并发/连续请求打满东财按出口 IP 的时间窗限流（约4~5次即 502）。
     * 用 Promise 链串行化而非单纯 sleep，使 Promise.all 与并发批次也依次排队。
     * @param {Function} fn - 实际发起请求的函数
     * @returns {Promise<any>} 请求结果
     */
    _throttle(fn) {
        const task = this._queue.then(async () => {
            const wait = this.EM_RETRY_DELAY_MS - (Date.now() - this._lastReqAt);
            if (wait > 0) await new Promise(r => setTimeout(r, wait));
            this._lastReqAt = Date.now();
            return fn();
        });
        this._queue = task.catch(() => {});  // 单个任务失败不影响队列后续任务
        return task;
    },

    /**
     * 按接口类型选择东财域名（域名轮换 + 冷却跳过，对齐后端 em_client.py）
     * clist 用 push2→push2delay，kline 用 push2delay→push2；全部冷却时取最早解冻域名
     * @param {string} url - 原始东财 URL
     * @returns {{url: string, host: string}} 替换域名后的 URL 与所选域名
     */
    _pickHost(url) {
        const isKline = url.indexOf('/fflow/kline/get') >= 0;
        const pool = isKline ? this.EM_HOSTS_KLINE : this.EM_HOSTS_CLIST;
        const now = Date.now();
        const available = pool.filter(h => now >= (this._hostCooldown[h] || 0));
        const host = available.length ? available[0] : pool.slice().sort(
            (a, b) => (this._hostCooldown[a] || 0) - (this._hostCooldown[b] || 0))[0];
        return { url: url.replace(/https:\/\/[^/]+/, host), host: host };
    },

    /**
     * 记录域名请求结果：成功清零失败计数，连续失败达阈值触发域名级冷却
     * @param {string} host - 东财域名
     * @param {boolean} ok - 本次是否成功
     */
    _markHostResult(host, ok) {
        if (ok) { this._hostFails[host] = 0; return; }
        const fails = (this._hostFails[host] || 0) + 1;
        this._hostFails[host] = fails;
        if (fails >= this.EM_BREAK_THRESHOLD) {
            this._hostCooldown[host] = Date.now() + this.EM_COOLDOWN_MS;
            console.warn(`东财域名熔断(${host} 冷却${this.EM_COOLDOWN_MS / 1000}s)：连续失败${fails}次`);
        }
    },

    /**
     * 通过 fetch 的通用请求（节流 + 域名轮换 + 主备多代理自动切换 + 直连/CORS兜底）
     * 尝试顺序: 主代理 → 备用代理1..N → CORS直连 fetch → JSONP直连兜底
     * 请求头用简单 UA、无 Referer（对齐后端已验证指纹）；配置了令牌时加 X-Proxy-Token
     * @param {string} url - 原始东方财富API URL
     * @param {number} timeout - 超时时间(ms)
     * @returns {Promise<object>} 响应数据
     */
    async _fetchJson(url, timeout = 15000) {
        return this._throttle(async () => {
            // 熔断期内直接失败，不发任何请求（见 _breakerUntil 注释）
            if (Date.now() < this._breakerUntil) {
                throw new Error('API熔断中（近期全部失败，' + new Date(this._breakerUntil).toLocaleTimeString() + ' 后重试）');
            }
            const picked = this._pickHost(url);
            const proxies = this._getProxies();
            let lastErr = null;

            // 单次 fetch 封装：带超时与简单 UA（CORS 直连时无需自定义头，避免触发预检失败）
            const doFetch = async (targetUrl, proxy) => {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), timeout);
                const headers = proxy
                    ? { 'X-Override-User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
                    : {};
                if (proxy && CONFIG.apiProxyToken) headers['X-Proxy-Token'] = CONFIG.apiProxyToken;
                try {
                    const resp = await fetch(targetUrl, { signal: controller.signal, headers });
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    return await resp.json();
                } finally {
                    clearTimeout(timer);
                }
            };

            // 1. 依次尝试主代理 → 备用代理1..N（未勾选走代理时 proxies 为空，直接跳过进入直连）
            for (const proxy of proxies) {
                try {
                    const proxyUrl = this._proxyUrl(picked.url, proxy);
                    const data = await doFetch(proxyUrl, proxy);
                    console.log(`代理请求成功: ${proxy}`);
                    this._breakerUntil = 0;   // 成功即解除熔断
                    this._markHostResult(picked.host, true);
                    return data;
                } catch (err) {
                    console.warn(`代理请求失败 ${proxy}: ${err.message}`);
                    lastErr = err;
                }
            }
            if (proxies.length) this._markHostResult(picked.host, false);

            // 2. CORS 直连 fetch（push2delay 有 Access-Control-Allow-Origin: *，浏览器可直接读）
            console.warn(proxies.length ? '所有代理均失败，尝试 CORS 直连' : '直连模式：CORS fetch 东方财富API');
            try {
                const data = await doFetch(picked.url, null);
                this._breakerUntil = 0;   // 成功即解除熔断
                this._markHostResult(picked.host, true);
                return data;
            } catch (err) {
                console.warn(`CORS 直连失败 ${picked.host}: ${err.message}`);
                lastErr = err;
            }

            // 3. JSONP 直连兜底（CORS 头缺失或被拦时最后尝试）
            try {
                const data = await this._jsonpDirect(picked.url, timeout);
                this._breakerUntil = 0;   // 成功即解除熔断
                this._markHostResult(picked.host, true);
                return data;
            } catch (err) {
                // 全链路失败：进入熔断（见 _breakerUntil 注释）
                this._breakerUntil = Date.now() + this._BREAKER_MS;
                console.warn(`东财API全链路失败，熔断${this._BREAKER_MS / 1000}秒: ${err.message}`);
                throw lastErr || err;
            }
        });
    },

    /** 北京时间 Date（UTC+8 显式换算，避免运行环境时区差异） */
    _bjNow() {
        return new Date(Date.now() + 8 * 3600 * 1000);
    },

    /** 北京时间交易日 YYYY-MM-DD（增量缓存 key 维度，下个交易日自然失效） */
    _bjDate() {
        return this._bjNow().toISOString().slice(0, 10);
    },

    /** 北京时间 HH:mm（用于判断当前已到的分时点） */
    _bjHHmm() {
        const d = this._bjNow();
        return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
    },

    /**
     * 计算北京时间当前已走过的交易分钟数（用于估算「只补缺失点」的 lmt）。
     * 交易时段 09:30-11:30 + 13:00-15:00，共 240 分钟；非交易时段钳位到边界。
     * @returns {number} 0~240 分钟
     */
    _bjTradeMinutes() {
        const hhmm = this._bjHHmm();
        const [h, m] = hhmm.split(':').map(Number);
        const mins = h * 60 + m;
        const openAM = 9 * 60 + 30, closeAM = 11 * 60 + 30;
        const openPM = 13 * 60, closePM = 15 * 60;
        if (mins < openAM) return 0;
        if (mins <= closeAM) return mins - openAM;
        if (mins < openPM) return 120;
        if (mins <= closePM) return 120 + (mins - openPM);
        return 240;
    },

    /** 当日增量缓存 key */
    _pointsCacheKey(date) {
        return this.POINTS_CACHE_PREFIX + (date || this._bjDate());
    },

    /**
     * 读取当日「题材-时间点」增量缓存；日期不符或无 localStorage 时返回空缓存
     * @param {string} date - 北京时间交易日
     * @returns {{date: string, codes: Object}} 缓存对象
     */
    _loadPointsCache(date) {
        const empty = { date: date || this._bjDate(), codes: Object.create(null) };
        try {
            if (typeof localStorage === 'undefined') return empty;
            const raw = localStorage.getItem(this._pointsCacheKey(empty.date));
            if (!raw) return empty;
            const parsed = JSON.parse(raw);
            // 缓存日期非当日（跨交易日）即失效重建
            if (!parsed || parsed.date !== empty.date || !parsed.codes) return empty;
            return parsed;
        } catch (e) { return empty; }
    },

    /**
     * 保存当日「题材-时间点」增量缓存，配额满时淘汰旧交易日缓存后重试一次
     * @param {{date: string, codes: Object}} cache - 缓存对象
     */
    _savePointsCache(cache) {
        try {
            if (typeof localStorage === 'undefined') return;
            const key = this._pointsCacheKey(cache.date);
            try {
                localStorage.setItem(key, JSON.stringify(cache));
            } catch (e) {
                // 清理其他交易日的增量缓存后重试
                const keys = [];
                for (let i = localStorage.length - 1; i >= 0; i--) {
                    const k = localStorage.key(i);
                    if (k && k.indexOf(this.POINTS_CACHE_PREFIX) === 0 && k !== key) keys.push(k);
                }
                keys.forEach(k => localStorage.removeItem(k));
                localStorage.setItem(key, JSON.stringify(cache));
            }
        } catch (e) { /* 存储不可用忽略，不影响取数 */ }
    },

    /**
     * 加载板块名称→代码映射（来自静态 sector_codes_{type}.json，0 次东财请求）
     * 已选择板块模式下据此只取已选板块代码，避免全量 clist 分页；失败返回 null 回退 clist。
     * @param {string} sectorType - industry/concept
     * @returns {Promise<Object|null>} { name: {code, changePct, turnoverYi} }
     */
    async _loadLocalCodeMap(sectorType) {
        if (this._localCodeMap[sectorType]) return this._localCodeMap[sectorType];
        try {
            const resp = await fetch(CONFIG.dataPath + 'sector_codes_' + sectorType + '.json');
            if (!resp.ok) return null;
            const payload = await resp.json();
            const list = (payload && payload.sectors) || [];
            if (!list.length) return null;
            const map = Object.create(null);
            for (const s of list) {
                if (s && s.name && s.code) {
                    map[s.name] = {
                        code: s.code,
                        changePct: s.change_pct || 0,
                        turnoverYi: s.turnover_yi || 0
                    };
                }
            }
            this._localCodeMap[sectorType] = map;
            console.log(`本地板块代码映射: ${Object.keys(map).length}个 (${sectorType})`);
            return map;
        } catch (e) {
            console.warn(`本地板块代码映射加载失败(${sectorType}):`, e.message);
            return null;
        }
    },

    /**
     * 传统JSONP直连请求
     * @param {string} url - 请求URL（不含callback参数）
     * @param {number} timeout - 超时时间(ms)
     * @returns {Promise<object>} 响应数据
     */
    _jsonpDirect(url, timeout = 10000) {
        return new Promise((resolve, reject) => {
            const callbackName = `em_callback_${++this._jsonpCounter}_${Date.now()}`;
            const script = document.createElement('script');
            let timer = null;

            // 清理函数
            const cleanup = () => {
                if (timer) clearTimeout(timer);
                delete window[callbackName];
                if (script.parentNode) script.parentNode.removeChild(script);
            };

            // 回调函数
            window[callbackName] = (data) => {
                cleanup();
                resolve(data);
            };

            // 超时处理
            timer = setTimeout(() => {
                cleanup();
                reject(new Error('JSONP request timeout'));
            }, timeout);

            // 添加callback参数
            const separator = url.includes('?') ? '&' : '?';
            script.src = `${url}${separator}cb=${callbackName}`;
            script.onerror = () => {
                cleanup();
                reject(new Error('JSONP script load error'));
            };

            document.head.appendChild(script);
        });
    },

    /**
     * 获取板块列表（含代码映射）
     * 东方财富API每次最多返回100条，需要分页获取全部板块
     * @param {string} sectorType - 板块类型 industry/concept
     * @returns {Promise<Array>} 板块列表 [{code, name, mainNetInflow, changePct, ...}]
     */
    async fetchSectorList(sectorType = 'industry') {
        const fs = this.SECTOR_FS_MAP[sectorType] || this.SECTOR_FS_MAP.industry;
        const allSectors = [];
        const codeMap = {};
        let page = 1;
        const pageSize = 100;  // API每次最多返回100条

        try {
            // 分页获取全部板块
            // 精简fields避免代理URL过长（代理对query string有长度限制，完整fields会502）
            while (true) {
                const url = `https://push2delay.eastmoney.com/api/qt/clist/get?pn=${page}&pz=${pageSize}&po=1&np=1&fltt=2&invt=2&fid=f62&fs=${fs}&fields=f12,f14,f3,f6,f62`;
                const resp = await this._jsonp(url);

                if (!resp || !resp.data || !resp.data.diff || resp.data.diff.length === 0) {
                    break;
                }

                const items = resp.data.diff;
                for (const item of items) {
                    const name = item.f14;
                    const code = item.f12;
                    codeMap[name] = code;

                    allSectors.push({
                        code: code,
                        name: name,
                        changePct: item.f3,
                        turnover: item.f6 || 0,          // 成交额（元）
                        turnoverYi: +((item.f6 || 0) / 1e8).toFixed(2),  // 成交额（亿元）
                        mainNetInflow: item.f62,
                        mainNetInflowYi: +(item.f62 / 1e8).toFixed(2),
                    });
                }

                // 已获取全部数据则退出
                const total = resp.data.total || 0;
                if (allSectors.length >= total || items.length < pageSize) {
                    break;
                }
                page++;
            }

            // 缓存映射（同时回填 _localCodeMap，供已选板块模式复用、避免重复 clist）
            this._sectorCodeMap[sectorType] = codeMap;
            const localMap = Object.create(null);
            allSectors.forEach(s => {
                localMap[s.name] = { code: s.code, changePct: s.changePct || 0, turnoverYi: s.turnoverYi || 0 };
            });
            this._localCodeMap[sectorType] = localMap;
            console.log(`获取板块列表: ${allSectors.length}个 (${sectorType})`);
            return allSectors;
        } catch (err) {
            console.error('获取板块列表失败:', err);
            return [];
        }
    },

    /**
     * 获取板块分时资金流数据（分钟级），带当日「题材-时间点」增量缓存
     * 东财 kline 的 lmt 取最近 N 个点；先按缓存已有点数与当前交易分钟数计算缺口，
     * 只请求缺失点数（+2 缓冲防边界错位），再把新点合并回缓存，已追平则 0 请求。
     * @param {string} sectorCode - 板块代码（如BK0478）
     * @param {number} limit - 最大返回条数（240）
     * @param {Object} cache - 当日增量缓存 {date, codes}，可选
     * @returns {Promise<Array>} 分时资金流 [{time, timeShort, mainInflow, ...}]
     */
    async fetchSectorFlowMinute(sectorCode, limit = 240, cache = null) {
        const cachedPoints = cache && cache.codes && cache.codes[sectorCode];
        const cachedCount = cachedPoints ? Object.keys(cachedPoints).length : 0;
        const expected = this._bjTradeMinutes();  // 当前北京时间已到的交易分钟数
        // 已追平当前交易分钟（且缓存点数已覆盖预期）：直接还原缓存，不发任何请求
        if (cachedCount > 0 && cachedCount >= expected) {
            return this._pointsToFlows(cachedPoints, cache.date);
        }
        // 只请求缺失的点（+2 缓冲）；盘前 expected=0 时退化为全量 limit
        const need = expected > 0 ? Math.min(limit, Math.max(2, expected - cachedCount + 2)) : limit;
        const secid = `90.${sectorCode}`;
        const url = `https://push2delay.eastmoney.com/api/qt/stock/fflow/kline/get?fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56,f57&secid=${secid}&klt=1&lmt=${need}`;

        try {
            const resp = await this._jsonp(url);
            if (!resp || !resp.data || !resp.data.klines) {
                return cachedCount > 0 ? this._pointsToFlows(cachedPoints, cache.date) : [];
            }

            // 解析klines: "2026-06-12 14:51,419255199.0,-214277921.0,-200206777.0,248181948.0,171073251.0"
            // 字段: 时间,主力净流入,超大单净流入,大单净流入,中单净流入,小单净流入
            const flows = resp.data.klines.map(line => {
                const parts = line.split(',');
                return {
                    time: parts[0],                              // "2026-06-12 14:51"
                    timeShort: parts[0].split(' ')[1] || parts[0], // "14:51"
                    mainInflow: +parts[1],                       // 主力净流入（元）
                    mainInflowYi: +(parts[1] / 1e8).toFixed(4),  // 亿元
                    hugeInflow: +parts[2],                       // 超大单净流入
                    bigInflow: +parts[3],                        // 大单净流入
                    mediumInflow: +parts[4],                     // 中单净流入
                    smallInflow: +parts[5],                      // 小单净流入
                };
            });
            // 合并到当日增量缓存（仅保存主力净流入亿元，体积最小）并返回完整序列
            if (cache) {
                const points = cache.codes[sectorCode] || (cache.codes[sectorCode] = Object.create(null));
                flows.forEach(f => { points[f.timeShort] = f.mainInflowYi; });
                return this._pointsToFlows(points, cache.date);
            }
            return flows;
        } catch (err) {
            console.error(`获取板块${sectorCode}分时资金流失败:`, err);
            return cachedCount > 0 ? this._pointsToFlows(cachedPoints, cache.date) : [];
        }
    },

    /** 将「timeShort → mainInflowYi」缓存点还原为分时资金流数组（按时间升序） */
    _pointsToFlows(points, date) {
        const d = date || this._bjDate();
        return Object.keys(points).sort().map(t => ({
            time: d + ' ' + t,
            timeShort: t,
            mainInflow: +(points[t] * 1e8),
            mainInflowYi: points[t]
        }));
    },

    /**
     * 批量获取多个板块的分时资金流数据
     * @param {Array<string>} sectorCodes - 板块代码列表
     * @param {number} limit - 每个板块返回数据条数
     * @param {number} concurrency - 并发请求数
     * @returns {Promise<Object>} {code: [flowData]}
     */
    async fetchBatchSectorFlow(sectorCodes, limit = 240, concurrency = 1, cache = null) {
        // 2026-12-24：改串行 + 连续失败早停，对齐后端 _export_intraday_from_eastmoney_impl——
        // 全局 _throttle 已保证请求间隔，并发无意义只会堆积；数据源整体限流时连续失败
        // EM_BATCH_FAIL_STREAK 个板块即中止，不再逐个跑完（避免几十次无效请求加剧限流）。
        // 新增当日增量缓存：已追平当前交易分钟的板块 0 请求，直接还原缓存
        const results = {};
        let failStreak = 0;
        for (const code of sectorCodes) {
            if (failStreak >= this.EM_BATCH_FAIL_STREAK) {
                console.warn(`东财分时连续失败${failStreak}个板块，判定数据源受限，提前中止批量拉取`);
                break;
            }
            try {
                const flows = await this.fetchSectorFlowMinute(code, limit, cache);
                results[code] = flows;
                failStreak = flows.length ? 0 : failStreak + 1;
            } catch (err) {
                results[code] = [];
                failStreak += 1;
            }
        }
        return results;
    },

    /**
     * 获取板块名称对应的代码
     * @param {string} sectorName - 板块名称
     * @param {string} sectorType - 板块类型
     * @returns {Promise<string|null>} 板块代码（如BK0478）
     */
    async getSectorCode(sectorName, sectorType = 'industry') {
        // 检查缓存
        if (this._sectorCodeMap[sectorType] && this._sectorCodeMap[sectorType][sectorName]) {
            return this._sectorCodeMap[sectorType][sectorName];
        }

        // 重新获取板块列表
        await this.fetchSectorList(sectorType);

        return this._sectorCodeMap[sectorType]?.[sectorName] || null;
    },

    /**
     * 构建与本地JSON数据格式兼容的分时图数据
     * 从东方财富API获取数据，转换为前端分时图组件所需格式
     * @param {string} sectorType - 板块类型
     * @param {number} topN - 取前N个板块
     * @returns {Promise<Object>} 分时图数据
     */
    async buildIntradayData(sectorType = 'industry', topN = 30, selectedNames = null) {
        // 2026-12-24：加载当日「题材-时间点」增量缓存（下个交易日前有效）
        const cache = this._loadPointsCache();
        let displaySectors;

        // 已选择板块模式：优先用静态 sector_codes 映射只取已选板块，跳过全量 clist 分页（省 4~5 次请求）
        // 若本地映射不全（如概念 sector_codes 仅 300 条、预设缺部分），仅拉一次 clist 补齐并回填内存映射，
        // 后续刷新即可 0 次 clist；且只对已选板块发 kline，绝不请求未选板块
        if (selectedNames && selectedNames.length > 0) {
            const codeMap = await this._loadLocalCodeMap(sectorType);
            const missing = codeMap
                ? selectedNames.filter(n => !codeMap[n])
                : selectedNames.slice();
            if (missing.length > 0) {
                const sectors = await this.fetchSectorList(sectorType);
                if (sectors.length) {
                    // 将 clist 结果合并进内存映射，避免下次刷新再拉 clist
                    const merged = codeMap || Object.create(null);
                    sectors.forEach(s => {
                        if (s && s.name && s.code) merged[s.name] = {
                            code: s.code, changePct: s.changePct || 0, turnoverYi: s.turnoverYi || 0
                        };
                    });
                    this._localCodeMap[sectorType] = merged;
                }
            }
            const finalMap = this._localCodeMap[sectorType] || Object.create(null);
            displaySectors = [];
            for (const name of selectedNames) {
                if (finalMap[name]) displaySectors.push({ name: name, ...finalMap[name] });
            }
        } else {
            // 未指定已选板块：按 topN 从 clist 排名取，单次上限 MAX_INTRADAY_SECTORS
            const sectors = await this.fetchSectorList(sectorType);
            displaySectors = sectors.slice(0, topN);
        }
        if (displaySectors.length > this.MAX_INTRADAY_SECTORS) {
            displaySectors = displaySectors.slice(0, this.MAX_INTRADAY_SECTORS);
        }

        // 2. 批量获取分时资金流（串行 + 连续失败早停 + 当日增量缓存：只请求缺失点）
        const codes = displaySectors.map(s => s.code);
        const flowData = await this.fetchBatchSectorFlow(codes, 240, 1, cache);
        this._savePointsCache(cache);

        // 3. 构建全局时间轴：取所有板块时间点的并集并升序排列（2026-12-30 修复）
        // 不能只取第一个有数据板块的 times：收盘后部分板块可能因限流失败退回当日增量缓存的
        // 上午短序列，若以首个板块为准，即使其余板块已拿到 15:00 完整数据，全局曲线仍停在上午。
        // 并集保证只要任一板块拿到最新时间点，整张图就能覆盖到最新；缺失点按 null 对齐。
        // 同时校验数据日期：开市前调用东方财富API会返回上一交易日的数据，
        // 此时不应当作今日数据展示，需返回null让前端显示"暂无分时数据"
        const timeSet = new Set();
        let flowDate = null;
        for (const code of codes) {
            const flows = flowData[code] || [];
            for (const f of flows) {
                if (f.timeShort) timeSet.add(f.timeShort);
            }
            if (!flowDate && flows.length > 0) {
                // flow.time格式为"2026-07-01 14:51"，提取日期部分
                flowDate = (flows[0].time || '').split(' ')[0] || null;
            }
        }
        const times = Array.from(timeSet).sort();

        if (times.length === 0) return null;

        // 日期校验：东财 flowDate 为北京时间日期，今日也按北京时间(+8h)取，
        // 避免北京 00:00-08:00 时 UTC 日期落后一天、把当日数据误判为旧数据
        const todayStr = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        if (flowDate && flowDate !== todayStr) {
            console.warn(`东方财富API返回的是${flowDate}的数据（非今日${todayStr}），可能开市前调用，忽略本次数据`);
            return null;
        }

        // 4. 构建每个板块的分时数据（klines返回的是累计主力净流入，直接使用）
        const sectorsData = displaySectors.map(sector => {
            const flows = flowData[sector.code] || [];
            const flowMap = {};
            flows.forEach(f => { flowMap[f.timeShort] = f.mainInflowYi; });

            const data = times.map(t => {
                const val = flowMap[t];
                return val !== undefined ? +val.toFixed(4) : null;
            });

            // 最后一个有效值作为最终值
            let finalValue = 0;
            for (let i = data.length - 1; i >= 0; i--) {
                if (data[i] !== null) {
                    finalValue = data[i];
                    break;
                }
            }

            return {
                name: sector.name,
                data: data,
                final_value: +finalValue.toFixed(2),
                change_pct: sector.changePct || 0,
                turnover_yi: sector.turnoverYi || 0
            };
        });

        // 按最终值降序排列
        sectorsData.sort((a, b) => b.final_value - a.final_value);

        // 5. 构建兼容格式（date 与校验口径一致，用北京时间）
        const today = new Date();
        const dateStr = new Date(today.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);

        return {
            update_time: today.toLocaleString('zh-CN'),
            date: dateStr,
            indicator: '今日',
            sector_type: sectorType === 'industry' ? '行业资金流' : '概念资金流',
            times: times,
            sectors: sectorsData,
            source: 'eastmoney'  // 标记数据来源
        };
    },

    /**
     * 构建与本地JSON数据格式兼容的实时排名数据
     * @param {string} sectorType - 板块类型
     * @returns {Promise<Object>} 实时排名数据
     */
    async buildRealtimeData(sectorType = 'industry', selectedNames = null) {
        const sectors = await this.fetchSectorList(sectorType);
        if (sectors.length === 0) return null;

        // 按已选板块名称过滤
        const displaySectors = selectedNames && selectedNames.length > 0
            ? sectors.filter(s => selectedNames.includes(s.name))
            : sectors;

        const today = new Date();

        return {
            update_time: today.toLocaleString('zh-CN'),
            indicator: '今日',
            sector_type: sectorType === 'industry' ? '行业资金流' : '概念资金流',
            sectors: displaySectors.map(s => ({
                name: s.name,
                main_net_inflow_yi: s.mainNetInflowYi,
                change_pct: s.changePct,
                turnover_yi: s.turnoverYi,
                // 净流入占成交额比例 = 净流入 / 成交额 * 100
                main_net_inflow_pct: (s.turnoverYi && s.turnoverYi > 0)
                    ? +(s.mainNetInflowYi / s.turnoverYi * 100).toFixed(2)
                    : 0
            })),
            source: 'eastmoney'
        };
    }
};
