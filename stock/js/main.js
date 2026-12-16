/**
 * 主程序入口
 * 协调API、计算器、渲染器、自选模块，处理用户交互
 *
 * 新流程：
 * 1. 检查识别结果缓存（当日有效）
 * 2. 无缓存时：获取阶段涨幅候选股票 → 获取K线 → 计算异动 → 缓存结果
 * 3. 有缓存时：直接渲染缓存结果
 * 4. 点击刷新：清空缓存，强制重新获取
 *
 * 页面结构（左侧菜单栏四页）：
 * - market：市场行情（TODO16.3双子tab：市场异动=全量按风险降序 / 关注异动=自定义监控个股）
 * - fupan：每日复盘（Fupan模块，四子tab：大盘/板块轮动/涨跌停/评分预测）
 * - watchlist：自选（Watchlist模块，分组栏+浏览列表+查询异动列，CSV导入导出+搜索）
 * - settings：设置（原顶部设置弹窗迁入）
 * - tab切换状态持久化：进入首页时恢复最后一次选中的tab
 *
 * TODO16.3.1数据策略：市场异动显示全部结果（不再按onlyRisk过滤）按风险降序；
 * 超过涨停限制的仅title提示（取消删除线）；默认提前天数10天（T+0~T+9，对齐异动查查）
 */
const App = (function () {

    // 默认配置
    const DEFAULT_CONFIG = {
        topN: 50,               // 每个榜单获取数量
        forwardDays: 10,        // 提前天数（TODO44：默认10天 T+0~T+9，对齐异动查查逐日预测）
        autoRefresh: 0,         // 自动刷新间隔(秒)，0=关闭（默认不自动刷新）
        concurrency: 2,         // API并发数
        realtimeCalc: false     // TODO45.2：当日实时价计算开关（默认关=用已收盘/所选日收盘价；开=盘中取实时价计算）
    };

    // 左侧菜单tab持久化key
    const ACTIVE_TAB_KEY = 'unusual_active_tab';

    // 市场行情页二级tab持久化key（TODO16.3：all=市场异动 / focus=关注异动）
    const MKT_SUB_KEY = 'unusual_market_sub';

    // 自定义监控股票持久化key（关注异动tab搜索添加，即"关注异动"监控列表）
    const CUSTOM_MONITOR_KEY = 'unusual_custom_monitor';

    // 运行状态
    let config = { ...DEFAULT_CONFIG };
    let autoRefreshTimer = null;
    let isLoading = false;
    let pendingRerun = false; // 运行中收到自定义监控增删请求时，本轮结束后补跑一次
    let selectedDate = null; // 用户选择的日期（YYYY-MM-DD），null=自动
    let marketSub = 'focus'; // 异动监控页当前二级tab（focus=关注异动放最前 / all=市场异动，TODO19.2）
    let lastResults = [];    // 最近一次全量分析结果（含isCustom标记，双视图过滤渲染用）
    let lastTargetDate = null; // 最近一次渲染目标交易日（二级tab切换重渲染用）
    let lastAsOfDate = null;   // 最近一次K线截断日（as-of，TODO49增量判断用）
    let lastTradeDayOffset = null; // 最近一次交易日偏移（TODO49增量判断用）
    let lastResultMeta = null; // 最近一次结果缓存meta（TODO49增量覆盖写回用）

    /**
     * 从localStorage加载配置
     */
    function loadConfig() {
        try {
            const saved = localStorage.getItem('unusual_config');
            if (saved) {
                const parsed = JSON.parse(saved);
                // 配置迁移：旧版默认的forwardDays(<=8，历史默认8/5/4)一次性升级为10（TODO44对齐异动查查）
                if (parsed.forwardDays && parsed.forwardDays <= 8) {
                    parsed.forwardDays = 10;
                }
                // onlyRisk配置废弃（TODO16.3.1改为全量显示），忽略旧值
                delete parsed.onlyRisk;
                config = { ...DEFAULT_CONFIG, ...parsed };
            }
        } catch (e) {
            config = { ...DEFAULT_CONFIG };
        }
        // TODO30.2：把并发数同步给API层（槽预约节流的分母：槽间距=请求间隔/并发流数）
        StockAPI.setRequestConcurrency(config.concurrency);
    }

    /**
     * 保存配置到localStorage
     */
    function saveConfig() {
        try {
            localStorage.setItem('unusual_config', JSON.stringify(config));
        } catch (e) {
            console.warn('保存配置失败:', e);
        }
    }

    // ============================================================
    // 自定义监控股票（异动监控页搜索添加，置顶显示，可删除）
    // ============================================================

    /**
     * 读取自定义监控股票列表
     * @returns {Array} [{code, name, market, addedAt}]
     */
    function getCustomMonitors() {
        try {
            const raw = localStorage.getItem(CUSTOM_MONITOR_KEY);
            const list = raw ? JSON.parse(raw) : [];
            return Array.isArray(list) ? list : [];
        } catch (e) {
            console.warn('读取自定义监控失败:', e.message);
            return [];
        }
    }

    /**
     * 保存自定义监控股票列表
     */
    function saveCustomMonitors(list) {
        try {
            localStorage.setItem(CUSTOM_MONITOR_KEY, JSON.stringify(list));
        } catch (e) {
            console.warn('保存自定义监控失败:', e.message);
        }
    }

    /**
     * 添加自定义监控股票
     * @param {string} code - 股票代码
     * @param {string} name - 股票名称
     * @param {number} market - 市场编号（0=深/北，1=沪）
     */
    function addCustomMonitor(code, name, market) {
        if (!code || getCustomMonitors().some(s => s.code === code)) return false;
        const list = getCustomMonitors();
        list.push({ code: code, name: name, market: market, addedAt: Date.now() });
        saveCustomMonitors(list);
        // 注意：不清结果缓存——若已有已完成结果且日期上下文一致，增量计算会复用并覆盖写回；
        // 仅当增量不可行回退全量 run(false) 时（见 addCustomMonitorIncremental）才清缓存，
        // 避免命中旧缓存导致新增股丢失。K线缓存始终保留避免重复拉取。
        rerunAfterCustomChange();
        return true;
    }

    /**
     * 移除自定义监控股票（表格操作列移除按钮回调，Renderer转发）
     * @param {string} code - 股票代码
     */
    function removeCustomMonitor(code) {
        const list = getCustomMonitors();
        const stock = list.find(s => s.code === code);
        if (!stock) return false;
        if (!confirm('确定移除自定义监控 ' + stock.name + '（' + code + '）？')) return false;
        const idx = list.indexOf(stock);
        list.splice(idx, 1);
        saveCustomMonitors(list);
        // TODO41补：仅从已渲染结果移除该行，不重拉K线/不重算整表
        StockAPI.clearResultCache();
        removeCustomMonitorsFromView([code]);
        return true;
    }

    /**
     * TODO27.1：批量移除自定义监控（关注异动 sub tab 多选后"批量移除"按钮触发）
     * 一次确认，一次持久化，一次重渲染（比逐只删高效）
     * @param {string[]} codes - 股票代码数组
     */
    function removeCustomMonitorBatch(codes) {
        if (!codes || !codes.length) return 0;
        const list = getCustomMonitors();
        const before = list.length;
        // 一次确认（批量时比逐只 confirm 高效）
        const matches = list.filter(s => codes.includes(s.code));
        if (!matches.length) return 0;
        if (!confirm(`确定批量移除 ${matches.length} 只关注异动股票？\n`
            + matches.map(s => `  · ${s.name}（${s.code}）`).join('\n'))) return 0;
        const newList = list.filter(s => !codes.includes(s.code));
        saveCustomMonitors(newList);
        // TODO41补：仅从已渲染结果剔除被移除的自定义行，不重拉K线/不重算整表
        StockAPI.clearResultCache();
        removeCustomMonitorsFromView(codes);
        return before - newList.length;
    }

    /**
     * 自定义监控增删后重新分析渲染（运行中则等本轮结束后补跑）
     * TODO49：新增关注时改为增量计算（只算新股票并插入），不再整表重拉重算
     */
    function rerunAfterCustomChange() {
        if (isLoading) {
            pendingRerun = true;
        } else {
            addCustomMonitorIncremental();
        }
    }

    /**
     * TODO49：新增关注异动股票时「增量计算」——只拉取并计算新股票，插入已有结果，
     * 不重拉/重算其余已计算好的股票（原 rerunAfterCustomChange 直接 run(false) 会整表刷新）。
     * 前提：已有一次完成的 run 结果且日期上下文（targetDate/as-of/offset）与上次一致；
     * 否则安全回退到全量 run(false)。已存在于市场候选结果中的新股仅补 isCustom 标记，不重复计算。
     */
    async function addCustomMonitorIncremental() {
        // 1. 校验可增量：已有结果 + 当前日期上下文与上次一致
        if (!lastResults.length) {
            console.log('无既有结果，增量不可行，回退全量重算');
            StockAPI.clearResultCache();
            return run(false);
        }
        let targetDate, asOfDate, tradeDayOffset;
        try {
            await TradingCalendar.ensureHolidaysLoaded();
            targetDate = selectedDate
                ? TradingCalendar.getNearestTradeDate(selectedDate)
                : TradingCalendar.getTargetTradeDate();
            asOfDate = computeAsOfDate();
            tradeDayOffset = TradingCalendar.getTradeDayOffset(asOfDate, targetDate);
        } catch (e) {
            console.warn('增量计算日期推导失败，回退全量:', e.message);
            StockAPI.clearResultCache();
            return run(false);
        }
        if (targetDate !== lastTargetDate || asOfDate !== lastAsOfDate
                || tradeDayOffset !== lastTradeDayOffset) {
            console.log('日期上下文变化，增量不可行，回退全量重算');
            StockAPI.clearResultCache();
            return run(false);
        }

        // 2. 区分：已在 lastResults 中的（市场候选）仅补 isCustom；其余为真正新增需计算
        const customCodeSet = new Set(getCustomMonitors().map(s => s.code));
        const trulyNew = [];
        getCustomMonitors().forEach(s => {
            const existing = lastResults.find(r => r.code === s.code);
            if (existing) {
                existing.isCustom = true; // 已算过，仅标记为关注，不重算
            } else {
                trulyNew.push(s);
            }
        });
        if (!trulyNew.length) {
            renderActiveMarketView(targetDate);
            return;
        }

        // 3. 立即插入占位行（关注异动tab先显示"计算中"），其余结果保持不动
        const placeholders = buildPendingRows(trulyNew, targetDate);
        lastResults = lastResults.concat(placeholders);
        renderActiveMarketView(targetDate);

        // 4. 仅计算真正新增的股票
        isLoading = true;
        const btnRefresh = document.getElementById('btnRefresh');
        if (btnRefresh) btnRefresh.disabled = true;
        try {
            const newStockObjs = trulyNew.map(s => ({
                code: s.code, name: s.name, market: s.market,
                secid: s.market + '.' + s.code, price: 0, changePercent: 0,
                gain5d: 0, source: '自定义'
            }));
            Renderer.showLoading('正在获取K线数据... (0/' + newStockObjs.length + ')', true);
            const klineMap = await StockAPI.batchGetKline(
                newStockObjs.map(s => s.secid), config.concurrency,
                (c, t) => Renderer.updateProgress(c, t)
            );
            Renderer.showLoading('正在获取基准指数数据...', true);
            const indexKlineMap = await StockAPI.getBenchmarkIndices(newStockObjs, 40);

            // 与 run 一致：K线/指数K线截断到 as-of（含）
            const truncateTo = (bars, dateStr) => {
                if (!bars || !dateStr) return bars;
                const out = bars.filter(b => b.date <= dateStr);
                return out.length ? out : bars;
            };
            if (asOfDate) {
                newStockObjs.forEach(s => {
                    const k = klineMap.get(s.secid);
                    if (k) klineMap.set(s.secid, truncateTo(k, asOfDate));
                });
                indexKlineMap.forEach((bars, secid) =>
                    indexKlineMap.set(secid, truncateTo(bars, asOfDate)));
            }

            const computed = UnusualCalculator.analyzeStocks(
                newStockObjs, klineMap, indexKlineMap, config.forwardDays, false, tradeDayOffset
            );
            const computedCodes = new Set(computed.map(r => r.code));
            computed.forEach(r => {
                if (customCodeSet.has(r.code)) r.isCustom = true;
                const idx = lastResults.findIndex(x => x.code === r.code && x.__pending);
                const plain = lastResults.findIndex(x => x.code === r.code);
                if (idx >= 0) lastResults[idx] = r;       // 替换占位
                else if (plain >= 0) lastResults[plain] = r;
                else lastResults.push(r);
            });
            // 清理计算失败的占位行（K线缺失→analyzeStocks跳过），避免"计算中"卡死
            const trulyNewCodes = new Set(trulyNew.map(s => s.code));
            lastResults = lastResults.filter(r =>
                !(r.__pending && r.isCustom && trulyNewCodes.has(r.code) && !computedCodes.has(r.code)));
            // 覆盖写回结果缓存（沿用上次 meta，避免下次缓存命中丢新增股）
            if (lastResultMeta) {
                StockAPI.setResultCache(lastResults, lastResultMeta);
            }
            renderActiveMarketView(targetDate);
            updateDataInfo(lastResults, targetDate);
        } catch (e) {
            console.error('增量计算异常:', e);
            Renderer.showError('新增股票计算失败: ' + e.message);
        } finally {
            isLoading = false;
            if (btnRefresh) btnRefresh.disabled = false;
        }
    }

    /**
     * TODO41补：从已渲染结果中移除指定自定义监控行（轻量，不重拉K线、不重算整表）
     * 直接过滤内存中的 lastResults 并重渲染当前视图，保留其余已完成的计算结果，
     * 解决"移除后整个列表清空、又重新触发取数与计算"的问题。
     * 注意：调用方需配套 clearResultCache()，避免后续 run(false) 命中旧缓存时
     * 把已移除股票（仍带 isCustom 标记）"复活"回关注异动列表。
     * @param {string[]} codes - 被移除的股票代码
     */
    function removeCustomMonitorsFromView(codes) {
        if (!codes || !codes.length) return;
        const set = new Set(codes);
        lastResults = lastResults.filter(r => !(r.isCustom && set.has(r.code)));
        renderActiveMarketView();
    }

    /**
     * 初始化市场行情页搜索框（添加关注异动监控股票，共用StockSearch组件）
     * TODO16.3：搜索添加即"关注异动"，添加成功自动切到关注异动tab查看
     */
    function initMarketSearch() {
        StockSearch.create({
            inputId: 'mktSearchInput',
            dropdownId: 'mktSearchDropdown',
            isExists: (code) => getCustomMonitors().some(s => s.code === code),
            onPick: (item) => {
                if (addCustomMonitor(item.code, item.name, item.market)) {
                    console.log('已添加关注异动监控:', item.name, item.code);
                    // 添加成功切到关注异动tab立即查看（新增触发重算，切换本身也会重渲染）
                    switchMarketSub('focus');
                }
            }
        });
    }

    /**
     * 初始化设置面板的值
     */
    function initSettingsUI() {
        document.getElementById('settingTopN').value = config.topN;
        document.getElementById('settingForwardDays').value = config.forwardDays;
        document.getElementById('settingAutoRefresh').value = config.autoRefresh;
        document.getElementById('settingRealtimeCalc').checked = !!config.realtimeCalc;
        document.getElementById('settingRequestInterval').value = StockAPI.getRequestInterval();
        if (typeof FupanData !== 'undefined' && FupanData.getRealtimeInterval) {
            document.getElementById('settingFpRealtimeInterval').value = FupanData.getRealtimeInterval();
        }

        // 代理配置
        const proxyConfig = StockAPI.getProxyConfig();
        document.getElementById('settingProxyUrl').value = proxyConfig.primaryUrl || '';
        document.getElementById('settingBackupProxy').value = (proxyConfig.backupUrls || []).join('\n');
        document.getElementById('settingProxyToken').value = proxyConfig.token || '';
        document.getElementById('currentMode').textContent = StockAPI.getRequestMode();

        // 本地缓存配置 + 占用统计
        const cacheConfig = StockAPI.getCacheConfig();
        document.getElementById('settingCacheCapacity').value = cacheConfig.capacity;
        document.getElementById('settingCacheDays').value = cacheConfig.marketKeepDays;
        updateCacheStats();
    }

    /**
     * 从设置面板读取配置
     */
    function readSettingsUI() {
        config.topN = parseInt(document.getElementById('settingTopN').value) || DEFAULT_CONFIG.topN;
        config.forwardDays = parseInt(document.getElementById('settingForwardDays').value) || DEFAULT_CONFIG.forwardDays;
        config.autoRefresh = parseInt(document.getElementById('settingAutoRefresh').value) || 0;
        config.realtimeCalc = document.getElementById('settingRealtimeCalc').checked;

        // 请求间隔
        const intervalVal = parseInt(document.getElementById('settingRequestInterval').value) || 500;
        StockAPI.setRequestInterval(intervalVal);

        // TODO51：复盘实时直连刷新间隔（分钟）
        if (typeof FupanData !== 'undefined' && FupanData.setRealtimeInterval) {
            FupanData.setRealtimeInterval(parseInt(document.getElementById('settingFpRealtimeInterval').value, 10));
        }

        // 校验范围
        config.topN = Math.max(10, Math.min(200, config.topN));
        config.forwardDays = Math.max(1, Math.min(10, config.forwardDays));
        config.autoRefresh = Math.max(0, Math.min(600, config.autoRefresh));

        // 代理配置
        const proxyUrl = document.getElementById('settingProxyUrl').value.trim();
        const backupText = document.getElementById('settingBackupProxy').value.trim();
        const proxyToken = document.getElementById('settingProxyToken').value.trim();

        const backupUrls = backupText
            ? backupText.split('\n').map(u => u.trim()).filter(u => u)
            : [];

        StockAPI.setProxyConfig({
            primaryUrl: proxyUrl,
            backupUrls: backupUrls,
            token: proxyToken
        });

        // 本地缓存配置（容量缩小时StockAPI内部立即触发LRU淘汰）
        StockAPI.setCacheConfig({
            capacity: parseInt(document.getElementById('settingCacheCapacity').value) || 500,
            marketKeepDays: parseInt(document.getElementById('settingCacheDays').value) || 5
        });
        updateCacheStats();
    }

    /**
     * 计算数据截止日(as-of)（TODO45.2/45.4：计算与展示均基于该日收盘价）
     * - 选了历史日期 → 该日期（历史快照）
     * - 未选 + 勾选"当日实时价计算" + 今日是交易日 → 今日
     * - 未选 + 默认 → 最近已收盘交易日（今日未收盘则退到上一交易日）
     * 与 run 内联逻辑保持一致，供 TODO49 增量计算复用。
     * @returns {string} YYYY-MM-DD
     */
    function computeAsOfDate() {
        if (selectedDate) {
            return TradingCalendar.getNearestTradeDate(selectedDate);
        }
        if (config.realtimeCalc && TradingCalendar.isTradingDay(new Date())) {
            return TradingCalendar.getLatestTradeDate();
        }
        return TradingCalendar.isMarketClosed()
            ? TradingCalendar.getLatestTradeDate()
            : (TradingCalendar.getPreviousTradeDate(new Date(), 1) || TradingCalendar.getLatestTradeDate());
    }

    /**
     * 生成自定义监控股票的占位行（TODO30.1）
     * 主流程：用监控列表构造带 __pending 标记的最小结构行，让 renderTable 立即渲染
     * "计算中"占位；K线获取+异动计算完成后由 renderActiveMarketView 全量覆盖
     * @param {Array} customs - 自定义监控股票列表 [{code, name, market}]
     * @param {string} targetDate - 目标交易日（表头日期用）
     * @returns {Array} 占位行数组（结构兼容renderTable，空字段均有容错）
     */
    function buildPendingRows(customs, targetDate) {
        return customs.map(s => ({
            code: s.code,
            name: s.name,
            date: targetDate,
            price: 0,
            prevClose: 0,
            changePercent: 0,
            limitUpRate: 0.1,
            isCustom: true,
            __pending: true,       // renderer识别此标记：异动类型/触发列显示"计算中"
            dominantRule: '__pending',
            rules: [{
                ruleName: '__pending',
                tagClass: '',
                triggered: false,
                currentGain: null,
                trendDays: 0,
                triggers: [],        // 空数组→触发值列全部显示"--"
                displayTriggers: []
            }]
        }));
    }

    /**
     * 主流程：检查缓存 → 获取候选股票 → 获取K线 → 计算异动 → 渲染结果
     * @param {boolean} forceRefresh - 是否强制刷新（清空缓存）
     */
    async function run(forceRefresh = false) {
        if (isLoading) return;
        isLoading = true;

        const btnRefresh = document.getElementById('btnRefresh');
        btnRefresh.disabled = true;

        try {
            // 确保交易日历数据已加载
            await TradingCalendar.ensureHolidaysLoaded();

            // 计算交易日偏移量
            let targetDate;
            if (selectedDate) {
                // 用户选择了日期，取该日期对应的最近交易日
                targetDate = TradingCalendar.getNearestTradeDate(selectedDate);
            } else {
                targetDate = TradingCalendar.getTargetTradeDate();
            }
            const latestTradeDate = TradingCalendar.getLatestTradeDate();

            // TODO45.2/45.4：数据截止日(as-of)——计算与展示均基于该日收盘价，不用最新价
            // 复用 computeAsOfDate()（与增量计算路径一致）
            const asOfDate = computeAsOfDate();
            // TODO45.5：偏移量基于"数据截止日→目标交易日"（K线已按 as-of 截断，故最新日=as-of），
            //   供计算器把展示第d列平移到目标交易日+d。
            const tradeDayOffset = TradingCalendar.getTradeDayOffset(asOfDate, targetDate);

            console.log(`目标交易日: ${targetDate}, K线最新日: ${latestTradeDate}, as-of: ${asOfDate}, 偏移: ${tradeDayOffset}`);

            // 强制刷新时清空所有缓存
            if (forceRefresh) {
                StockAPI.clearAllCache();
            }

            // 第0步：检查识别结果缓存（TODO20：带K线日期/收盘后/offset三重判定）
            if (!forceRefresh) {
                const cacheWrap = StockAPI.getResultCache();
                if (cacheWrap && cacheWrap.data && cacheWrap.data.length > 0) {
                    const meta = cacheWrap.meta || {};
                    // 缓存时效三条件：
                    // 1) K线最新日与目标交易日的 offset 一致（否则切了日期仍返回旧数据）
                    // 2) K线最新日 == latestTradeDate（否则缓存是更早拉的）
                    // 3) 已收盘后获取 or latestTradeDate < today（历史交易日无盘中问题）
                    const klineDateOk = meta.klineLatestDate === asOfDate;
                    const offsetOk = meta.tradeDayOffset === tradeDayOffset;
                    const afterClose = meta.capturedAfterClose || asOfDate !== TradingCalendar.formatDate(new Date());
                    if (klineDateOk && offsetOk && afterClose) {
                        console.log('使用缓存结果，共' + cacheWrap.data.length + '只（meta=' + JSON.stringify(meta) + '）');
                        lastResults = cacheWrap.data;
                        lastResultMeta = meta;
                        lastTargetDate = targetDate;
                        lastAsOfDate = asOfDate;
                        lastTradeDayOffset = tradeDayOffset;
                        renderActiveMarketView(targetDate);
                        updateDataInfo(cacheWrap.data, targetDate);
                        return;
                    } else {
                        console.log('缓存条件不全，重新拉取（klineDateOk=' + klineDateOk + ', offsetOk=' + offsetOk + ', afterClose=' + afterClose + ', meta=' + JSON.stringify(meta) + '）');
                        StockAPI.clearResultCache();
                    }
                }
            }

            // 第1步：获取阶段涨幅候选股票
            Renderer.showLoading('正在获取阶段涨幅排行...');
            const stocks = await StockAPI.getCandidateStocks(config.topN);

            // 合并自定义监控股票（已在候选中的不重复拉取，isCustom标记在结果阶段补）
            const customs = getCustomMonitors();
            const candidateCodes = new Set(stocks.map(s => s.code));
            const customStocks = customs
                .filter(s => !candidateCodes.has(s.code))
                .map(s => ({
                    code: s.code,
                    name: s.name,
                    market: s.market,
                    secid: s.market + '.' + s.code,
                    price: 0,
                    changePercent: 0,
                    gain5d: 0,
                    source: '自定义'
                }));
            const allStocks = stocks.concat(customStocks);

            if (allStocks.length === 0) {
                Renderer.renderEmpty('未获取到候选股票数据，可能非交易时间');
                return;
            }

            console.log(`候选股票: ${stocks.length}只${customStocks.length > 0 ? `，自定义监控追加${customStocks.length}只` : ''}`);

            // TODO30.1：关注股票占位渲染——K线批量获取是慢环节（百只串行需数分钟），
            // 关注异动tab先用监控列表渲染"计算中"占位行让用户立刻看到列表，
            // 异动计算完成后 renderActiveMarketView 全量覆盖；市场异动tab数据本就需全量等待，保持loading。
            // 占位显示期间后续showLoading均传keepTable=true，避免切回loading视图覆盖占位行
            const pendingShown = (marketSub === 'focus' && customs.length > 0);
            if (pendingShown) {
                Renderer.renderTable(buildPendingRows(customs, targetDate), config.forwardDays, targetDate);
            }

            // 第2步：批量获取K线数据（只对候选股票请求，大幅减少请求量）
            Renderer.showLoading('正在获取K线数据... (0/' + allStocks.length + ')', pendingShown);
            const klineMap = await StockAPI.batchGetKline(
                allStocks.map(s => s.secid),
                config.concurrency,
                (completed, total) => Renderer.updateProgress(completed, total)
            );

            // 第2.5步：获取基准指数K线数据（用于偏离值计算）
            Renderer.showLoading('正在获取基准指数数据...', pendingShown);
            const indexKlineMap = await StockAPI.getBenchmarkIndices(allStocks, 40);
            console.log('基准指数获取完成:', Array.from(indexKlineMap.keys()).join(', '));

            // TODO45.2/45.4：把个股K线与基准指数K线都截断到 asOfDate（含），
            // 保证偏离值/触发值基于该日收盘价计算，而非盘中实时价或所选日之后的最新价。
            const truncateTo = (bars, dateStr) => {
                if (!bars || !dateStr) return bars;
                const out = bars.filter(b => b.date <= dateStr);
                return out.length ? out : bars;
            };
            if (asOfDate) {
                allStocks.forEach(s => {
                    const k = klineMap.get(s.secid);
                    if (k) klineMap.set(s.secid, truncateTo(k, asOfDate));
                });
                indexKlineMap.forEach((bars, secid) => {
                    indexKlineMap.set(secid, truncateTo(bars, asOfDate));
                });
            }

            // 第3步：计算异动分析（传入指数K线数据和交易日偏移量）
            // TODO16.3.1：全量分析不做风险过滤（市场异动tab显示全部按风险降序，
            // 关注异动tab单独过滤自定义监控股），双视图在渲染阶段分流
            Renderer.showLoading('正在计算异动分析...', pendingShown);
            const results = UnusualCalculator.analyzeStocks(
                allStocks,
                klineMap,
                indexKlineMap,
                config.forwardDays,
                false,
                tradeDayOffset
            );

            // 标记自定义监控行（关注异动tab数据源）
            const customCodeSet = new Set(customs.map(s => s.code));
            results.forEach(r => { if (customCodeSet.has(r.code)) r.isCustom = true; });

            // 第4步：缓存识别结果（TODO20：附带K线日期/offset/收盘后判定，保证切日期/盘前盘中不命中旧缓存）
            if (results.length > 0) {
                const klineDate = asOfDate || results[0].date || latestTradeDate;
                const capturedAfterClose = TradingCalendar.isMarketClosed();
                const meta = {
                    klineLatestDate: klineDate,
                    tradeDayOffset: tradeDayOffset,
                    capturedAfterClose: capturedAfterClose
                };
                StockAPI.setResultCache(results, meta);
                // 记录上下文供 TODO49 增量计算判断与缓存覆盖写回
                lastResultMeta = meta;
            }
            lastResults = results;
            lastTargetDate = targetDate;
            lastAsOfDate = asOfDate;
            lastTradeDayOffset = tradeDayOffset;

            // 第5步：按当前二级tab渲染（市场异动=全量除自定义 / 关注异动=仅自定义）
            renderActiveMarketView(targetDate);

            // 更新数据日期和请求模式
            updateDataInfo(results, targetDate);

        } catch (error) {
            console.error('运行异常:', error);
            Renderer.showError('数据加载失败: ' + error.message);
        } finally {
            isLoading = false;
            btnRefresh.disabled = false;
        }
    }

    /**
     * 更新数据日期和请求模式信息
     * @param {Array} results - 分析结果
     * @param {string} targetDate - 目标交易日
     */
    function updateDataInfo(results, targetDate) {
        const dataDate = document.getElementById('dataDate');
        const mode = StockAPI.getRequestMode();

        const klineDate = results.length > 0 ? results[0].date : '--';
        let dateHtml = `K线日期: ${klineDate}`;

        // 如果目标交易日与K线日期不同，显示目标交易日
        if (targetDate && targetDate !== klineDate) {
            dateHtml += ` → 目标: ${targetDate}`;
        }

        // 如果用户选择了日期且不是交易日，提示实际交易日
        if (selectedDate && selectedDate !== targetDate) {
            dateHtml += ` <span style="color:#f59e0b;margin-left:4px">(${selectedDate}非交易日)</span>`;
        }

        dateHtml += ` <span style="color:#3b82f6;margin-left:8px">[${mode}]</span>`;
        dataDate.innerHTML = dateHtml;
        dataDate.style.color = '';
    }

    // ============================================================
    // 市场行情页二级tab（TODO16.3：市场异动 / 关注异动）
    // ============================================================

    /**
     * 渲染当前二级tab对应的视图（基于lastResults过滤，无需重新计算）
     * 主流程：市场异动=全量结果剔除自定义监控股（按风险降序，即urgency升序）
     *        → 关注异动=仅自定义监控股（个股异动空间展示）
     * @param {string} [targetDate] 目标交易日（缺省用lastTargetDate）
     */
    function renderActiveMarketView(targetDate) {
        if (targetDate) lastTargetDate = targetDate;
        if (!lastResults.length) {
            Renderer.renderEmpty(marketSub === 'focus'
                ? '暂无关注异动股票，请通过右上角搜索添加个股监控'
                : '当前无股票接近异动线');
            return;
        }
        const rows = marketSub === 'focus'
            ? lastResults.filter(r => r.isCustom)
            : lastResults.filter(r => !r.isCustom);
        if (!rows.length) {
            Renderer.renderEmpty(marketSub === 'focus'
                ? '暂无关注异动股票，请通过右上角搜索添加个股监控'
                : '当前无股票接近异动线');
            return;
        }
        Renderer.renderTable(rows, config.forwardDays, lastTargetDate);
    }

    /**
     * 切换异动监控页二级tab（TODO19.2：关注异动放最前 + 切市场异动时缓存时效弹窗确认）
     * 主流程：更新按钮态+持久化 → 基于已有结果重渲染视图 → 上报子tab变化（URL hash同步）
     * @param {string} sub - all=市场异动 / focus=关注异动
     * @param {boolean} [notify=true] 是否上报subchange（初始化恢复时不触发）
     */
    function switchMarketSub(sub, notify = true) {
        if (sub !== 'all' && sub !== 'focus') return;
        marketSub = sub;
        try {
            localStorage.setItem(MKT_SUB_KEY, sub);
        } catch (e) { /* 忽略 */ }
        document.querySelectorAll('[data-mkt-sub]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mktSub === sub);
        });

        // TODO19.2：切到"市场异动"tab时，如果缓存已过时且在盘中，弹窗确认是否刷新
        if (sub === 'all' && lastResults.length && !TradingCalendar.isMarketClosed()) {
            const cacheWrap = StockAPI.getResultCache();
            if (cacheWrap) {
                const meta = cacheWrap.meta || {};
                const latestTradeDate = TradingCalendar.getLatestTradeDate();
                const todayStr = TradingCalendar.formatDate(new Date());
                // 缓存是盘中拉的 + K线不是收盘定型 → 提示刷新
                if (!meta.capturedAfterClose && meta.klineLatestDate !== latestTradeDate) {
                    const ok = window.confirm('当前数据为盘中更新（未收盘定型），是否刷新获取最新K线？');
                    if (ok) {
                        run(true);
                        return;
                    }
                }
            }
        }

        renderActiveMarketView();
        if (notify) {
            document.dispatchEvent(new CustomEvent('dailystock:subchange', {
                detail: { page: 'market', sub }
            }));
        }
    }

    /**
     * 初始化市场行情页二级tab（绑定点击+恢复持久化状态）
     */
    function initMarketSubTabs() {
        document.querySelectorAll('[data-mkt-sub]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (btn.dataset.mktSub !== marketSub) switchMarketSub(btn.dataset.mktSub);
            });
        });
        let saved = 'all';
        try {
            saved = localStorage.getItem(MKT_SUB_KEY) || 'all';
        } catch (e) { /* 忽略 */ }
        switchMarketSub(saved === 'focus' ? 'focus' : 'all', false);
    }

    /**
     * 查询个股异动空间（TODO16.1：自选列表"查询异动"列入口）
     * 主流程：加入关注监控（已存在跳过）→ 切市场行情页-关注异动tab展示其异动计算
     *        → 新增时结果缓存失效自动重算；已存在且有缓存则直接渲染
     * @param {string} code - 股票代码
     * @param {string} name - 股票名称
     * @param {number} market - 市场编号（0=深/北，1=沪）
     */
    function showStockUnusual(code, name, market) {
        if (!code) return;
        const isNew = addCustomMonitor(code, name, market);
        // 切到市场行情页关注异动tab（addCustomMonitor内部已触发重算/补跑）
        switchTab('market');
        switchMarketSub('focus');
        // 已存在且未触发重算时，直接从缓存结果渲染关注视图
        if (!isNew && !isLoading && lastResults.length) {
            renderActiveMarketView();
        }
        if (isNew) {
            console.log('已加入关注异动监控:', name, code);
        }
    }

    /**
     * 启动自动刷新
     */
    function startAutoRefresh() {
        stopAutoRefresh();
        if (config.autoRefresh > 0) {
            autoRefreshTimer = setInterval(() => {
                run(true); // 自动刷新时强制清缓存
            }, config.autoRefresh * 1000);
        }
    }

    /**
     * 停止自动刷新
     */
    function stopAutoRefresh() {
        if (autoRefreshTimer) {
            clearInterval(autoRefreshTimer);
            autoRefreshTimer = null;
        }
    }

    /**
     * 初始化日期选择器
     */
    function initDatePicker() {
        const datePicker = document.getElementById('datePicker');
        // 默认设为目标交易日
        const targetDate = TradingCalendar.getTargetTradeDate();
        datePicker.value = targetDate;
        selectedDate = null; // 初始为自动模式
    }

    /**
     * 切换左侧菜单tab
     * 主流程：更新菜单按钮态 → 切换页面显隐 → 通知懒加载模块 → 持久化tab状态 → 同步URL hash
     * @param {string} tab - market|fupan|watchlist|settings
     */
    function switchTab(tab) {
        // 更新菜单按钮激活态
        document.querySelectorAll('.menu-item').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === tab);
        });
        // 切换页面显隐
        document.querySelectorAll('.main-content .page').forEach(page => {
            page.classList.toggle('active', page.id === 'page-' + tab);
        });
        // 自选tab激活时通知自选模块（首次进入懒加载数据）
        if (tab === 'watchlist' && typeof Watchlist !== 'undefined') {
            Watchlist.onTabActivated();
        }
        // 复盘tab激活时通知复盘模块（首次进入懒加载数据）
        if (tab === 'fupan' && typeof Fupan !== 'undefined') {
            Fupan.onTabActivated();
        }
        // 集合竞价tab激活时通知集合竞价模块（首次进入懒加载数据）
        if (tab === 'callauction' && typeof CA !== 'undefined') {
            CA.onTabActivated();
        }
        // TODO52：涨停聚焦tab激活时通知模块（首次进入懒加载数据）
        if (tab === 'ztfocus' && typeof ZTFocus !== 'undefined') {
            ZTFocus.onTabActivated();
        }
        // 记住最后一次选中的tab
        try {
            localStorage.setItem(ACTIVE_TAB_KEY, tab);
        } catch (e) {
            console.warn('保存tab状态失败:', e);
        }
        // TODO12：点击菜单对应不同URL（可收藏）；主tab切换压入历史支持前进/后退
        if (routeState.page !== tab) {
            routeState.page = tab;
            routeState.sub = lastSubByPage[tab] || null;
            if (tab !== 'fupan') routeState.date = null;
        }
        syncRouteHash(true);
    }

    // 各菜单支持的二级子tab（URL ?sub= 或 hash #/page/sub 均需命中此映射）
    const VALID_SUB_TABS = {
        market:    ['all', 'focus'],               // TODO16.3：市场异动/关注异动
        fupan:     ['market', 'sectors', 'zt', 'score'],
        settings:  ['monitor', 'cache', 'proxy'],
        // 涨停聚焦顶部 3 个 tab 支持 URL 直达：#/ztfocus/{sub}
        ztfocus:   ['limtupStrength', 'bestTureye', 'linkBoardLadder'],
        // watchlist无二级tab（TODO16.1异动风险tab移除，仅保留浏览视图+分组栏）
    };

    // 当前路由状态（URL hash 同步用：点击菜单/子tab/切换日期后地址栏始终可收藏）
    const routeState = { page: 'market', sub: null, date: null };
    // 各主tab最近一次的子tab（切回主tab时hash带上，subchange事件更新）
    const lastSubByPage = {};

    /**
     * 同步当前路由到地址栏hash（TODO12：点击菜单对应不同URL，可保存到收藏夹）
     * 主tab切换用pushState（前进/后退可在tab间导航），子tab/日期变化用replaceState（不产生历史记录）
     * @param {boolean} [push] true=压入历史记录（主tab切换），false=原地替换
     */
    function syncRouteHash(push) {
        let hash = '#/' + routeState.page;
        if (routeState.sub && VALID_SUB_TABS[routeState.page]
            && VALID_SUB_TABS[routeState.page].includes(routeState.sub)) {
            hash += '/' + routeState.sub;
        }
        if (routeState.page === 'fupan' && routeState.date) {
            hash += '?date=' + encodeURIComponent(routeState.date);
        }
        try {
            history[push ? 'pushState' : 'replaceState'](
                null, '', location.pathname + location.search + hash);
        } catch (e) { /* file://等场景可能受限，忽略 */ }
    }

    /**
     * 应用路由：预置子tab/日期 → 切主tab → settings子tab直达
     * initTabs初始加载与hashchange（手动改URL/前进后退）共用
     * @param {{page:string, sub:string|null, date:string|null}} route parseRoute结果
     */
    function applyRoute(route) {
        if (!route || !route.page) return;
        // URL 指定子tab/日期 → 先预置到模块（switchTab激活模块时生效）
        if (route.sub) {
            if (route.page === 'fupan' && typeof Fupan !== 'undefined' && Fupan.presetSub) {
                Fupan.presetSub(route.sub);
            } else if (route.page === 'market' && ['all', 'focus'].includes(route.sub)) {
                // TODO16.3：市场行情页二级tab直达（#/market/focus 关注异动）
                switchMarketSub(route.sub, false);
            } else if (route.page === 'ztfocus' && typeof ZTFocus !== 'undefined' && ZTFocus.presetSub) {
                // 涨停聚焦顶部 tab 直达：预置子路由，switchTab 激活 ZTFocus.init 时落到 iframe src
                ZTFocus.presetSub(route.sub);
            }
        }
        if (route.date && route.page === 'fupan' && typeof Fupan !== 'undefined' && Fupan.presetDate) {
            Fupan.presetDate(route.date);
        }
        routeState.page = route.page;
        routeState.sub = route.sub || lastSubByPage[route.page] || null;
        if (route.page !== 'fupan') routeState.date = null;
        switchTab(route.page);
        // settings 二级tab直达：复用initSettingsTabs已绑定的点击事件
        if (route.page === 'settings' && route.sub && VALID_SUB_TABS.settings.includes(route.sub)) {
            const btn = document.querySelector(`[data-settings-tab="${route.sub}"]`);
            if (btn) btn.click();
        }
    }

    /**
     * 解析 URL 路由（同时兼容 query 参数和 hash 两种风格）
     *  - query：   ?page=fupan&sub=zt&date=2026-09-11
     *  - hash：    #/fupan/zt?date=2026-09-11（更干净，支持书签）
     * hash 优先级高于 query（用户显式 bookmark 的 URL 不应被 query 覆盖）。
     * @returns {{page: string, sub: string|null, date: string|null}}
     */
    function parseRoute() {
        const validTabs = ['market', 'fupan', 'callauction', 'ztfocus', 'watchlist', 'settings'];
        const params = new URLSearchParams(window.location.search);

        let page = params.get('page');
        let sub = params.get('sub');
        let date = params.get('date');

        // hash 路由覆盖：#/page/sub 或 #/page/sub?date=xxx
        const hash = window.location.hash;
        if (hash && hash.startsWith('#/')) {
            const [path, hashQs] = hash.slice(2).split('?');
            const parts = path.split('/').filter(Boolean);
            if (parts.length >= 1 && validTabs.includes(parts[0])) {
                page = parts[0];
                if (parts.length >= 2 && VALID_SUB_TABS[page]?.includes(parts[1])) {
                    sub = parts[1];
                }
            }
            if (hashQs) {
                const hp = new URLSearchParams(hashQs);
                if (hp.get('date')) date = hp.get('date');
            }
        }

        // 校验 page/sub 合法性
        if (!validTabs.includes(page)) page = null;
        if (sub && VALID_SUB_TABS[page] && !VALID_SUB_TABS[page].includes(sub)) sub = null;

        return { page, sub, date };
    }

    /**
     * 初始化左侧菜单tab
     * 优先级：URL路由（hash > query） > localStorage记忆 > 默认market
     * 初始化完成后地址栏hash同步为当前路由（URL始终可收藏），并监听：
     * - 子tab/日期变化事件（模块dispatch）→ 同步hash
     * - hashchange（手动改URL/前进后退）→ 按新路由切换
     */
    function initTabs() {
        const route = parseRoute();
        const validTabs = ['market', 'fupan', 'callauction', 'ztfocus', 'watchlist', 'settings'];

        let saved = 'market';
        if (route.page && validTabs.includes(route.page)) {
            saved = route.page;
        } else {
            try {
                saved = localStorage.getItem(ACTIVE_TAB_KEY) || 'market';
            } catch (e) { /* 忽略 */ }
            if (!validTabs.includes(saved)) saved = 'market';
        }

        // 统一入口：预置子tab/日期 → 切主tab → settings子tab直达
        applyRoute({ page: saved, sub: route.sub, date: route.date });
        // 初始同步hash（原地替换，不加历史记录）
        syncRouteHash(false);

        // 菜单点击切换
        document.querySelectorAll('.menu-item').forEach(btn => {
            btn.addEventListener('click', () => {
                switchTab(btn.dataset.tab);
            });
        });

        // 子tab/日期变化 → 同步hash（模块通过CustomEvent解耦上报，仅当前激活tab的事件生效）
        document.addEventListener('dailystock:subchange', (e) => {
            const { page, sub, date } = e.detail || {};
            if (!page || page !== routeState.page) return;
            if (sub && VALID_SUB_TABS[page] && VALID_SUB_TABS[page].includes(sub)) {
                routeState.sub = sub;
                lastSubByPage[page] = sub;
            }
            if (page === 'fupan' && date !== undefined && date !== null) {
                routeState.date = date;
            }
            syncRouteHash(false);
            // 涨停聚焦顶部 tab 变化上报外壳，让浏览器地址栏 #/ztfocus/{sub} 同步
            if (page === 'ztfocus' && sub && window.parent && window.parent !== window) {
                try {
                    window.parent.postMessage({
                        type: 'dailystock:shell:subchange', page: 'ztfocus', sub: sub
                    }, '*');
                } catch (e) { /* 跨域忽略 */ }
            }
        });

        // hashchange：手动编辑URL或浏览器前进/后退时按新路由切换
        window.addEventListener('hashchange', () => {
            const r = parseRoute();
            if (!r.page) return;
            const subChanged = r.sub && r.sub !== routeState.sub;
            const dateChanged = r.page === 'fupan' && r.date && r.date !== routeState.date;
            if (r.page !== routeState.page) {
                applyRoute(r);
                syncRouteHash(false);
            } else if (subChanged || dateChanged) {
                applyRoute({ page: r.page, sub: subChanged ? r.sub : null, date: dateChanged ? r.date : null });
            }
        });
    }

    /**
     * 初始化设置页二级tab（监控参数/数据缓存/网络代理）
     * 切换tab时同步高亮与面板显隐，并上报子tab变化（main.js同步URL hash）
     */
    function initSettingsTabs() {
        document.querySelectorAll('[data-settings-tab]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.settingsTab;
                // 更新tab按钮高亮
                document.querySelectorAll('[data-settings-tab]').forEach(b => {
                    b.classList.toggle('active', b === btn);
                });
                // 切换对应面板显隐
                document.querySelectorAll('.settings-tab-panel').forEach(panel => {
                    panel.classList.toggle('active', panel.dataset.settingsPanel === tab);
                });
                // TODO12：上报子tab变化（URL hash同步 #/settings/{tab}）
                document.dispatchEvent(new CustomEvent('dailystock:subchange', {
                    detail: { page: 'settings', sub: tab }
                }));
            });
        });
    }

    /**
     * 初始化嵌入模式（被统一外壳iframe加载时）
     * 主流程：
     * 1. embedded=1 时给body加embedded类（CSS隐藏自身左侧菜单，外壳菜单已承担导航）
     * 2. 监听外壳postMessage消息，实现同应用内无刷新切换tab
     */
    function initEmbedded() {
        const params = new URLSearchParams(window.location.search);
        if (params.get('embedded') === '1') {
            document.body.classList.add('embedded');
        }

        // 接收统一外壳的导航消息：
        // {type:'dailystock:navigate', page, sub?}
        //   page: market|fupan|callauction|ztfocus|watchlist|settings
        //   sub:  可选二级子tab（market: all/focus; fupan: market/sectors/zt/score; settings: monitor/cache/proxy）
        window.addEventListener('message', (event) => {
            const data = event.data;
            if (data && data.type === 'dailystock:navigate' &&
                ['market', 'fupan', 'callauction', 'ztfocus', 'watchlist', 'settings'].includes(data.page)) {
                switchTab(data.page);
                // runtime 子tab跳转：fupan 在已激活后通过模块自身 API 切
                if (data.sub) {
                    if (data.page === 'market' && ['all', 'focus'].includes(data.sub)) {
                        switchMarketSub(data.sub);
                    } else if (data.page === 'fupan' && typeof Fupan !== 'undefined' && Fupan.presetSub) {
                        Fupan.presetSub(data.sub);
                        // 直接让 Fupan 重激活（或等待下次 loadDate 时读子tab）
                        if (typeof Fupan.switchSub === 'function') Fupan.switchSub(data.sub);
                    } else if (data.page === 'ztfocus' && typeof ZTFocus !== 'undefined') {
                        // 外壳同应用切回涨停聚焦时按 URL 子 tab 直达对应顶部页
                        if (ZTFocus.presetSub) ZTFocus.presetSub(data.sub);
                        if (ZTFocus.switchSub) ZTFocus.switchSub(data.sub);
                    } else if (data.page === 'settings' && VALID_SUB_TABS.settings.includes(data.sub)) {
                        const btn = document.querySelector(`[data-settings-tab="${data.sub}"]`);
                        if (btn) btn.click();
                    }
                }
            }
        });
    }

    /**
     * 绑定事件
     */
    function bindEvents() {
        // 日期选择器
        document.getElementById('datePicker').addEventListener('change', function () {
            const val = this.value;
            if (!val) {
                selectedDate = null;
            } else {
                selectedDate = val;
            }
            // 清空缓存，强制刷新
            StockAPI.clearAllCache();
            run(true);
        });

        // 刷新按钮（强制清缓存刷新）
        document.getElementById('btnRefresh').addEventListener('click', () => {
            run(true);
        });

        // 重试按钮
        document.getElementById('btnRetry').addEventListener('click', () => {
            Renderer.hideError();
            run(true);
        });

        // 保存设置按钮（设置已从弹窗迁入独立页面，无弹窗关闭逻辑）
        document.getElementById('btnSaveSettings').addEventListener('click', () => {
            readSettingsUI();
            saveConfig();
            // 保存成功反馈（按钮文字临时变化）
            const btn = document.getElementById('btnSaveSettings');
            const original = btn.textContent;
            btn.textContent = '已保存';
            setTimeout(() => { btn.textContent = original; }, 1500);
            // 配置变更后强制刷新
            startAutoRefresh();
            run(true);
        });

        // 测试代理按钮
        document.getElementById('btnTestProxy').addEventListener('click', async () => {
            await testProxyConnection();
        });

        // 表头排序（事件委托：每个表格的表头只排序自己的tbody；支持动态增删的T+N列）
        // 普通浏览视图29列宽表由Watchlist模块基于行数据排序，此处排除
        document.querySelectorAll('.stock-table').forEach(table => {
            if (table.id === 'wlBrowseTable') return;
            const tbody = table.querySelector('tbody');
            if (!tbody) return;
            table.addEventListener('click', e => {
                const th = e.target.closest('th[data-sort]');
                if (!th || !table.contains(th)) return;
                sortTable(th.dataset.sort, th, tbody);
            });
        });

        // 手动清理K线缓存（设置页）
        document.getElementById('btnClearKlineCache').addEventListener('click', () => {
            StockAPI.clearKlineCache();
            updateCacheStats();
            const btn = document.getElementById('btnClearKlineCache');
            const original = btn.textContent;
            btn.textContent = '已清理';
            setTimeout(() => { btn.textContent = original; }, 1500);
        });
    }

    /**
     * 更新设置页缓存占用统计（条数+近似占用空间）
     */
    function updateCacheStats() {
        const stats = StockAPI.getCacheStats();
        document.getElementById('cacheStats').textContent =
            '当前K线缓存：' + stats.count + ' 只，占用约 ' + stats.sizeKB + ' KB';
    }

    /**
     * 测试代理连通性（两阶段，参照 FundHome 的检测方式）
     * 阶段① 存活探测：GET {proxy}/health —— 只验证代理进程活着，不碰任何外部数据接口
     * 阶段② 数据链路：{proxy}/proxy?target=东财clist —— 端到端验证「代理→上游数据源」转发
     * 两阶段分别报告：避免把「上游数据源不可达」误报成「代理不通」
     * （实例：本机到 push2.eastmoney.com 被重置时，代理 /health 正常但转发报 502 socket hang up，
     *   旧实现只显示「代理连通失败: HTTP 502」，无法区分是代理问题还是上游问题）
     */
    async function testProxyConnection() {
        const btnTest = document.getElementById('btnTestProxy');
        const resultDiv = document.getElementById('proxyTestResult');
        const resultText = document.getElementById('proxyTestText');

        // 先读取当前设置面板的代理配置
        readSettingsUI();

        btnTest.disabled = true;
        btnTest.textContent = '测试中...';
        resultDiv.style.display = 'block';

        try {
            const proxyUrl = StockAPI.getProxyConfig().primaryUrl;
            if (!proxyUrl) {
                resultText.textContent = '未配置代理地址';
                resultText.style.color = '#ef4444';
                return;
            }

            // ===== 阶段①：代理存活探测（/health）=====
            resultText.textContent = '① 探测代理存活（/health）...';
            resultText.style.color = '#94a3b8';
            let aliveMs;
            try {
                const t0 = Date.now();
                await fetchProxyHealth(proxyUrl);
                aliveMs = Date.now() - t0;
            } catch (e) {
                resultText.textContent = `① 代理存活 ✗（/health ${e.message}）— 代理进程未启动或地址错误`;
                resultText.style.color = '#ef4444';
                return;
            }

            // ===== 阶段②：数据链路端到端（代理 → 东财 clist）=====
            resultText.textContent = `① 代理存活 ✓（${aliveMs}ms）  ② 测试数据链路（东财）...`;
            const testUrl = 'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=1&po=1&np=1&ut=b2884a393a59ad64002292a3e90d46a5&fltt=2&invt=2&fid=f3&fs=m:1+t:2&fields=f12,f14&_t=' + Date.now();
            const startTime = Date.now();
            try {
                const data = await fetchProxyTest(testUrl);
                const elapsed = Date.now() - startTime;
                if (data && data.data) {
                    resultText.textContent = `① 代理存活 ✓（${aliveMs}ms）  ② 数据链路 ✓ 东财接口正常（${elapsed}ms）`;
                    resultText.style.color = '#10b981';
                } else {
                    resultText.textContent = `① 代理存活 ✓（${aliveMs}ms）  ② 代理返回数据异常（${elapsed}ms）`;
                    resultText.style.color = '#f59e0b';
                }
            } catch (e) {
                const elapsed = Date.now() - startTime;
                resultText.textContent = `① 代理存活 ✓（${aliveMs}ms）  ② 数据链路 ✗ ${e.message}（${elapsed}ms）— 代理本身正常，是代理→东财的上游转发失败（换网络或稍后重试）`;
                resultText.style.color = '#f59e0b';
            }
        } finally {
            btnTest.disabled = false;
            btnTest.textContent = '测试代理';
        }
    }

    /**
     * 探测代理存活：GET {proxy}/health（只验证代理进程活着，不访问外部数据接口）
     * @param {string} proxyUrl 代理地址
     * @param {number} attempt 当前重试次数（serverless 冷启动首次可能超时，自动重试一次加大超时）
     */
    async function fetchProxyHealth(proxyUrl, attempt = 0) {
        const base = proxyUrl.replace(/\/+$/, '');
        const timeoutMs = attempt > 0 ? 20000 : 8000;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const resp = await fetch(base + '/health', { signal: controller.signal });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const data = await resp.json();
            if (data && data.status === 'ok') return data;
            throw new Error('响应异常');
        } catch (e) {
            if (e.name === 'AbortError') {
                if (attempt === 0) return fetchProxyHealth(proxyUrl, 1); // 冷启动重试（20s）
                throw new Error('超时');
            }
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * 通过代理发送测试请求
     * 失败时读取代理返回的错误详情（proxy-apps 约定 502 响应体为 {success:false, error, message}）
     */
    async function fetchProxyTest(targetUrl) {
        const proxyConfig = StockAPI.getProxyConfig();
        const proxyUrl = proxyConfig.primaryUrl;

        const base = proxyUrl.replace(/\/+$/, '');
        const fullUrl = base + '/proxy?target=' + encodeURIComponent(targetUrl);

        const headers = { 'Accept': 'application/json' };
        if (proxyConfig.token) headers['X-Proxy-Token'] = proxyConfig.token;

        const resp = await fetch(fullUrl, { headers });
        if (!resp.ok) {
            let detail = '';
            try {
                const body = await resp.json();
                if (body && body.message) detail = '：' + body.message;
                else if (body && body.error) detail = '：' + body.error;
            } catch (e) { /* 非 JSON 响应，忽略详情 */ }
            throw new Error('HTTP ' + resp.status + detail);
        }
        return await resp.json();
    }

    /**
     * 表格排序
     * @param {string} field - 排序字段
     * @param {HTMLElement} th - 表头元素
     * @param {HTMLElement} tbody - 目标表体（支持市场行情页/自选页各自排序）
     */
    function sortTable(field, th, tbody) {
        const rows = Array.from(tbody.querySelectorAll('tr'));

        if (rows.length === 0) return;

        // 切换排序方向（排序态限定在当前表格内）：当前升序则改降序，否则改升序
        const isAsc = th.classList.contains('sort-asc');
        const table = th.closest('table');
        table.querySelectorAll('th').forEach(h => {
            h.classList.remove('sort-asc', 'sort-desc');
        });
        th.classList.add(isAsc ? 'sort-desc' : 'sort-asc');

        const direction = isAsc ? -1 : 1;

        // 列索引取该 th 在表头行的实际位置（TODO45.1：表头与行结构一致，
        // 自动兼容"关注异动"tab 行首动态插入的 col-check 列，避免硬编码索引偏移）
        const headerTr = table.querySelector('thead tr');
        const colIdx = headerTr ? Array.prototype.indexOf.call(headerTr.children, th) : -1;
        const trigMatch = field.match(/^trigger(\d+)$/);

        rows.sort((a, b) => {
            const cellsA = a.querySelectorAll('td');
            const cellsB = b.querySelectorAll('td');
            const cellA = colIdx >= 0 ? cellsA[colIdx] : null;
            const cellB = colIdx >= 0 ? cellsB[colIdx] : null;

            // 股票列：按文本（名称\n代码）中文排序
            if (field === 'name') {
                const va = cellA ? cellA.textContent : '';
                const vb = cellB ? cellB.textContent : '';
                return direction * va.localeCompare(vb, 'zh');
            }
            // 触发列(triggerN)：取该格首个数值（涨幅%），无效值沉底(999)
            if (trigMatch) {
                let va = cellA ? parseFloat(cellA.textContent) : NaN;
                let vb = cellB ? parseFloat(cellB.textContent) : NaN;
                if (isNaN(va)) va = 999;
                if (isNaN(vb)) vb = 999;
                return direction * (va - vb);
            }
            return 0;
        });

        // 重新插入排序后的行
        rows.forEach(row => tbody.appendChild(row));
    }

    /**
     * 初始化应用
     * 主流程：加载配置 → 初始化渲染器/自选模块 → 恢复tab记忆 → 嵌入模式 → 绑定事件 → 加载数据
     */
    function init() {
        loadConfig();
        Renderer.init();
        Watchlist.init();       // 自选模块（内部分组栏初始化并懒加载浏览视图）
        initTabs();             // 左侧菜单tab（URL参数page优先，其次恢复上次选中tab）
        initEmbedded();         // 嵌入模式（统一外壳iframe加载时隐藏自身菜单+监听导航消息）
        initDatePicker();
        initMarketSubTabs();    // 市场行情页二级tab（TODO16.3：市场异动/关注异动，恢复持久化状态）
        initMarketSearch();     // 市场行情页搜索添加关注异动监控股票
        initSettingsUI();       // 设置页为常驻页面，初始化时同步当前配置值
        initSettingsTabs();     // 设置页二级tab（监控参数/数据缓存/网络代理）
        bindEvents();
        startAutoRefresh();
        run(); // 首次加载使用缓存
    }

    // 页面加载完成后初始化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    return {
        init,
        run,
        // 关注异动监控（renderer操作列移除按钮转发）
        removeCustomMonitor,
        removeCustomMonitorBatch,
        // TODO16.1：自选列表"查询异动"列入口（跳转个股异动空间=市场行情页关注异动tab）
        showStockUnusual
    };
})();
