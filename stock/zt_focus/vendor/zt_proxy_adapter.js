/**
 * 涨停聚焦原站产物代理适配器
 * 不改动原站 HTML/CSS/JS 业务逻辑：只在网络层把同花顺接口请求改写到项目代理，
 * 使原站压缩后的 Vue 应用可以直接在本地/GitHub Pages 域名下运行。
 */
(function () {
    'use strict';

    var PROXY_FALLBACK = 'https://vercel-proxy-p.vercel.app';

    /** 取当前项目代理地址：优先复用父页面 StockAPI 的代理切换状态 */
    function proxyBase() {
        try {
            var api = window.parent && window.parent.StockAPI;
            if (api && typeof api.getCurrentProxyUrl === 'function') return api.getCurrentProxyUrl();
            if (api && typeof api.getProxyConfig === 'function') {
                var cfg = api.getProxyConfig();
                if (cfg && cfg.primaryUrl) return cfg.primaryUrl;
            }
        } catch (e) { /* 跨域或独立打开时使用默认代理 */ }
        return PROXY_FALLBACK;
    }

    /** 把原始同花顺 URL 改写为代理 URL；非目标接口保持不动 */
    function proxify(url) {
        if (typeof url !== 'string') return url;
        var raw = url;
        if (raw.indexOf('//') === 0) raw = location.protocol + raw;
        // 原站业务配置请求使用根相对路径 /basicapi/...，本地页面需还原为原站域名再走代理
        if (raw.indexOf('/basicapi/') === 0) raw = 'https://data.10jqka.com.cn' + raw;
        var isTarget = raw.indexOf('/dataapi/limit_up/') >= 0
            || raw.indexOf('/limit_up/basicapi/') >= 0
            || raw.indexOf('/basicapi/cmdb/') >= 0
            || raw.indexOf('data.10jqka.com.cn/dataapi/limit_up') >= 0
            || raw.indexOf('/draw_lots/v1/rank/') >= 0;   // TODO67 题材分类接口无 CORS 头，必须走代理
        if (!isTarget) return url;
        var base = String(proxyBase() || PROXY_FALLBACK).replace(/\/+$/, '');
        return base + '/proxy?target=' + encodeURIComponent(raw);
    }

    /** 涨停池首屏只请求 15 条，改为接口上限 200，一次拿全避免内层滚动后分页受代理波动影响 */
    function boostZtPoolLimit(url) {
        if (/dataapi\/limit_up\/limit_up_pool/.test(url) && /[?&]limit=15(?:&|$)/.test(url)) {
            return url.replace(/([?&]limit=)15\b/, '$1200');
        }
        return url;
    }

    // 原站 Vue 应用通过 axios 发起 XHR；改写 open，保留原对象方法与原型链
    var NativeXHR = window.XMLHttpRequest;
    function ProxiedXHR() {
        var xhr = new NativeXHR();
        var nativeOpen = xhr.open;
        xhr.open = function (method, url) {
            // 记录改写后 URL，用于池接口响应捕获（缩小版分时预览数据源）
            var requestUrl = boostZtPoolLimit(String(url || ''));
            xhr.__ztUrl = requestUrl;
            xhr.addEventListener('load', function () { capturePoolResponse(xhr); });
            arguments[1] = proxify(requestUrl);
            return nativeOpen.apply(xhr, arguments);
        };
        return xhr;
    }
    ProxiedXHR.prototype = NativeXHR.prototype;
    Object.keys(NativeXHR).forEach(function (k) { ProxiedXHR[k] = NativeXHR[k]; });
    window.XMLHttpRequest = ProxiedXHR;

    // 兼容原站可能使用 fetch 的分支
    var nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        window.fetch = function (input, init) {
            if (typeof input === 'string') input = proxify(input);
            else if (input && typeof input.url === 'string') input = new Request(proxify(input.url), input);
            return nativeFetch.call(window, input, init);
        };
    }

    // 原站 mounted 阶段直接 getUserid().slice()，未登录时返回 null 会中断渲染；
    // 这里只补齐一个合法的字符串用户标识，不改原站业务逻辑。
    function patchF10UserId() {
        var candidates = [];
        try { candidates.push(window.F10Utils); } catch (e) { /* 忽略 */ }
        try { candidates.push(window._f); } catch (e) { /* 忽略 */ }
        try { candidates.push(window.Ke && window.Ke.F10Utils); } catch (e) { /* 忽略 */ }
        candidates.forEach(function (obj) {
            if (obj && typeof obj.getUserid === 'function') {
                obj.getUserid = function () { return '0000000000'; };
            }
        });
    }
    var userIdTimer = setInterval(patchF10UserId, 30);
    setTimeout(function () { clearInterval(userIdTimer); }, 5000);

    // UI定制：恢复原站浅色背景；广告位移除；6卡平铺；打板预警改为同款卡片并放到涨停打开后面

    /** 把原「最新」列价格写成「涨幅」列下方小字；原列由 CSS 隐藏，数据节点保留供读取 */
    function appendPriceSubText() {
        var wrappers = document.querySelectorAll(
            '.stcokList-box .table-wrapper .tab-item .tab-right .swiper-container > .swiper-wrapper');
        Array.prototype.forEach.call(wrappers, function (wrap) {
            var cols = Array.prototype.filter.call(wrap.children, function (child) {
                return child.classList && child.classList.contains('swiper-table');
            });
            if (cols.length < 2) return;
            var changeItems = cols[0].children;
            var priceItems = cols[1].children;
            for (var i = 0; i < changeItems.length; i++) {
                var changeItem = changeItems[i];
                if (changeItem.querySelector && changeItem.querySelector('.zt-price-sub')) continue;
                var priceText = cols[1].children[i]
                    && cols[1].children[i].querySelector('.swiper-table-text');
                if (!priceText) continue;
                var value = String(priceText.textContent || '').trim();
                if (!value) continue;
                var sub = document.createElement('span');
                sub.className = 'zt-price-sub';
                sub.textContent = value;
                changeItem.appendChild(sub);
            }
        });
    }

    // ===== TODO53 常驻缩小版分时预览条 =====
    // 原理：tab-right 预留 --zt-mini-w 固定列（CSS），swiper-container 右移让位；
    // 适配器拦截池接口响应取 9004(time_preview) 数据，逐行绘制 sparkline；
    // 右滑完整版分时（vendor slide 0 激活）时给 body 加 zt-fenshi-open 隐藏常驻条。

    /** 池接口行数据缓存：code(6位) -> { p:[分钟涨幅%], c:涨跌幅 } */
    var poolPreview = Object.create(null);
    /** 数据版本号：每次捕获到新数据自增，用于触发行条重建（行签名相同但数据后到/更新时） */
    var poolDataVersion = 0;

    /** 提取6位代码（tab-left-code 文本可能带空白/后缀） */
    function normCode(text) {
        var m = String(text || '').match(/\d{6}/);
        return m ? m[0] : '';
    }

    /** TODO70：展示用涨停原因（接口优先，空值从共用最近原因缓存兜底） */
    function reasonText(row) {
        if (typeof LatestZTReason !== 'undefined') {
            return LatestZTReason.resolve(row && row.code, row && row.reason_type);
        }
        return String((row && row.reason_type) || '').trim();
    }

    /** 拦截池接口响应：抓取 code→time_preview(9004)/change_rate + TODO53 全字段行缓存 */
    function capturePoolResponse(xhr) {
        try {
            var url = String(xhr.__ztUrl || '');
            // TODO67：题材分类接口响应缓存（原站不请求，自建面板主动拉取时也走此处）
            if (url.indexOf('board_group_data') >= 0) {
                var pd = JSON.parse(xhr.responseText);
                var parsed = parseBoardGroup(pd);
                if (parsed.groups.length) {
                    boardGroups = parsed;
                    boardVersion++;
                    scheduleZtClassifyRender();
                }
                return;
            }
            if (url.indexOf('/dataapi/limit_up/') < 0) return;
            var d = JSON.parse(xhr.responseText);
            var isZtPool = url.indexOf('/limit_up_pool') >= 0;
            // TODO67：交易日判定只认涨停池响应——其他池（昨日涨停/跌停/炸板等）日期不同，
            // 若共用日期重置会在后续响应到达时清空已加载的分类/涨停池数据（表现为几秒后变空）。
            // 响应 data.date 最可靠，URL date 兜底。
            if (isZtPool) {
                var md = /date=(\d{8})/.exec(url);
                var respDate = (d && d.data && String(d.data.date || '')) || '';
                var newDate = /^\d{8}$/.test(respDate) ? respDate : (md ? md[1] : '');
                if (newDate && newDate !== ztDate) {
                    ztDate = newDate;
                    ztCodes = [];
                    ztVersion++;
                    boardGroups = null;
                    boardVersion++;
                    boardFetchedDate = '';
                    poolPagesKey = '';
                    ztPoolRows = Object.create(null);
                    poolPagesPending = 0;
                    scheduleZtClassifyRender();
                }
            }
            // TODO67：涨停池分页——接口 limit 最大 200；原站默认 15 条/页，
            // 检测到多页时用 limit=200 重新拉取全部数据（通常一次即可拿全），仅每交易日一次。
            if (isZtPool && d && d.data && d.data.page && !/[?&]limit=200/.test(url)
                    && poolPagesKey !== ztDate && typeof nativeFetch === 'function') {
                var pg = d.data.page;
                var oldPages = Number(pg.count) || 1;
                var lm = /[?&]limit=(\d+)/.exec(url);
                var oldLimit = Number(pg.limit || (lm && lm[1])) || 15;
                if (oldPages > 1 || oldLimit < 200) {
                    var newPages = Math.max(1, Math.ceil((oldPages * oldLimit) / 200));
                    poolPagesKey = ztDate;
                    poolPagesPending = newPages;
                    for (var pi = 1; pi <= newPages; pi++) {
                        (function (page) {
                            var pu = url;
                            if (/[?&]page=\d+/.test(pu)) pu = pu.replace(/([?&])page=\d+/, '$1page=' + page);
                            else pu += (pu.indexOf('?') >= 0 ? '&page=' + page : '?page=' + page);
                            if (/[?&]limit=\d+/.test(pu)) pu = pu.replace(/([?&])limit=\d+/, '$1limit=200');
                            else pu += '&limit=200';
                            nativeFetch.call(window, proxify(pu))
                                .then(function (r) { return r.json(); })
                                .then(function (js) {
                                    // 复用同一捕获逻辑回填 rowData/ztCodes（含 limit=200 不再递归）
                                    capturePoolResponse({ __ztUrl: pu, responseText: JSON.stringify(js) });
                                    ZtClassify.savePoolCache();
                                })
                                .catch(function () { poolPagesPending--; /* 单页失败静默 */ });
                        })(pi);
                    }
                }
            }
            // 池接口行数据在 data.info（实测 2026-11-30），兼容 data.list 兜底；
            // block_top 的 data 为板块数组（每个板块含 stock_list），展平后一并缓存
            var list = null;
            if (d && d.data) {
                if (Array.isArray(d.data)) {
                    // TODO55：block_top 板块数组整体缓存，供「汇总」视图渲染（成分股仍展平进 rowData）
                    if (url.indexOf('/block_top') >= 0) {
                        blockTopData = d.data.slice();
                        blockTopVersion++;
                        scheduleBestSummaryRender();
                    }
                    // TODO62：实时异动 change 接口整块缓存，自建预警容器直接消费，不依赖原站 Vue DOM
                    if (url.indexOf('/limit_up/change') >= 0) {
                        mergeWarningData(d.data);
                        scheduleWarningRender();
                    }
                    list = [];
                    for (var b = 0; b < d.data.length; b++) {
                        var sl = d.data[b] && d.data[b].stock_list;
                        if (Array.isArray(sl)) list = list.concat(sl);
                    }
                } else {
                    list = d.data.info || d.data.list || null;
                }
            }
            if (!Array.isArray(list)) return;
            var changed = false;
            var captured = false;
            var ztChanged = false;
            for (var i = 0; i < list.length; i++) {
                var row = list[i];
                var code = normCode(row && row.code);
                if (!code) continue;
                // TODO53：全字段缓存（code→row + 名称索引），供筛选谓词使用
                rowData[code] = row;
                if (row.name) rowNameIndex[String(row.name).trim()] = code;
                // TODO67：涨停池代码顺序表（排除冲刺/连板/炸板/跌停池）+ 全量行缓存源
                if (isZtPool) {
                    ztPoolRows[code] = row;
                    if (ztCodes.indexOf(code) < 0) { ztCodes.push(code); ztChanged = true; }
                }
                captured = true;
                if (!Array.isArray(row.time_preview) || row.time_preview.length < 2) continue;
                poolPreview[code] = {
                    p: row.time_preview,
                    c: typeof row.change_rate === 'number' ? row.change_rate : 0
                };
                // 分类面板固定使用涨停池折线，避免同代码股票被炸板/连板池数据覆盖
                if (isZtPool) {
                    ztPoolPreview[code] = poolPreview[code];
                }
                changed = true;
            }
            if (changed) {
                poolDataVersion++;
                syncMiniStrips();
            }
            if (captured) scheduleFilterApply();
            // 只有 limit=200 的补拉响应才消耗 pending；原始 limit=15 响应不能提前把计数清零
            if (isZtPool) {
                if (/[?&]limit=200/.test(url) && poolPagesPending > 0) poolPagesPending--;
                ZtClassify.savePoolCache();
            }
            if (ztChanged) scheduleZtClassifyRender();
        } catch (e) { /* 非池接口或非 JSON 响应，忽略 */ }
    }

    /**
     * 生成缩小版分时 sparkline SVG
     * 数据口径：time_preview 为分钟涨幅%序列（0=昨收 0 轴，末值≈涨停/跌停幅度），
     * 因此直接以 0 为轴上下对称缩放，不需要昨收价换算
     * @param {number[]} preview 分钟涨幅%数组（9004 time_preview）
     * @param {number} change 当日涨跌幅%（取线色）
     */
    function miniPreviewSvg(preview, change) {
        if (!preview || preview.length < 2) return '';
        var max = 0;
        for (var i = 0; i < preview.length; i++) {
            var v = Math.abs(Number(preview[i]) || 0);
            if (v > max) max = v;
        }
        if (!max) max = 1;
        var W = 100, H = 44, half = H / 2 - 4;
        var pts = [];
        for (i = 0; i < preview.length; i++) {
            var x = (i / (preview.length - 1)) * W;
            var y = H / 2 - ((Number(preview[i]) || 0) / max) * half;
            pts.push(x.toFixed(1) + ',' + Math.max(1, Math.min(H - 1, y)).toFixed(1));
        }
        var color = change > 0 ? '#e93030' : change < 0 ? '#090' : '#323232';
        return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">'
            + '<line x1="0" y1="' + H / 2 + '" x2="' + W + '" y2="' + H / 2 + '" stroke="#e0e0e0" stroke-width="1" stroke-dasharray="3,3"/>'
            + '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linejoin="round"/>'
            + '</svg>';
    }

    /** 确保 tab-right 内存在常驻条（header 仅有标题，body 逐行渲染） */
    function ensureStrip(tabRight, isHeader) {
        var strip = tabRight.querySelector('.zt-mini-strip');
        if (!strip) {
            strip = document.createElement('div');
            strip.className = 'zt-mini-strip' + (isHeader ? ' zt-mini-strip-head' : '');
            strip.innerHTML = isHeader ? '<span>分时预览</span>' : '';
            tabRight.appendChild(strip);
        }
        return strip;
    }

    /** 分时预览延迟重绘：行高/容器宽度未就绪时下一帧补偿，避免刷新后停留不绘制 */
    var miniSyncTimer = 0;
    function scheduleMiniSync(delay) {
        if (miniSyncTimer) return;
        miniSyncTimer = setTimeout(function () {
            miniSyncTimer = 0;
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncMiniStrips);
            else syncMiniStrips();
            refreshSwiperLayout();
        }, delay || 0);
    }

    /** 同步常驻条内容：header 标题条 + body 逐行 sparkline（行数/代码/行高变化时重建） */
    function syncMiniStrips() {
        try {
            // 表头条
            var headerRights = document.querySelectorAll(
                '.stcokList-box .select-wrapper-top .tab-box .tab-right');
            Array.prototype.forEach.call(headerRights, function (tabRight) {
                ensureStrip(tabRight, true);
            });

            // 表体条：与 tab-left 行一一对应
            var bodyRights = document.querySelectorAll(
                '.stcokList-box .table-wrapper .tab-item .tab-right');
            var needLayoutSync = false;
            Array.prototype.forEach.call(bodyRights, function (tabRight) {
                var strip = ensureStrip(tabRight, false);
                var tabLeft = tabRight.parentElement && tabRight.parentElement.querySelector('.tab-left');
                var rows = tabLeft ? tabLeft.children : [];
                var sig = [];
                for (var i = 0; i < rows.length; i++) {
                    var codeEl = rows[i].querySelector('.tab-left-code');
                    if (!(rows[i].offsetHeight > 0)) needLayoutSync = true;
                    sig.push(normCode(codeEl && codeEl.textContent) + 'x' + rows[i].offsetHeight);
                }
                var s = sig.join('|') + '#' + poolDataVersion; // 行变化或数据版本变化都重建
                if (s === strip.__ztSig) return; // 行与数据均未变化，跳过重建
                strip.__ztSig = s;
                var html = '';
                for (i = 0; i < rows.length; i++) {
                    var codeEl2 = rows[i].querySelector('.tab-left-code');
                    var data = poolPreview[normCode(codeEl2 && codeEl2.textContent)];
                    html += '<div class="zt-mini-row" style="height:' + rows[i].offsetHeight + 'px">'
                        + miniPreviewSvg(data && data.p, data ? data.c : 0)
                        + '</div>';
                }
                strip.innerHTML = html;
            });
            // 行刚插入尚未完成布局时，下一帧补一次；否则 SVG 高度为 0，只有滚动触发 observer 才会出现
            if (needLayoutSync) scheduleMiniSync(80);
        } catch (e) {
            console.warn('涨停聚焦mini分时条同步失败:', e.message);
        }
    }

    /** 监听表体 swiper transform：滑回 slide 0（完整版分时打开）时 body 加 zt-fenshi-open */
    function watchFenshiOpen() {
        var wrappers = document.querySelectorAll(
            '.stcokList-box .table-wrapper .tab-item .tab-right .swiper-container > .swiper-wrapper');
        Array.prototype.forEach.call(wrappers, function (w) {
            if (w.__ztWatched) return;
            w.__ztWatched = true;
            var update = function () {
                var m = /translate3d\((-?[\d.]+)px/.exec(w.style.transform || '');
                var x = m ? Math.abs(parseFloat(m[1])) : -1;
                // x≈0 = slide 0（完整版分时）在视口内；-1 = transform 尚未写入，按打开处理避免闪条
                document.body.classList.toggle('zt-fenshi-open', x >= 0 && x < 10);
            };
            if (typeof MutationObserver !== 'undefined') {
                new MutationObserver(update).observe(w, { attributes: true, attributeFilter: ['style'] });
            }
            update();
        });
    }

    /** 宽度让位后通知 Swiper 重新测量；update 会残留旧 transform，需显式回到数据列 slide */
    function refreshSwiperLayout() {
        var containers = document.querySelectorAll(
            '.stcokList-box .swiper-container');
        Array.prototype.forEach.call(containers, function (swc) {
            try {
                if (!swc.swiper) return;
                if (typeof swc.swiper.update === 'function') swc.swiper.update();
                // 分时 slide 已隐藏；回到第 0 列即可让表头与行数据共享同一横向起点
                if (swc.swiper.activeIndex !== 0 && typeof swc.swiper.slideTo === 'function') {
                    swc.swiper.slideTo(0, 0, false);
                }
            } catch (e) { /* 实例未就绪时忽略，由 resize 兜底 */ }
        });
    }

    // ===== TODO53 筛选优化 =====
    // ①筛选弹层点击外部自动关闭 ②记住上次tab ③多条件筛选（最后涨停时间段/形态/板数/市值）持久化
    // ④连板天梯按板数浅色背景。全部为旁路定制：不改写原站 Vue 状态，筛选基于拦截到的接口行数据做 DOM 隐藏。

    var FILTERS_KEY = 'zt_focus_filters_v1';
    var LAST_TAB_KEY = 'zt_focus_last_tab';
    var ZT_ROUTES = ['/limtupStrength', '/bestTureye', '/linkBoardLadder'];

    /** 行字段缓存：code(6位) -> 原始行（涨停池/block_top 成分股）；rowNameIndex: 名称 -> code（风口 DOM 无 code，按名映射） */
    var rowData = Object.create(null);
    var rowNameIndex = Object.create(null);

    /** TODO55 最强风口板块级缓存：block_top 的 data 数组（板块含 name/change/limit_up_num/stock_list） */
    var blockTopData = [];
    var blockTopVersion = 0;

    /** TODO62 打板预警接口缓存：change 接口原始行数组（code/name/type/time，秒级时间戳） */
    var warningData = [];
    var warningVersion = 0;

    /** change 接口每次返回增量；追加合并去重，避免整卡被最新一条覆盖 */
    function mergeWarningData(incoming) {
        var seen = Object.create(null);
        function key(r) {
            return [r && r.code, r && r.type, r && r.time, r && r.name].join('|');
        }
        var merged = warningData.slice();
        for (var i = 0; i < warningData.length; i++) seen[key(warningData[i])] = true;
        for (var j = 0; j < incoming.length; j++) {
            var row = incoming[j];
            if (!row) continue;
            var k = key(row);
            if (seen[k]) continue;
            seen[k] = true;
            merged.push(row);
        }
        // 防御性限长：同一交易日实时异动最多保留 120 条，超出丢弃最早的
        if (merged.length > 120) merged = merged.slice(-120);
        warningData = merged;
        warningVersion++;
    }

    // ---------- TODO67 涨停分类数据缓存 ----------
    /** 涨停池行代码（按池接口返回顺序，排除其他池）；池URL切日时清空 */
    var ztCodes = [];
    var ztVersion = 0;
    /** 当前交易日 YYYYMMDD（取自池接口 date 参数；缺失回退北京今天） */
    var ztDate = '';
    /** board_group_data 解析结果 {groups:[{name,num,codes}], byCode:{code:[题材名]}} */
    var boardGroups = null;
    var boardVersion = 0;
    /** 已按 ztDate 拉取过的分类日期（避免重复请求） */
    var boardFetchedDate = '';
    /** 盘中按实时涨停池 reason_type 重建题材的版本号 */
    var intradayGroupVersion = -1;
    /** 已主动拉完涨停池全部分页的交易日（避免重复请求） */
    var poolPagesKey = '';
    /** 当前交易日涨停池全量行（分页汇总 + 本地缓存源） */
    var ztPoolRows = Object.create(null);
    /** 涨停池专属预览数据；其他池响应不允许覆盖，防止分类面板字段/折线被污染 */
    var ztPoolPreview = Object.create(null);
    var poolPagesPending = 0;

    /** 同花顺 rank 接口基址（TODO67：涨停题材分类 + 涨停简图） */
    var THS_RANK_BASE = 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank';

    /** 北京今天 YYYYMMDD（UTC+8 显式换算） */
    function bjToday() {
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        var p = function (n) { return String(n).padStart ? String(n).padStart(2, '0') : ('0' + n).slice(-2); };
        return '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
    }

    /**
     * 判断指定日期是否处于 A 股交易时段（北京时间 09:15-15:00，周末直接排除）。
     * TODO72：盘中不能复用涨停池/题材分类的本地缓存，否则会用昨日数据覆盖实时数据。
     */
    function isTradingSession(date, bjNow) {
        var d = new Date((bjNow ? bjNow.getTime() : Date.now()) + 8 * 3600 * 1000);
        var day = d.getUTCDay();
        if (day === 0 || day === 6) return false;
        var p = function (n) { return String(n).padStart ? String(n).padStart(2, '0') : ('0' + n).slice(-2); };
        var today = '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
        if (String(date || '') !== today) return false;
        var minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
        return minutes >= 9 * 60 + 15 && minutes < 15 * 60;
    }

    /** 涨停题材分类列表 URL（date=YYYYMMDD） */
    function classifyUrl(date) {
        return THS_RANK_BASE + '/board_group_data?date=' + String(date || '').replace(/-/g, '');
    }

    /** 当日涨停完整分类简图 URL（仅生成链接，浏览器新开页展示） */
    function summaryImageUrl(date) {
        return THS_RANK_BASE + '/summary_image?date=' + String(date || '').replace(/-/g, '');
    }

    /**
     * 解析 board_group_data 响应（纯函数，供单测）
     * @returns {{groups:Array, byCode:Object}} groups: [{name,num,codes}]；byCode: 代码→[题材名]
     */
    function parseBoardGroup(resp) {
        var groups = [];
        var byCode = Object.create(null);
        var list = (resp && resp.status_code === 0 && resp.data && Array.isArray(resp.data.tab_list))
            ? resp.data.tab_list : [];
        for (var i = 0; i < list.length; i++) {
            var tab = list[i] || {};
            var name = String(tab.tab_name || '').trim();
            if (!name) continue;
            var codes = [];
            var boards = Array.isArray(tab.board_list) ? tab.board_list : [];
            for (var j = 0; j < boards.length; j++) {
                var stocks = (boards[j] && Array.isArray(boards[j].tab_data)) ? boards[j].tab_data : [];
                for (var k = 0; k < stocks.length; k++) {
                    var code = normCode(stocks[k] && (stocks[k].stock_code || stocks[k].ths_code));
                    if (!code) continue;
                    if (codes.indexOf(code) < 0) codes.push(code);
                    var arr = byCode[code] || (byCode[code] = []);
                    if (arr.indexOf(name) < 0) arr.push(name);
                }
            }
            var num = Number(tab.stock_num);
            groups.push({ name: name, num: isFinite(num) && num > 0 ? num : codes.length, codes: codes });
        }
        return { groups: groups, byCode: byCode };
    }

    /**
     * 盘中实时题材分组：直接以当前涨停池行的 reason_type 分组，不读 board_group_data 缓存。
     * 结构保持与 parseBoardGroup 一致，便于左右表复用同一套渲染逻辑。
     */
    function buildGroupsFromPoolRows() {
        var groups = [];
        var byCode = Object.create(null);
        var byName = Object.create(null);
        for (var i = 0; i < ztCodes.length; i++) {
            var code = ztCodes[i];
            var row = ztPoolRows[code] || rowData[code];
            if (!row) continue;
            var reasons = String(reasonText(row) || '').split('+')
                .map(function (s) { return String(s || '').trim(); })
                .filter(function (s) { return !!s; });
            if (!reasons.length) reasons = ['其他'];
            var arr = byCode[code] || (byCode[code] = []);
            for (var j = 0; j < reasons.length; j++) {
                var name = reasons[j];
                var g = byName[name];
                if (!g) {
                    g = byName[name] = { name: name, num: 0, codes: [] };
                    groups.push(g);
                }
                if (g.codes.indexOf(code) < 0) {
                    g.codes.push(code);
                    g.num++;
                }
                if (arr.indexOf(name) < 0) arr.push(name);
            }
        }
        groups.sort(function (a, b) { return b.num - a.num; });
        return { groups: groups, byCode: byCode };
    }

    /**
     * 按题材取右侧表格展示的代码列表（纯函数，供单测）
     * @param {string} theme '__all__'=全部（返回涨停池代码）；否则返回该题材的代码
     */
    function pickCodes(groups, ztCodeList, theme) {
        if (theme === '__all__') return (ztCodeList || []).slice();
        for (var i = 0; i < (groups || []).length; i++) {
            if (groups[i].name === theme) return groups[i].codes.slice();
        }
        return [];
    }

    /** localStorage 安全读写（隐私模式/独立域下禁用时静默降级） */
    function lsGet(key) {
        try { return window.localStorage.getItem(key) || ''; } catch (e) { return ''; }
    }
    function lsSet(key, val) {
        try { window.localStorage.setItem(key, val); } catch (e) { /* 忽略 */ }
    }

    // ---------- ② 记住上次 tab（路由式：/limtupStrength /bestTureye /linkBoardLadder） ----------
    /** 读取当前 hash 中的已知路由；无则空串 */
    function currentRoute() {
        var h = String(location.hash || '');
        for (var i = 0; i < ZT_ROUTES.length; i++) {
            if (h.indexOf(ZT_ROUTES[i]) >= 0) return ZT_ROUTES[i];
        }
        return '';
    }
    /** 载入时无已知路由且有记忆 → replace 恢复（不留历史）；hashchange 时保存。需在原站路由启动前执行 */
    function initTabMemory() {
        var r = currentRoute();
        if (r) {
            lsSet(LAST_TAB_KEY, r);
        } else {
            var last = lsGet(LAST_TAB_KEY);
            if (ZT_ROUTES.indexOf(last) >= 0 && typeof location.replace === 'function') {
                location.replace(location.pathname + location.search + '#' + last);
            }
        }
        if (typeof window.addEventListener === 'function') {
            window.addEventListener('hashchange', function () {
                var r2 = currentRoute();
                if (r2) lsSet(LAST_TAB_KEY, r2);
            });
        }
    }
    initTabMemory();

    // ---------- 多条件筛选 ----------
    function emptyFilters() {
        return { timeStart: '', timeEnd: '', types: [], lbMin: '', lbMax: '', mvMin: '', mvMax: '' };
    }
    var filterPrefs = (function () {
        try {
            var p = JSON.parse(lsGet(FILTERS_KEY) || '{}') || {};
            var base = emptyFilters();
            for (var k in base) {
                if (p[k] !== undefined && p[k] !== null) base[k] = p[k];
            }
            if (!Array.isArray(base.types)) base.types = [];
            return base;
        } catch (e) { return emptyFilters(); }
    })();
    function saveFilterPrefs() { lsSet(FILTERS_KEY, JSON.stringify(filterPrefs)); }

    /** 表单数值：空/非法 → null */
    function numVal(v) {
        if (v === '' || v === null || v === undefined) return null;
        var n = Number(v);
        return isFinite(n) ? n : null;
    }

    /** HH:mm → 分钟数；非法返回 null */
    function hmToMin(s) {
        var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(s || '').trim());
        if (!m) return null;
        var v = (+m[1]) * 60 + (+m[2]);
        return (v >= 0 && v < 1440) ? v : null;
    }

    /** 秒级时间戳 → 北京时间 HH:mm（UTC+8 显式换算，不依赖浏览器时区，与 fupan_realtime.fmtTime 同口径） */
    function tsToHHmm(sec) {
        var n = Number(sec);
        if (!(n > 0)) return '';
        var d = new Date(n * 1000 + 8 * 3600 * 1000);
        return isNaN(d.getTime()) ? '' : d.toISOString().slice(11, 16);
    }

    /** 解码板数：真实数据 high_days 是中文串（"首板"/"3天3板"），数字编码在 high_days_value
     *  （板数=值>>16：65537→首板1板、196611→3天3板3板）；兼容数字型 high_days 与 continue_num。 */
    function decodeLb(row) {
        if (!row) return null;
        var hv = Number(row.high_days_value);
        if (isFinite(hv) && hv > 0) return Math.floor(hv / 65536);
        var hd = Number(row.high_days);
        if (isFinite(hd) && hd > 0) return Math.floor(hd / 65536);
        var cn = Number(row.continue_num);
        return cn > 0 ? cn : null;
    }

    /**
     * 筛选谓词：启用的条件全部满足才返回 true。
     * 行字段缺失 → 该条件忽略（TODO53：接口没返回的就忽略筛选条件）；无数据行 → 保守显示。
     */
    function matchRow(row, p) {
        if (!row) return true;
        var t1 = hmToMin(p.timeStart), t2 = hmToMin(p.timeEnd);
        if (t1 !== null || t2 !== null) {
            var tm = hmToMin(tsToHHmm(row.last_limit_up_time));
            if (tm !== null) {
                if (t1 !== null && tm < t1) return false;
                if (t2 !== null && tm > t2) return false;
            }
        }
        if (Array.isArray(p.types) && p.types.length) {
            var ty = String(row.limit_up_type || '').trim();
            if (ty && p.types.indexOf(ty) < 0) return false;
        }
        var l1 = numVal(p.lbMin), l2 = numVal(p.lbMax);
        if (l1 !== null || l2 !== null) {
            var lb = decodeLb(row);
            if (lb !== null) {
                if (l1 !== null && lb < l1) return false;
                if (l2 !== null && lb > l2) return false;
            }
        }
        var m1 = numVal(p.mvMin), m2 = numVal(p.mvMax);
        if (m1 !== null || m2 !== null) {
            var v = Number(row.currency_value);
            if (isFinite(v) && v > 0) {
                var yi = v >= 1e6 ? v / 1e8 : v; // 元→亿；已为亿口径则原值
                if (m1 !== null && yi < m1) return false;
                if (m2 !== null && yi > m2) return false;
            }
        }
        return true;
    }

    /** 是否有任一启用的筛选条件 */
    function filtersActive() {
        var p = filterPrefs;
        return hmToMin(p.timeStart) !== null || hmToMin(p.timeEnd) !== null
            || (Array.isArray(p.types) && p.types.length > 0)
            || numVal(p.lbMin) !== null || numVal(p.lbMax) !== null
            || numVal(p.mvMin) !== null || numVal(p.mvMax) !== null;
    }

    /** 筛选应用调度（防抖：拦截数据后到与输入变化共用） */
    var filterApplyTimer = 0;
    function scheduleFilterApply() {
        if (filterApplyTimer) return;
        filterApplyTimer = setTimeout(function () {
            filterApplyTimer = 0;
            applyFilters();
        }, 120);
    }

    /**
     * 应用筛选（DOM 隐藏，不改原站数据流）：
     * 涨停强度 = tab-left 行与各列 swiper-table 同索引行一起隐藏；最强风口 = .list-item 按 name 映射隐藏；
     * 连板天梯不筛（无个股表）。
     */
    function applyFilters() {
        try {
            var active = filtersActive();
            // 涨停强度表
            var items = document.querySelectorAll('.stcokList-box .table-wrapper .tab-item');
            Array.prototype.forEach.call(items, function (item) {
                var tabLeft = item.querySelector('.tab-left');
                if (!tabLeft) return;
                var wrap = item.querySelector('.tab-right .swiper-container > .swiper-wrapper');
                var cols = [];
                if (wrap) {
                    // 收集全部 slide 列：除 swiper-table 外还有 swiper-table-big（时间大字列）、
                    // swiper-table-toBig（封板率）、swiper-fenshi（分时预览），行数一致需统一同步隐藏，
                    // 只匹配 swiper-table 会造成左右行错位（2026-12-01 修复）
                    Array.prototype.forEach.call(wrap.children, function (ch) {
                        if (ch.children && ch.children.length) cols.push(ch);
                    });
                }
                var rows = tabLeft.children;
                for (var i = 0; i < rows.length; i++) {
                    var codeEl = rows[i].querySelector('.tab-left-code');
                    var code = normCode(codeEl && codeEl.textContent);
                    var show = !active || matchRow(code ? rowData[code] : null, filterPrefs);
                    var disp = show ? '' : 'none';
                    if (rows[i].style.display !== disp) rows[i].style.display = disp;
                    for (var j = 0; j < cols.length; j++) {
                        var cell = cols[j].children[i];
                        if (cell && cell.style.display !== disp) cell.style.display = disp;
                    }
                }
            });
            // 最强风口成分股（.stock-list 在天梯 chunk 中也存在，需排除 .board-ladder 内的）
            Array.prototype.forEach.call(document.querySelectorAll('.stock-list'), function (listEl) {
                var p = listEl, isLadder = false;
                while (p) {
                    if (p.classList && p.classList.contains('board-ladder')) { isLadder = true; break; }
                    p = p.parentElement;
                }
                if (isLadder) return;
                var shown = 0;
                Array.prototype.forEach.call(listEl.children, function (it) {
                    if (!it.classList || !it.classList.contains('list-item')) return;
                    var nameEl = it.querySelector('span');
                    var name = String((nameEl && nameEl.textContent) || '').trim();
                    var code = rowNameIndex[name];
                    var show = !active || matchRow(code ? rowData[code] : null, filterPrefs);
                    it.style.display = show ? '' : 'none';
                    if (show) shown++;
                });
                listEl.style.display = (active && !shown) ? 'none' : '';
            });
        } catch (e) {
            console.warn('涨停聚焦筛选应用失败:', e.message);
        }
    }

    // ---------- ④ 连板天梯按板数浅色背景（整行拉通） ----------
    /** 读 .ladder-count 文本"N板"，N≥2 时把 data-zt-h 写到整行容器 .ladder-wrapper，
     *  让左侧板数与右侧股票列表共用同一背景色 */
    function applyLadderColors() {
        Array.prototype.forEach.call(document.querySelectorAll('.board-ladder .count-ladder'), function (group) {
            var cnt = group.querySelector('.ladder-count');
            var m = /(\d+)\s*板/.exec(String((cnt && cnt.textContent) || ''));
            var n = m ? Number(m[1]) : 0;
            var row = group.parentElement;
            if (!row || !row.classList.contains('ladder-wrapper')) return;
            if (n >= 2) {
                if (row.getAttribute('data-zt-h') !== String(n)) row.setAttribute('data-zt-h', String(n));
            } else if (row.hasAttribute('data-zt-h')) {
                row.removeAttribute('data-zt-h');
            }
        });
    }

    /**
     * 连板天梯涨停原因开关（默认开启）：
     * - 股票代码来自天梯 Vue 数据 code_list，不靠名称模糊匹配；
     * - 接口 reason_type 优先，空值由 LatestZTReason 共用缓存兜底；
     * - 开关状态持久化，DOM 重建后由 MutationObserver 幂等重放。
     */
    var LADDER_REASON_KEY = 'zt_ladder_reason_v1';
    var LadderReason = (function () {
        // MutationObserver 观察 childList；本模块写 DOM 时必须防重入，否则会形成死循环
        var applying = false;

        /** 读取开关状态；无历史值时默认开启 */
        function enabled() {
            try {
                var v = localStorage.getItem(LADDER_REASON_KEY);
                return v === null || v === '1';
            } catch (e) { return true; }
        }

        /** 保存开关状态并立即重放天梯名称 */
        function setEnabled(on) {
            try { localStorage.setItem(LADDER_REASON_KEY, on ? '1' : '0'); } catch (e) { /* 存储失败仅影响持久化 */ }
            apply();
        }

        /** 幂等注入/更新开关按钮 */
        function ensureToggle(box) {
            var btn = box.querySelector('.zt-ladder-reason-toggle');
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'zt-ladder-reason-toggle';
                btn.addEventListener('click', function () { setEnabled(!enabled()); });
                box.insertBefore(btn, box.firstChild);
            }
            var on = enabled();
            var text = '涨停原因：' + (on ? '开' : '关');
            if (btn.textContent !== text) btn.textContent = text;
            if (on) btn.classList.remove('off');
            else btn.classList.add('off');
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            return btn;
        }

        /** 只保留股票原始名称，避免叠加历史原因后缀（原因已拆成独立 span） */
        function rawName(span) {
            if (!span.dataset.ztRawName) {
                var clone = span.cloneNode(true);
                var reason = clone.querySelector('.zt-ladder-reason');
                if (reason && reason.parentNode) reason.parentNode.removeChild(reason);
                span.dataset.ztRawName = String(clone.textContent || '')
                    .replace(/\s*（(?:[^）]+)）\s*$/, '').trim();
            }
            return span.dataset.ztRawName;
        }

        /**
         * 把原因文本写到天梯股票名后面：名称（原因）。
         * 取不到代码/原因时只显示原始名称，不影响原有展示。
         */
        function apply() {
            if (applying) return;
            applying = true;
            try {
                var box = document.querySelector('.board-ladder');
                if (!box) return;
                ensureToggle(box);
                var vm = box.__vue__;
                var data = vm && vm['$data'];
                var groups = Array.prototype.slice.call(box.querySelectorAll('.ladder-wrapper'));
                var on = enabled();
                groups.forEach(function (group, gi) {
                    var dg = data && data.list && data.list[gi];
                    var items = group.querySelectorAll('.stock-list .item-wrapper > span');
                    Array.prototype.forEach.call(items, function (span, ii) {
                        var name = rawName(span);
                        if (!name) return;
                        var item = dg && dg.code_list && dg.code_list[ii];
                        var code = (item && normCode(item.code)) || rowNameIndex[name] || '';
                        var reason = '';
                        if (code && on) {
                            reason = reasonText({
                                code: code,
                                reason_type: rowData[code] && rowData[code].reason_type
                            });
                        }
                        var reasonEl = span.querySelector('.zt-ladder-reason');
                        if (on && reason) {
                            // 股票名作为文本节点，原因作为独立 span，便于分别设置蓝/灰颜色
                            var nameNode = span.firstChild && span.firstChild.nodeType === 3
                                ? span.firstChild : document.createTextNode('');
                            if (nameNode.parentNode !== span) span.insertBefore(nameNode, span.firstChild);
                            if (nameNode.nodeValue !== name) nameNode.nodeValue = name;
                            if (!reasonEl) {
                                reasonEl = document.createElement('span');
                                reasonEl.className = 'zt-ladder-reason';
                                span.appendChild(reasonEl);
                            }
                            var reasonTextValue = '（' + reason + '）';
                            if (reasonEl.textContent !== reasonTextValue) reasonEl.textContent = reasonTextValue;
                        } else {
                            if (reasonEl && reasonEl.parentNode) reasonEl.parentNode.removeChild(reasonEl);
                            if (span.textContent !== name) span.textContent = name;
                        }
                    });

                });
            } finally {
                applying = false;
            }
        }

        return { enabled: enabled, setEnabled: setEnabled, apply: apply };
    })();

    // 共用原因缓存异步到达后重放一次，保证首屏 HTTP 慢时也能补上原因
    if (typeof LatestZTReason !== 'undefined' && typeof LatestZTReason.ready === 'function') {
        LatestZTReason.ready().then(function () { LadderReason.apply(); });
    }

    // ---------- TODO55 最强风口：详细/汇总子 tab ----------
    /**
     * 最强风口汇总模块：把原站内容整体视为「详细」，旁路新增「汇总」视图。
     * 只在内容容器旁注入 tab 栏与汇总面板，通过容器切换显示，不改写原站 vendor。
     * 数据源为 capturePoolResponse 缓存的 block_top 板块数组。
     */
    var BestWindSummary = (function () {
        var MODE_KEY = 'zt_best_wind_mode';
        var DEDUP_LEVELS_KEY = 'zt_best_dedup_levels';
        var DEDUP_ON_KEY = 'zt_best_dedup_on';
        var state = {
            body: null, panel: null, tabBar: null,
            mode: lsGet(MODE_KEY) === 'summary' ? 'summary' : 'detail',
            sortKey: 'change', sortDesc: true, sig: ''
        };
        /** 概念去重级别缓存：概念名 -> 0-1000；默认 0 不写入 localStorage */
        var dedupLevels = loadDedupLevels();
        /** 概念去重开关，默认开启 */
        var dedupOn = lsGet(DEDUP_ON_KEY) !== '0';
        /** 去重配置变更计数：纳入渲染签名，确保输入/开关后立即重渲染 */
        var dedupVersion = 0;

        /** HTML 转义：概念名/股票名含特殊字符时避免破坏注入结构 */
        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        /** 读取本地缓存的概念去重级别；非法 JSON 静默降级为空对象 */
        function loadDedupLevels() {
            try {
                var o = JSON.parse(lsGet(DEDUP_LEVELS_KEY) || '{}') || {};
                return (o && typeof o === 'object') ? o : {};
            } catch (e) { return {}; }
        }

        /** 取概念去重级别（非法/缺失按默认 0）；上限 1000 */
        function getDedupLevel(name) {
            var v = Number(dedupLevels[String(name || '')]);
            return isFinite(v) && v > 0 ? Math.min(1000, Math.floor(v)) : 0;
        }

        /** 设置概念去重级别并持久化；0 为默认值，直接从缓存删除不存储 */
        function setDedupLevel(name, v) {
            var n = Number(v);
            n = isFinite(n) ? Math.max(0, Math.min(1000, Math.floor(n))) : 0;
            var key = String(name || '');
            if (!key) return 0;
            if (n === 0) delete dedupLevels[key];
            else dedupLevels[key] = n;
            lsSet(DEDUP_LEVELS_KEY, JSON.stringify(dedupLevels));
            dedupVersion++;
            return n;
        }

        /** 开关概念去重并持久化（默认开启，仅关闭值 '0' 写入本地） */
        function setDedupOn(on) {
            dedupOn = !!on;
            lsSet(DEDUP_ON_KEY, dedupOn ? '1' : '0');
            dedupVersion++;
        }

        /**
         * 概念去重：按「级别降序 > 当前列表排序字段（及方向） > 另一数值字段降序 > 名称」确定处理顺序，
         * 低级别概念剔除已在高级别概念出现过的股票（按 code，缺失回退名称）。
         * TODO58：排序字段跟随 state.sortKey/sortDesc，故按涨停数排序时优先按涨停数去重。
         * @param {Array} blocks 原始板块数组
         * @returns {Array} 股票列表已裁剪的新数组，原数组与原始股票对象不改
         */
        function applyDedup(blocks) {
            var list = (blocks || []).slice();
            if (!dedupOn) return list;
            var k = state.sortKey, dir = state.sortDesc ? -1 : 1;
            var alt = k === 'change' ? 'limit_up_num' : 'change';
            var order = list.slice().sort(function (a, b) {
                // 去重级别始终降序：级别越高越先保留股票
                var la = getDedupLevel(a && a.name), lb = getDedupLevel(b && b.name);
                if (la !== lb) return lb - la;
                // 同级别跟随当前列表排序字段与方向（TODO58）
                if (k === 'name') {
                    var nr = String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'zh-CN') * dir;
                    if (nr) return nr;
                } else {
                    var av = Number(a && a[k]) || 0, bv = Number(b && b[k]) || 0;
                    if (av !== bv) return (av - bv) * dir;
                }
                // 兜底：另一数值字段固定降序，再按名称
                var ax = Number(a && a[alt]) || 0, bx = Number(b && b[alt]) || 0;
                if (ax !== bx) return bx - ax;
                return String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'zh-CN');
            });
            var seen = Object.create(null);
            var keptByName = Object.create(null);
            for (var i = 0; i < order.length; i++) {
                var b = order[i] || {};
                var kept = [];
                var stocks = b.stock_list || [];
                for (var j = 0; j < stocks.length; j++) {
                    var s = stocks[j] || {};
                    var key = normCode(s.code) || ('N:' + String(s.name || ''));
                    if (seen[key]) continue;
                    seen[key] = 1;
                    kept.push(s);
                }
                keptByName[String(b.name || '')] = kept;
            }
            return list.map(function (b) {
                var nb = {};
                for (var k in b) nb[k] = b[k];
                nb.stock_list = keptByName[String(b.name || '')] || [];
                return nb;
            });
        }

        /** 股票最终涨停时间（秒级时间戳字符串），无效值排末尾（升序时最后展示） */
        function lastTime(stock) {
            var n = Number(stock && stock.last_limit_up_time);
            return isFinite(n) && n > 0 ? n : Number.MAX_VALUE;
        }

        /** 股票板数备注：>1板用接口 high（如「4天3板」），缺失时回退「N连板」 */
        function boardTag(stock) {
            var lb = decodeLb(stock);
            if (!(lb > 1)) return '';
            var h = String((stock && stock.high) || '').trim();
            if (h && h !== '首板') return '（' + h + '）';
            return '（' + lb + '连板）';
        }

        /**
         * 板块排序：概念名字典序，涨幅/涨停数按数值序。
         * @param {Array} blocks 板块数组
         * @param {string} key 排序字段 name|change|limit_up_num，省略用当前状态
         * @param {boolean} desc 是否降序，省略用当前状态
         */
        function sortBlocks(blocks, key, desc) {
            var k = key || state.sortKey;
            var dir = (desc === undefined ? state.sortDesc : desc) ? -1 : 1;
            return (blocks || []).slice().sort(function (a, b) {
                if (k === 'name') {
                    return String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'zh-CN') * dir;
                }
                var av = Number(a && a[k]) || 0, bv = Number(b && b[k]) || 0;
                return (av - bv) * dir;
            });
        }

        /** 板块涨幅文本：正数带 + 号，保留两位小数 */
        function changeText(v) {
            var n = Number(v) || 0;
            return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
        }

        /** 秒级时间戳 → 北京时间 HH:mm:ss（UTC+8 显式换算，不依赖浏览器时区） */
        function tsToHMS(sec) {
            var n = Number(sec);
            if (!(n > 0)) return '—';
            var d = new Date(n * 1000 + 8 * 3600 * 1000);
            return isNaN(d.getTime()) ? '—' : d.toISOString().slice(11, 19);
        }

        /** 股票 hover tip 文本：涨停原因 + 首次/最终涨停时间 */
        function tipText(s) {
            var reason = reasonText(s);
            return '涨停原因：' + (reason || '—')
                + '\n首次涨停：' + tsToHMS(s && s.first_limit_up_time)
                + '\n最终涨停：' + tsToHMS(s && s.last_limit_up_time);
        }

        /** 表头排序图标：仅当前排序列显示高亮箭头 */
        function sortIcon(key) {
            if (state.sortKey !== key) return '<span class="zt-sort-ico"></span>';
            return '<span class="zt-sort-ico ' + (state.sortDesc ? 'down' : 'up') + ' active"></span>';
        }

        /** 生成汇总列表 HTML：表头 + 每板块一行（概念/涨幅/涨停数/去重优先级/股票列表） */
        function renderHtml() {
            var blocks = sortBlocks(applyDedup(blockTopData));
            var html = '<div class="zt-sum-head">'
                + '<div class="zt-sum-cell zt-sum-name" data-sort="name">概念' + sortIcon('name') + '</div>'
                + '<div class="zt-sum-cell zt-sum-change" data-sort="change">概念涨幅' + sortIcon('change') + '</div>'
                + '<div class="zt-sum-cell zt-sum-num" data-sort="limit_up_num">涨停数' + sortIcon('limit_up_num') + '</div>'
                + '<div class="zt-sum-cell zt-sum-dedup">概念去重<span class="zt-dedup-switch' + (dedupOn ? ' on' : '') + '" data-dedup-switch="1"><i></i></span></div>'
                + '<div class="zt-sum-cell zt-sum-stocks">股票列表</div>'
                + '</div>';
            for (var i = 0; i < blocks.length; i++) {
                var b = blocks[i] || {};
                var stocks = ((b.stock_list || []).slice()).sort(function (x, y) {
                    return lastTime(x) - lastTime(y);
                });
                var names = '';
                for (var j = 0; j < stocks.length; j++) {
                    var s = stocks[j] || {};
                    var tag = boardTag(s);
                    var tip = esc(tipText(s)).replace(/\n/g, '&#10;');
                    names += (j ? '、' : '') + '<span class="zt-sum-stock" data-tip="' + tip + '">' + esc(s.name) + '</span>'
                        + (tag ? '<span class="zt-sum-tag">' + esc(tag) + '</span>' : '');
                }
                if (!names) names = '<span class="zt-sum-none">—</span>';
                var ch = Number(b.change) || 0;
                var bname = String(b.name || '');
                html += '<div class="zt-sum-row">'
                    + '<div class="zt-sum-cell zt-sum-name">' + esc(b.name) + '</div>'
                    + '<div class="zt-sum-cell zt-sum-change ' + (ch > 0 ? 'up' : ch < 0 ? 'down' : '') + '">' + changeText(b.change) + '</div>'
                    + '<div class="zt-sum-cell zt-sum-num">' + (Number(b.limit_up_num) || 0) + '</div>'
                    + '<div class="zt-sum-cell zt-sum-dedup"><input class="zt-dedup-input" type="number" min="0" max="1000" step="1" value="' + getDedupLevel(bname) + '" data-name="' + esc(bname) + '" aria-label="概念去重优先级"></div>'
                    + '<div class="zt-sum-cell zt-sum-stocks">' + names + '</div>'
                    + '</div>';
            }
            if (!blocks.length) html += '<div class="zt-sum-empty">暂无最强风口数据</div>';
            html += '<div class="zt-sum-foot">未标注连板的一律为首板</div>';
            return html;
        }

        /** 从事件目标向上找带指定属性的元素（避免依赖 closest 的旧 WebView 兼容） */
        function closestAttr(target, limit, attr) {
            var t = target;
            while (t && t !== limit && !(t.getAttribute && t.getAttribute(attr))) t = t.parentElement;
            return (t && t !== limit) ? t : null;
        }

        /** 从事件目标向上找带指定 class 的元素 */
        function closestClass(target, cls) {
            var t = target;
            while (t && t !== document) {
                if (t.classList && t.classList.contains(cls)) return t;
                t = t.parentElement;
            }
            return null;
        }

        /** 幂等创建全局 tip 容器（body 常驻，仅切换 display） */
        function ensureTip() {
            var tip = document.getElementById('ztStockTip');
            if (!tip) {
                tip = document.createElement('div');
                tip.id = 'ztStockTip';
                tip.className = 'zt-stock-tip';
                document.body.appendChild(tip);
            }
            return tip;
        }

        /** tip 跟随鼠标：靠右/下越界时翻到反方向 */
        function positionTip(tip, e) {
            var x = e.clientX + 14, y = e.clientY + 14;
            var w = tip.offsetWidth || 0, h = tip.offsetHeight || 0;
            if (x + w > window.innerWidth - 8) x = Math.max(8, e.clientX - w - 14);
            if (y + h > window.innerHeight - 8) y = Math.max(8, e.clientY - h - 14);
            tip.style.left = x + 'px';
            tip.style.top = y + 'px';
        }

        /** 汇总面板内委托股票名称 hover，显示涨停原因与首末涨停时间 */
        function bindTip(panel) {
            var tip = ensureTip();
            panel.addEventListener('mouseover', function (e) {
                var el = closestAttr(e.target, panel, 'data-tip');
                if (!el) { tip.style.display = 'none'; return; }
                tip.textContent = el.getAttribute('data-tip') || '';
                tip.style.display = 'block';
                positionTip(tip, e);
            });
            panel.addEventListener('mouseout', function (e) {
                if (closestAttr(e.target, panel, 'data-tip')) tip.style.display = 'none';
            });
            panel.addEventListener('mousemove', function (e) {
                if (tip.style.display === 'block') positionTip(tip, e);
            });
        }

        /**
         * 汇总模式下点击「查看全部」弹窗里的概念项时，先切回详细 tab。
         * 捕获阶段先于原站处理器执行，保证原站随后滚动定位到概念卡片时内容可见。
         */
        function bindViewAllFallback() {
            document.addEventListener('click', function (e) {
                if (state.mode !== 'summary') return;
                var item = closestClass(e.target, 'list-item-content');
                if (item && closestClass(item, 'hxm-overlay')) {
                    state.mode = 'detail';
                    lsSet(MODE_KEY, state.mode);
                    applyMode();
                }
            }, true);
        }

        /** 幂等注入：仅在最强风口内容容器存在时创建 tab 栏与汇总面板 */
        function ensure() {
            var body = document.querySelector('.body-wrapper');
            if (!body || !body.querySelector('.block-cell-wrapper')) {
                state.body = null; state.tabBar = null; state.panel = null;
                return false;
            }
            var root = body.parentElement;
            if (!root) return false;
            var tabBar = null, panel = null, i;
            for (i = 0; i < root.children.length; i++) {
                if (root.children[i].classList.contains('zt-best-tabs')) tabBar = root.children[i];
                if (root.children[i].classList.contains('zt-best-summary')) panel = root.children[i];
            }
            if (!tabBar) {
                tabBar = document.createElement('div');
                tabBar.className = 'zt-best-tabs';
                tabBar.innerHTML = '<span class="zt-best-tab" data-mode="detail">详细</span>'
                    + '<span class="zt-best-tab" data-mode="summary">汇总</span>';
                root.insertBefore(tabBar, body);
                tabBar.addEventListener('click', function (e) {
                    var t = closestAttr(e.target, tabBar, 'data-mode');
                    if (!t) return;
                    state.mode = t.getAttribute('data-mode');
                    lsSet(MODE_KEY, state.mode);
                    applyMode();
                    if (state.mode === 'summary') render();
                });
            }
            if (!panel) {
                panel = document.createElement('div');
                panel.className = 'zt-best-summary';
                root.insertBefore(panel, body.nextSibling);
                // 路由切走会销毁注入节点，切回后新建的面板为空；失效签名以强制重建内容
                state.sig = '';
                bindTip(panel);
                panel.addEventListener('click', function (e) {
                    // 概念去重开关：切换后持久化并重建汇总
                    var sw = closestAttr(e.target, panel, 'data-dedup-switch');
                    if (sw) {
                        setDedupOn(!dedupOn);
                        state.sig = '';
                        render();
                        return;
                    }
                    var t = closestAttr(e.target, panel, 'data-sort');
                    if (!t) return;
                    var k = t.getAttribute('data-sort');
                    if (state.sortKey === k) state.sortDesc = !state.sortDesc;
                    else { state.sortKey = k; state.sortDesc = k !== 'name'; }
                    state.sig = '';
                    render();
                });
                // 去重级别输入：change（失焦/回车）时写缓存并重建，避免输入过程中频繁重渲染
                panel.addEventListener('change', function (e) {
                    var inp = e.target;
                    if (!inp || !inp.classList || !inp.classList.contains('zt-dedup-input')) return;
                    setDedupLevel(inp.getAttribute('data-name') || '', inp.value);
                    state.sig = '';
                    render();
                });
            }
            state.body = body; state.tabBar = tabBar; state.panel = panel;
            return true;
        }

        /** 应用当前模式：详细=原内容可见，汇总=新面板可见 */
        function applyMode() {
            if (!state.body || !state.panel || !state.tabBar) return;
            var summary = state.mode === 'summary';
            state.body.style.display = summary ? 'none' : '';
            state.panel.style.display = summary ? '' : 'none';
            Array.prototype.forEach.call(state.tabBar.children, function (t) {
                if (t.getAttribute('data-mode') === state.mode) t.classList.add('active');
                else t.classList.remove('active');
            });
        }

        /** 数据版本或排序变化时才重建汇总 DOM，避免 MutationObserver 死循环 */
        function render() {
            if (!state.panel) return;
            var sig = blockTopVersion + '|' + state.sortKey + '|' + state.sortDesc
                + '|' + (dedupOn ? '1' : '0') + '|' + dedupVersion;
            if (sig === state.sig) return;
            state.sig = sig;
            state.panel.innerHTML = renderHtml();
        }

        /** 由 applyUiOverrides 调用：注入 → 渲染 → 切模式 */
        function sync() {
            if (!ensure()) return;
            render();
            applyMode();
        }

        // 全局捕获：汇总模式下点击「查看全部」概念项时先切回详细（只绑定一次）
        bindViewAllFallback();

        return {
            sync: sync, lastTime: lastTime, boardTag: boardTag, sortBlocks: sortBlocks,
            changeText: changeText, tsToHMS: tsToHMS, tipText: tipText,
            getMode: function () { return state.mode; }, setMode: function (m) {
                state.mode = m === 'summary' ? 'summary' : 'detail';
                lsSet(MODE_KEY, state.mode);
                applyMode();
            },
            setSort: function (key, desc) {
                state.sortKey = (key === 'name' || key === 'limit_up_num') ? key : 'change';
                if (desc !== undefined) state.sortDesc = !!desc;
                state.sig = '';
            },
            getSort: function () { return { key: state.sortKey, desc: state.sortDesc }; },
            applyDedup: applyDedup, getDedupLevel: getDedupLevel, setDedupLevel: setDedupLevel,
            setDedupOn: setDedupOn, isDedupOn: function () { return dedupOn; }
        };
    })();

    /** 板块数据到货后延迟触发汇总刷新（与 Vue 渲染错开，避免竞态） */
    function scheduleBestSummaryRender() {
        setTimeout(function () { BestWindSummary.sync(); }, 80);
    }

    // ---------- TODO62 打板预警：接口数据自建容器 ----------
    /**
     * 打板预警容器：直接消费 change 接口缓存，按时间降序渲染，最新一条在左列顶部。
     * 原站 .boardWran-box 仅隐藏（DOM 保留供 Vue 继续刷新），本容器完全自控。
     */
    var WarningBoard = (function () {
        var state = { box: null, rows: 4, sig: '' };

        /** HTML 转义 */
        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        /** 秒级时间戳 → 北京时间 HH:mm:ss（UTC+8 显式换算） */
        function hms(sec) {
            var n = Number(sec);
            if (!(n > 0)) return '--:--:--';
            var d = new Date(n * 1000 + 8 * 3600 * 1000);
            return isNaN(d.getTime()) ? '--:--:--' : d.toISOString().slice(11, 19);
        }

        /** 异动类型文案 */
        function typeText(t) {
            return t === 'FIRST_LIMIT' ? '首次涨停'
                : t === 'LIMIT_BACK' ? '涨停回封'
                    : t === 'LIMIT_FAILED' ? '涨停炸板' : String(t || '异动');
        }

        /** 按接口 time 降序排列，最新一条在最前（左列顶部） */
        function rows() {
            return warningData.slice().sort(function (a, b) {
                return (Number(b && b.time) || 0) - (Number(a && a.time) || 0);
            });
        }

        /** 渲染条目：只展示当前高度可容纳的最新数据，最多 3 列，防止横向无限增长 */
        function renderHtml() {
            var list = rows().slice(0, state.rows * 3);
            var html = '';
            for (var i = 0; i < list.length; i++) {
                var r = list[i];
                var typeCls = r.type === 'FIRST_LIMIT' ? ' zt-warn-first'
                    : r.type === 'LIMIT_BACK' ? ' zt-warn-back'
                        : r.type === 'LIMIT_FAILED' ? ' zt-warn-fail' : '';
                html += '<div class="zt-warn-item' + typeCls + (i >= state.rows ? ' zt-warn-col-sep' : '') + '">'
                    + hms(r.time) + '【' + typeText(r.type) + '】' + esc(r.name) + '</div>';
            }
            if (!list.length) html = '<div class="zt-warn-empty">暂无打板预警</div>';
            return html;
        }

        /** 幂等注入：有接口数据时隐藏原站卡并放置自建容器；无数据则回退原站卡避免双空卡 */
        function ensure() {
            var wrap = document.querySelector('.swiper-card .swiper-wrapper');
            if (!wrap) return false;
            var origin = document.querySelector('.boardWran-box');
            var cells = wrap.querySelectorAll('.cell-wrapper');
            var lastCell = cells.length ? cells[cells.length - 1] : null;
            var box = document.querySelector('.zt-warning-box');
            if (!warningData.length) {
                if (origin) origin.classList.remove('zt-warn-hidden');
                if (box && box.parentNode) box.parentNode.removeChild(box);
                state.box = null;
                return false;
            }
            if (origin) origin.classList.add('zt-warn-hidden');
            if (!box) {
                box = document.createElement('div');
                box.className = 'zt-warning-box';
                // 原站打板预警卡点击跳转「打板预警」页；自建容器需保留同等行为
                box.addEventListener('click', function () {
                    window.open('https://data.10jqka.com.cn/datacenterph/limitup/battledoreWarn.html', '_blank');
                });
                wrap.appendChild(box);
            }
            if (lastCell && box.previousElementSibling !== lastCell) {
                lastCell.parentNode.insertBefore(box, lastCell.nextSibling);
            }
            state.box = box;
            return true;
        }

        /** 按容器高度估算每列条数并渲染（数据版本/列数变化才重建） */
        function render() {
            if (!state.box) return;
            // 上下各留 10px，行高取实际 line-height（默认 14px），避免底部出现空行/大片留白
            var first = state.box.querySelector('.zt-warn-item');
            var rowH = first ? (parseFloat(getComputedStyle(first).lineHeight) || 14) : 14;
            var available = Math.max(rowH, (state.box.clientHeight || 90) - 20);
            state.rows = Math.max(1, Math.floor(available / rowH));
            state.box.style.setProperty('--zt-warn-rows', String(state.rows));
            var sig = warningVersion + '|' + state.rows;
            if (sig === state.sig) return;
            state.sig = sig;
            state.box.innerHTML = renderHtml();
        }

        function sync() {
            if (!ensure()) return;
            render();
        }

        return { sync: sync, rows: rows, hms: hms, typeText: typeText };
    })();

    /** 预警数据到货后延迟刷新（与 Vue 渲染错开） */
    function scheduleWarningRender() {
        setTimeout(function () { WarningBoard.sync(); }, 80);
    }

    // ---------- TODO67 涨停分类：自建容器（左题材分类 + 右涨停池表格） ----------
    /**
     * 设计：在原站 tab 栏首位注入「涨停分类」项；激活时隐藏原表（tab-box/table-wrapper），
     * 显示自建面板——左侧题材分类列表（board_group_data + 全部），右侧模仿涨停池的表格
     * （数据来自 adapter 已拦截的池行 rowData + 分时 sparkline poolPreview）。
     * 点击题材只重渲染右侧表格，不触碰原站 Vue 状态；sortRows/pickCodes 为纯函数供单测。
     */
    var ZtClassify = (function () {
        // 自建 tab 栏标签：涨停池为首位并作为默认页，涨停分类放在涨停池后面；原站栏整体隐藏
        var TAB_LABELS = ['涨停池', '涨停分类', '冲刺涨停', '连板池', '炸板池', '跌停池'];
        // 原站池类型值：直接调用 TabPanel.handleTabClick(value)，避免隐藏 DOM 后模拟点击失效
        // 涨停分类无原站池类型（空串），其余按下标与原站 tabList 对应
        var TAB_VALUES = ['limit_up_pool', '', 'limit_up', 'continuous_limit_pool', 'open_limit_pool', 'lower_limit_pool'];
        var CACHE_TTL = 10 * 60 * 1000;              // 当日缓存有效期 10 分钟
        var state = { tab: null, bar: null, panel: null, header: null, table: null,
            active: false, theme: '__all__', sortKey: 'last', sortDesc: false, sig: '' };
        var poolCacheTriedKey = '';                  // 已尝试恢复缓存的日期

        /** 从 localStorage 键中发现最近缓存的交易日（刷新后 ztDate 尚未由 XHR 到达时用） */
        function findCachedDate(prefix) {
            try {
                var dates = [];
                for (var i = 0; i < window.localStorage.length; i++) {
                    var k = window.localStorage.key(i);
                    if (k && k.indexOf(prefix) === 0) dates.push(k.slice(prefix.length));
                }
                dates.sort();
                return dates.length ? dates[dates.length - 1] : '';
            } catch (e) { return ''; }
        }

        /**
         * 读取按日期缓存：已收盘的历史日长期复用；当日仅 TTL 内有效
         * @returns {Object|null} 缓存 payload（含 date/at），失效返回 null
         */
        function cacheRead(prefix, date) {
            if (!date) return null;
            try {
                var o = JSON.parse(lsGet(prefix + date) || '{}') || {};
                if (o.date !== date) return null;
                var settled = date < bjToday();      // 指定日为过去且已定型 → 永久复用
                if (!settled && Date.now() - (Number(o.at) || 0) > CACHE_TTL) return null;
                return o;
            } catch (e) { return null; }
        }

        /**
         * TODO69：board_group_data 数据是否已定型，允许写入长期分类缓存。
         * 当天16点前同花顺接口可能仍返回上一交易日数据，因此不落盘。
         */
        function boardCacheSettled(date, bjNow) {
            if (!date) return false;
            // bjNow 若为 Date 对象，需先显式换算成北京时间的 UTC 表示再取年月日/小时
            var d = new Date((bjNow ? bjNow.getTime() : Date.now()) + 8 * 3600 * 1000);
            var p = function (n) { return ('0' + n).slice(-2); };
            var today = '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
            if (date !== today) return date < today;
            return d.getUTCHours() >= 16;
        }

        /** 写入按日期缓存（超限静默失败，不影响主流程） */
        function cacheWrite(prefix, date, data) {
            if (!date) return;
            // TODO69：board_group_data 当日16点前可能是上一交易日数据，禁止写入本地缓存
            if (prefix === 'zt_cls_board_v2_' && !boardCacheSettled(date)) return;
            // TODO72：盘中涨停池是实时数据，禁止把未收盘快照写成本地缓存
            if (prefix === 'zt_cls_pool_' && isTradingSession(date)) return;
            var o = { date: date, at: Date.now() };
            for (var k in data) o[k] = data[k];
            lsSet(prefix + date, JSON.stringify(o));
        }

        /** 从本机缓存恢复涨停池全量行（只恢复已确认全部分页的快照；当日缓存 TTL 内有效） */
        function tryRestorePoolCache() {
            // TODO72：交易时段内一律不读本地涨停池缓存，页面数据只来自实时接口
            if (isTradingSession(bjToday())) return false;
            var date = ztDate || findCachedDate('zt_cls_pool_') || bjToday();
            if (!ztDate && date && date <= bjToday()) ztDate = date;  // 让分类请求也命中同一交易日
            if (poolCacheTriedKey === date) return false;
            poolCacheTriedKey = date;
            var c = cacheRead('zt_cls_pool_', date);
            // complete 标记可防止历史版本只缓存到第 1 页就被复用
            if (!c || !c.rows || c.complete !== true || c.v !== 2) return false;
            for (var code in c.rows) {
                rowData[code] = c.rows[code];
                ztPoolRows[code] = c.rows[code];
                var pv = c.rows[code].time_preview;
                if (Array.isArray(pv) && pv.length >= 2) {
                    ztPoolPreview[code] = {
                        p: pv,
                        c: typeof c.rows[code].change_rate === 'number' ? c.rows[code].change_rate : 0
                    };
                }
                if (ztCodes.indexOf(code) < 0) ztCodes.push(code);
            }
            ztVersion++;
            poolPagesKey = date;
            return true;
        }

        /** 保存当前交易日涨停池全量行（仅在分页全部到货后调用，避免半量快照） */
        function savePoolCache() {
            if (!ztDate || poolPagesPending > 0) return;
            cacheWrite('zt_cls_pool_', ztDate, { v: 2, rows: ztPoolRows, complete: true });
        }

        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        /** 涨幅文本：正数带 + 号两位小数 */
        function changeText(v) {
            var n = Number(v) || 0;
            return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
        }

        /** 字符串排序列（原因/形态） */
        var TEXT_SORT_KEYS = { reason: 'reason_type', type: 'limit_up_type' };

        /** 排序字段取值：change/lb 数值；first/last 时间无效返回 null（恒排末尾）；其余字段数值 */
        function sortVal(row, key) {
            if (!row) return key === 'first' || key === 'last' ? null : -9999;
            if (key === 'change') { var n = Number(row.change_rate); return isFinite(n) ? n : -9999; }
            if (key === 'preview') {
                var pv = row.time_preview;
                var last = (pv && pv.length) ? Number(pv[pv.length - 1]) : NaN;
                return isFinite(last) ? last : -9999;
            }
            if (key === 'lb') return decodeLb(row) || 0;
            if (key === 'first' || key === 'last') return timeVal(row, key);
            var f = TEXT_SORT_KEYS[key] || key;
            var v = Number(row[f]);
            return isFinite(v) ? v : -9999;
        }

        /** 秒级时间戳取值：无效返回 null */
        function timeVal(row, key) {
            if (!row) return null;
            var t = Number(key === 'first' ? row.first_limit_up_time : row.last_limit_up_time);
            return (isFinite(t) && t > 0) ? t : null;
        }

        /**
         * 行排序（纯函数，供单测）：name 中文名典序；change/lb 数值序；
         * first/last 时间序（无效时间恒排末尾，不随升降序翻转）
         * @param {Array} rows 池行数组
         * @param {string} key name|change|lb|first|last
         * @param {boolean} desc 是否降序
         */
        function sortRows(rows, key, desc) {
            var dir = desc ? -1 : 1;
            return (rows || []).slice().sort(function (a, b) {
                if (key === 'name' || TEXT_SORT_KEYS[key]) {
                    var f = TEXT_SORT_KEYS[key] || 'name';
                    return String((a && a[f]) || '').localeCompare(String((b && b[f]) || ''), 'zh-CN') * dir;
                }
                if (key === 'first' || key === 'last') {
                    var av = timeVal(a, key), bv = timeVal(b, key);
                    if (av === null && bv === null) return 0;
                    if (av === null) return 1;
                    if (bv === null) return -1;
                    return (av - bv) * dir;
                }
                return (sortVal(a, key) - sortVal(b, key)) * dir;
            });
        }

        /** 表头排序箭头：上下三角与原站 nav-icon 一致，选中列染红 */
        function sortIcon(key) {
            var active = state.sortKey === key;
            return '<span class="zt-cls-nav"><i class="' + (active && !state.sortDesc ? 'up' : '') + '"></i>'
                + '<i class="' + (active && state.sortDesc ? 'down' : '') + '"></i></span>';
        }

        /** 左侧题材分类列表 HTML：全部 + 各题材（按涨停数降序） */
        function sideHtml() {
            var groups = (boardGroups && boardGroups.groups || []).slice()
                .sort(function (a, b) { return (b.num || 0) - (a.num || 0); });
            var html = '<div class="zt-cls-side-item' + (state.theme === '__all__' ? ' on' : '')
                + '" data-theme="__all__">全部<span>' + ztCodes.length + '</span></div>';
            for (var i = 0; i < groups.length; i++) {
                var g = groups[i];
                html += '<div class="zt-cls-side-item' + (state.theme === g.name ? ' on' : '')
                    + '" data-theme="' + esc(g.name) + '">' + esc(g.name) + '<span>' + (g.num || 0) + '</span></div>';
            }
            if (!groups.length) html += '<div class="zt-cls-none">暂无题材分类<br>（接口失败或当日无数据）</div>';
            return html;
        }

        /** 秒级时间戳 → 北京时间 HH:mm:ss（与原站首末涨停时间列一致） */
        function hms(sec) {
            var n = Number(sec);
            if (!(n > 0)) return '—';
            var d = new Date(n * 1000 + 8 * 3600 * 1000);
            return isNaN(d.getTime()) ? '—' : d.toISOString().slice(11, 19);
        }

        /** 金额/市值格式化：原始元值转万/亿，已是字符串则原样展示 */
        function fmtAmt(v) {
            if (v === null || v === undefined || v === '') return '—';
            var n = Number(v);
            if (!isFinite(n)) return String(v);
            if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿';
            if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(2) + '万';
            return String(Math.round(n * 100) / 100);
        }

        /** 百分比字段（接口已是百分数值） */
        function fmtPct(v) {
            var n = Number(v);
            return (isFinite(n) ? n.toFixed(2) : '—') + '%';
        }

        /** 近一年涨停封板率：接口字段 limit_up_suc_rate，0~1 小数需 ×100 */
        function fmtRate(v) {
            var n = Number(v);
            if (!isFinite(n)) return '—';
            return (n > 0 && n <= 1 ? n * 100 : n).toFixed(2) + '%';
        }

        /** 右侧表格 HTML：列/格式与原站涨停池一致，默认沿用原站行序（sortKey=''） */
        function mainHtml() {
            var codes = pickCodes(boardGroups && boardGroups.groups, ztCodes, state.theme);
            var rows = [];
            for (var i = 0; i < codes.length; i++) {
                // 分类面板固定使用涨停池行；其他池响应可能覆盖 rowData，不能直接用
                var r = ztPoolRows[codes[i]] || rowData[codes[i]];
                if (r) rows.push(r);
            }
            if (state.sortKey) rows = sortRows(rows, state.sortKey, state.sortDesc);
            var html = '<div class="zt-cls-mainhead"><span>涨停池 · ' + esc(
                state.theme === '__all__' ? '全部' : state.theme) + '（' + rows.length + '）</span>'
                + '<a class="zt-cls-img" target="_blank" rel="noopener" title="summary_image：同花顺交易日16点后更新当天数据；16点前可能仍显示上一交易日，15-16点可能404" href="'
                + esc(summaryImageUrl(ztDate || bjToday())) + '">涨停简图↗</a></div>';
            html += '<div class="zt-cls-head-row zt-cls-head-wide">'
                + '<div class="zt-cls-c1" data-sort="name">股票' + sortIcon('name') + '</div>'
                + '<div class="zt-cls-c0" data-sort="preview">分时预览' + sortIcon('preview') + '</div>'
                + '<div class="zt-cls-c2" data-sort="change">涨幅' + sortIcon('change') + '</div>'
                + '<div class="zt-cls-c3" data-sort="reason">涨停原因' + sortIcon('reason') + '</div>'
                + '<div class="zt-cls-c4" data-sort="first">首次涨停' + sortIcon('first') + '</div>'
                + '<div class="zt-cls-c5" data-sort="last">最后涨停' + sortIcon('last') + '</div>'
                + '<div class="zt-cls-c6" data-sort="type">涨停形态' + sortIcon('type') + '</div>'
                + '<div class="zt-cls-c7" data-sort="open_num">开板次数' + sortIcon('open_num') + '</div>'
                + '<div class="zt-cls-c8" data-sort="high_days">最高板' + sortIcon('high_days') + '</div>'
                + '<div class="zt-cls-c9" data-sort="order_volume">封单量' + sortIcon('order_volume') + '</div>'
                + '<div class="zt-cls-c10" data-sort="order_amount">封单额' + sortIcon('order_amount') + '</div>'
                + '<div class="zt-cls-c11" data-sort="turnover_rate">换手率' + sortIcon('turnover_rate') + '</div>'
                + '<div class="zt-cls-c12" data-sort="currency_value">流通市值' + sortIcon('currency_value') + '</div>'
                + '<div class="zt-cls-c13" data-sort="limit_up_suc_rate">近一年涨停封板率' + sortIcon('limit_up_suc_rate') + '</div></div>';
            for (i = 0; i < rows.length; i++) {
                var r = rows[i];
                var ch = Number(r.change_rate) || 0;
                var pv = ztPoolPreview[normCode(r.code)] || poolPreview[normCode(r.code)];
                html += '<div class="zt-cls-row zt-cls-head-wide">'
                    + '<div class="zt-cls-c1"><span class="zt-cls-name">' + esc(r.name) + '</span>'
                    + '<span class="zt-cls-code">' + esc(normCode(r.code)) + '</span></div>'
                    + '<div class="zt-cls-c0">' + miniPreviewSvg(pv && pv.p, pv ? pv.c : 0) + '</div>'
                    + '<div class="zt-cls-c2 ' + (ch > 0 ? 'up' : ch < 0 ? 'down' : '') + '">'
                    + fmtPct(r.change_rate)
                    + '<span class="zt-cls-price">' + esc(r.latest || r['10'] || '—') + '</span></div>'
                    + '<div class="zt-cls-c3">' + esc(reasonText(r) || '—') + '</div>'
                    + '<div class="zt-cls-c4">' + hms(r.first_limit_up_time) + '</div>'
                    + '<div class="zt-cls-c5">' + hms(r.last_limit_up_time) + '</div>'
                    + '<div class="zt-cls-c6">' + esc(r.limit_up_type || '—') + '</div>'
                    + '<div class="zt-cls-c7">' + (r.open_num === undefined ? '—' : esc(r.open_num)) + '</div>'
                    + '<div class="zt-cls-c8">' + esc(r.high_days || '—') + '</div>'
                    + '<div class="zt-cls-c9">' + fmtAmt(r.order_volume) + '</div>'
                    + '<div class="zt-cls-c10">' + fmtAmt(r.order_amount) + '</div>'
                    + '<div class="zt-cls-c11">' + fmtPct(r.turnover_rate) + '</div>'
                    + '<div class="zt-cls-c12">' + fmtAmt(r.currency_value) + '</div>'
                    + '<div class="zt-cls-c13">' + fmtRate(r.limit_up_suc_rate) + '</div>'
                    + '</div>';
            }
            if (!rows.length) html += '<div class="zt-cls-none">该题材暂无涨停池数据</div>';
            return html;
        }

        /** 标记自建 tab 栏的选中项 */
        function markTab(i) {
            if (!state.bar) return;
            for (var k = 0; k < state.bar.children.length; k++) {
                state.bar.children[k].classList.toggle('on', k === i);
            }
        }

        /**
         * 切换原站池：优先调用 TabPanel Vue 方法，选中态与表格由 Vue 同步；
         * 模拟点击在原站栏隐藏后可能只改 class 不换表，是选中/数据不一致的根因。
         */
        function switchOriginalTab(idx) {
            if (idx < 0 || !TAB_VALUES[idx]) return;
            // Vue 换表后重建 Swiper，需在多个时机把视图拉回数据列，保持 10px 间隙
            setTimeout(refreshSwiperLayout, 300);
            setTimeout(refreshSwiperLayout, 1000);
            setTimeout(refreshSwiperLayout, 2000);
            setTimeout(refreshSwiperLayout, 3000);
            var wrapper = document.querySelector('.stcokList-box .select-wrapper-top .tab-panel-wrapper');
            var vm = wrapper && wrapper.closest('[data-v-33461d16]');
            vm = vm && vm.__vue__;
            if (vm && typeof vm.handleTabClick === 'function') {
                vm.handleTabClick(TAB_VALUES[idx]);
                markTab(idx);
                return;
            }
            // 兜底：找不到 TabPanel 组件时退回父组件方法，保证数据切换不中断
            var box = document.querySelector('.stcokList-box');
            vm = box && box.__vue__;
            if (vm && typeof vm.handleTabClick === 'function') {
                vm.handleTabClick(TAB_VALUES[idx]);
                markTab(idx);
            }
        }

        /**
         * 幂等注入自建 tab 栏（独立 DOM，不碰原站 Vue scoped 节点——注入 .tab-item 因缺 data-v-*
         * 不会命中原站样式，导致挤压错乱）。原站 tab 栏整体隐藏，点击其他标签时转发给原站 tab 项。
         */
        function ensureTab() {
            var top = document.querySelector('.stcokList-box .select-wrapper-top');
            if (!top) { state.tab = null; state.bar = null; return false; }
            var origBar = top.querySelector('.tab-panel-wrapper');
            var bar = top.querySelector('.zt-cls-tabs');
            if (!bar) {
                bar = document.createElement('div');
                bar.className = 'zt-cls-tabs';
                // 路由切走会销毁自建 tab/面板；新栏按实例重新走默认页，旧节点引用与签名必须清空
                bar.__ztRestored = false;
                state.active = false;
                state.panel = null;
                state.header = null;
                state.table = null;
                state.sig = '';
                var html = '';
                for (var i = 0; i < TAB_LABELS.length; i++) {
                    html += '<div class="zt-cls-tab" data-i="' + i + '">' + TAB_LABELS[i] + '</div>';
                }
                bar.innerHTML = html;
                bar.addEventListener('click', function (e) {
                    var t = e.target;
                    while (t && t !== bar && !(t.getAttribute && t.getAttribute('data-i'))) t = t.parentElement;
                    if (!t || t === bar) return;
                    var idx = Number(t.getAttribute('data-i')) || 0;
                    bar.__ztUserInteracted = true;   // 用户已手动选择，默认页切换不再覆盖
                    if (idx === 1) { activate(); return; }
                    deactivate();
                    switchOriginalTab(idx);
                });
                top.insertBefore(bar, origBar || top.firstChild);
            }
            // 原站栏保持隐藏（自建栏承担展示与点击）；Vue 重渲染后再次隐藏
            if (origBar) origBar.style.display = 'none';
            state.bar = bar;
            state.tab = bar.children[0];
            if (!state.active) {
                // 未激活分类时跟随原站选中 tab 高亮
                var sel = origBar ? origBar.querySelector('.tab-item.select') : null;
                var selText = sel ? String(sel.textContent || '').trim() : '涨停池';
                for (var k2 = 0; k2 < bar.children.length; k2++) {
                    bar.children[k2].classList.toggle('on', TAB_LABELS[k2] === selText);
                }
            }
            // 每次新建自建 tab 栏默认进入涨停池；不再记忆上次选项，避免选中态与数据不一致
            if (!bar.__ztRestored && origBar && origBar.querySelectorAll('.tab-item').length) {
                bar.__ztRestored = true;
                setTimeout(function () {
                    if (!document.contains(bar) || bar.__ztUserInteracted || state.active) return;
                    deactivate();
                    markTab(0);
                    switchOriginalTab(0);
                }, 120);
            }
            return true;
        }

        /** 读取原站涨停池表格当前展示的代码与顺序（保证「全部」与涨停池完全一致） */
        function readDomCodes() {
            var box = document.querySelector('.stcokList-box');
            var out = [];
            if (!box) return out;
            // 原站一个 .tab-left 容器内逐行放 .tab-left-code，需取全部行代码而非首个容器
            var els = box.querySelectorAll('.table-wrapper .tab-left-code');
            for (var i = 0; i < els.length; i++) {
                var code = normCode(els[i].textContent);
                if (code && out.indexOf(code) < 0) out.push(code);
            }
            return out;
        }

        /** 幂等创建面板（插入到 .table-wrapper 之后）；返回 panel 或 null */
        function ensurePanel() {
            var box = document.querySelector('.stcokList-box');
            if (!box) return null;
            var panel = box.querySelector('.zt-cls-panel');
            if (!panel) {
                panel = document.createElement('div');
                panel.className = 'zt-cls-panel';
                panel.style.display = 'none';
                panel.innerHTML = '<div class="zt-cls-side"></div><div class="zt-cls-main"></div>';
                var tw = box.querySelector('.table-wrapper');
                if (tw && tw.parentNode === box) box.insertBefore(panel, tw.nextSibling);
                else box.appendChild(panel);
                bindPanel(panel);
            }
            return panel;
        }

        /** 激活：以原站当前行序为「全部」数据 → 隐藏原表 → 显示面板 → 拉分类数据 */
        function activate() {
            if (!ensureTab()) return;
            tryRestorePoolCache();   // 先复用已定型日的池缓存（当日 TTL 内也可复用）
            // 分类数据源只允许来自涨停池接口/缓存；读取当前 DOM 会把连板池/炸板池代码误当涨停池行
            if (!ztCodes.length) {
                var boxVm = document.querySelector('.stcokList-box');
                boxVm = boxVm && boxVm.__vue__;
                if (boxVm && boxVm.nowType !== 'limit_up_pool') switchOriginalTab(0);
            }
            // 分页响应与分类响应到达时间不同，固定延迟强制重建一次，确保全部 37 条最终落地
            setTimeout(function () {
                if (state.active) ZtClassify.forceRender();
            }, 1500);
            // 每次进入分类默认「全部 + 最终涨停时间升序」；该排序也避免 render() 读取当前池 DOM 行序
            state.theme = '__all__';
            state.sortKey = 'last';
            state.sortDesc = false;
            state.active = true;
            markTab(1);
            var panel = ensurePanel();
            if (!panel) return;
            state.panel = panel;
            panel.style.display = 'flex';
            hideOriginal(true);
            fetchBoardGroup(false);
            state.sig = '';   // 路由切走重建后内容为空，强制重建
            render();
        }

        /** 停用：恢复原表显示 + 收起面板（自建栏高亮由调用方 markTab 设置） */
        function deactivate() {
            state.active = false;
            if (state.header) state.header.style.display = '';
            if (state.table) state.table.style.display = '';
            if (state.panel) state.panel.style.display = 'none';
        }

        /** 隐藏原站表头/表体（Vue 重渲染新节点后 sync 会重新隐藏）；show=true 隐藏 */
        function hideOriginal(show) {
            var box = document.querySelector('.stcokList-box');
            if (!box) return;
            state.header = box.querySelector('.select-wrapper-top .tab-box');
            state.table = box.querySelector('.table-wrapper');
            if (state.header) state.header.style.display = show ? 'none' : '';
            if (state.table) state.table.style.display = show ? 'none' : '';
        }

        /** 面板事件委托：题材切换 + 表头排序 */
        function bindPanel(panel) {
            panel.addEventListener('click', function (e) {
                var t = e.target;
                while (t && t !== panel && !(t.getAttribute && t.getAttribute('data-theme'))) t = t.parentElement;
                if (t && t !== panel) {
                    state.theme = t.getAttribute('data-theme') || '__all__';
                    state.sig = '';
                    render();
                    return;
                }
                t = e.target;
                while (t && t !== panel && !(t.getAttribute && t.getAttribute('data-sort'))) t = t.parentElement;
                if (!t || t === panel) return;
                var k = t.getAttribute('data-sort');
                if (state.sortKey === k) state.sortDesc = !state.sortDesc;
                else { state.sortKey = k; state.sortDesc = k !== 'name'; }
                state.sig = '';
                render();
            });
        }

        /** 签名变化才重建面板 DOM（避免 MutationObserver 反复写 DOM） */
        function render() {
            if (!state.panel || !state.active) return;
            // 「全部」只在原站当前就是涨停池时同步 DOM 行序；其他池 DOM 不能污染分类数据源
            if (state.theme === '__all__' && !state.sortKey) {
                var vmNow = document.querySelector('.stcokList-box');
                vmNow = vmNow && vmNow.__vue__;
                if (vmNow && vmNow.nowType === 'limit_up_pool') {
                    var domCodes = readDomCodes();
                    if (domCodes.length && domCodes.join(',') !== ztCodes.join(',')) {
                        ztCodes = domCodes;
                        ztVersion++;
                    }
                }
            }
            // 盘中实时池行增加/变化时重建题材分组，避免使用上一次的旧分类
            if (isTradingSession(bjToday()) && intradayGroupVersion !== ztVersion) {
                boardGroups = buildGroupsFromPoolRows();
                boardVersion++;
                intradayGroupVersion = ztVersion;
            }
            var sig = ztVersion + '|' + boardVersion + '|' + state.theme
                + '|' + state.sortKey + '|' + state.sortDesc + '|' + (ztDate || '');
            if (sig === state.sig) return;
            state.sig = sig;
            state.panel.querySelector('.zt-cls-side').innerHTML = sideHtml();
            state.panel.querySelector('.zt-cls-main').innerHTML = mainHtml();
        }

        /** 主动拉取题材分类（盘中直接用实时涨停池原因分组，不读/不写 board_group_data 缓存） */
        function fetchBoardGroup(force) {
            var today = bjToday();
            var intraday = isTradingSession(today);
            var date = ztDate || (intraday ? today : findCachedDate('zt_cls_board_v2_')) || today;
            if (!ztDate && date && date <= today) ztDate = date;
            // 盘中分组只跟随涨停池行版本重建；重复调用不能递增版本，否则 observer 会死循环
            if (intraday) {
                if (!force && boardFetchedDate === today && intradayGroupVersion === ztVersion && boardGroups) return;
                boardGroups = buildGroupsFromPoolRows();
                boardVersion++;
                intradayGroupVersion = ztVersion;
                boardFetchedDate = today;
                scheduleZtClassifyRender();
                return;
            }
            if (!force && boardFetchedDate === date) return;
            // 先读本机缓存：历史已收盘日长期复用；当日 TTL 内复用，避免重复请求
            var cached = force ? null : cacheRead('zt_cls_board_v2_', date);
            if (cached && cached.groups) {
                boardGroups = { groups: cached.groups, byCode: cached.byCode || Object.create(null) };
                boardVersion++;
                boardFetchedDate = date;
                scheduleZtClassifyRender();
                return;
            }
            boardFetchedDate = date;
            if (typeof nativeFetch !== 'function') return;
            nativeFetch.call(window, proxify(classifyUrl(date)))
                .then(function (r) { return r.json(); })
                .then(function (payload) {
                    var parsed = parseBoardGroup(payload);
                    if (parsed.groups.length) {
                        boardGroups = parsed;
                        boardVersion++;
                        cacheWrite('zt_cls_board_v2_', date,
                            { groups: parsed.groups, byCode: parsed.byCode });
                        scheduleZtClassifyRender();
                    }
                })
                .catch(function (e) {
                    // 失败允许下次激活重试（代理偶发抖动）；控制台留痕便于排查
                    boardFetchedDate = '';
                    console.warn('涨停题材分类拉取失败:', e && e.message);
                });
        }

        /** applyUiOverrides 主流程调用：注入 tab；激活态时维持隐藏与渲染 */
        function sync() {
            if (!ensureTab()) return;
            if (!state.active) return;
            tryRestorePoolCache();
            fetchBoardGroup(false);   // 交易日/缓存变化后再试（内部按日期去重）
            var panel = ensurePanel();
            if (panel) {
                // 路由切回后是新节点，必须重置签名，否则 render() 会误判为已渲染而留下空面板
                if (state.panel !== panel) { state.panel = panel; state.sig = ''; }
                panel.style.display = 'flex';
            }
            hideOriginal(true);
            render();
        }

        // 页面初始化即预热缓存：刷新 URL 后分类面板立即可用，不必等池接口 XHR 到达
        setTimeout(function () { tryRestorePoolCache(); }, 0);

        return {
            sync: sync, activate: activate, deactivate: deactivate, fetchBoardGroup: fetchBoardGroup,
            savePoolCache: savePoolCache, tryRestorePoolCache: tryRestorePoolCache,
            parseBoardGroup: parseBoardGroup, pickCodes: pickCodes, sortRows: sortRows,
            classifyUrl: classifyUrl, summaryImageUrl: summaryImageUrl,
            boardCacheSettled: boardCacheSettled,
            isTradingSession: isTradingSession,
            buildGroupsFromPoolRows: buildGroupsFromPoolRows,
            isActive: function () { return state.active; },
            theme: function () { return state.theme; },
            /** 数据到货后强制重建，避免渲染签名未变化留下空面板 */
            forceRender: function () { state.sig = ''; render(); },
            /** 再次进入涨停强度时复位到涨停池：隐藏分类面板、清交互标记、切回原站涨停池 */
            resetToDefault: function () {
                deactivate();
                state.active = false;
                if (state.bar) state.bar.__ztUserInteracted = false;
                markTab(0);
                switchOriginalTab(0);
            }
        };
    })();

    /** 分类数据到货后延迟刷新（与 Vue 渲染错开，避免竞态） */
    function scheduleZtClassifyRender() {
        setTimeout(function () { ZtClassify.forceRender(); }, 80);
    }

    /** 父应用再次激活涨停强度时 iframe 不重载，通过消息把自建页复位到默认涨停池 */
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('message', function (e) {
            if (e && e.data && e.data.type === 'dailystock:ztfocus:activate') {
                ZtClassify.resetToDefault();
            }
        });
    }

    // ---------- 筛选条件弹窗（自建独立 DOM：打开/关闭/应用全部自控，不依赖 vendor 弹层内部状态） ----------
    var FILTER_DIALOG_HTML = '<div class="zt-fd-head">筛选条件<span class="zt-fd-x" title="关闭并应用">×</span></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">最后涨停</span>'
        + '<input class="zt-pf-in" data-k="timeStart" placeholder="09:25" maxlength="5">'
        + '<i>~</i>'
        + '<input class="zt-pf-in" data-k="timeEnd" placeholder="14:50" maxlength="5"></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">涨停形态</span>'
        + '<label class="zt-pf-ck"><input type="checkbox" value="换手板">换手板</label>'
        + '<label class="zt-pf-ck"><input type="checkbox" value="一字板">一字板</label>'
        + '<label class="zt-pf-ck"><input type="checkbox" value="T字板">T字板</label>'
        + '<span class="zt-pf-hint">全不选=全部</span></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">板数</span>'
        + '<input class="zt-pf-in zt-pf-num" data-k="lbMin" placeholder="1" inputmode="numeric">'
        + '<i>~</i>'
        + '<input class="zt-pf-in zt-pf-num" data-k="lbMax" placeholder="10" inputmode="numeric"></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">市值(亿)</span>'
        + '<input class="zt-pf-in zt-pf-num" data-k="mvMin" placeholder="20" inputmode="numeric">'
        + '<i>~</i>'
        + '<input class="zt-pf-in zt-pf-num" data-k="mvMax" placeholder="500" inputmode="numeric"></div>'
        + '<div class="zt-fd-foot">'
        + '<button class="zt-fd-apply" type="button">应用筛选</button>'
        + '<button class="zt-fd-clear" type="button">清空条件</button>'
        + '<span class="zt-pf-hint">条件自动记忆</span></div>';

    /** 创建自建筛选弹窗（遮罩+对话框常驻 body，display 切换；绑定交互）；幂等 */
    function ensureFilterDialog() {
        if (document.getElementById('ztFilterMask')) return;
        var mask = document.createElement('div');
        mask.id = 'ztFilterMask';
        mask.className = 'zt-filter-mask';
        mask.style.display = 'none';
        var box = document.createElement('div');
        box.innerHTML = '<div class="zt-filter-dialog">' + FILTER_DIALOG_HTML + '</div>';
        var dialog = box.firstChild;
        mask.appendChild(dialog);
        document.body.appendChild(mask);
        // 读取输入 → prefs
        function collect() {
            Array.prototype.forEach.call(dialog.querySelectorAll('input[data-k]'), function (inp) {
                filterPrefs[inp.getAttribute('data-k')] = String(inp.value || '').trim();
            });
            filterPrefs.types = [];
            Array.prototype.forEach.call(dialog.querySelectorAll('.zt-pf-ck input'), function (c2) {
                if (c2.checked) filterPrefs.types.push(c2.value);
            });
        }
        /** 关闭弹窗：保存条件；apply=true 时应用筛选重渲染列表（关闭即生效） */
        function close(apply) {
            collect();
            saveFilterPrefs();
            mask.style.display = 'none';
            if (apply) applyFilters();
        }
        /** 回填：prefs → 输入框 */
        function fillInputs() {
            Array.prototype.forEach.call(dialog.querySelectorAll('input[data-k]'), function (inp) {
                var k = inp.getAttribute('data-k');
                inp.value = filterPrefs[k] !== undefined && filterPrefs[k] !== null ? filterPrefs[k] : '';
            });
            Array.prototype.forEach.call(dialog.querySelectorAll('.zt-pf-ck input'), function (c2) {
                c2.checked = filterPrefs.types.indexOf(c2.value) >= 0;
            });
        }
        // 应用筛选 = 保存 + 应用 + 关闭；× 与遮罩空白同效（关闭即生效）
        dialog.querySelector('.zt-fd-apply').addEventListener('click', function () { close(true); });
        dialog.querySelector('.zt-fd-x').addEventListener('click', function () { close(true); });
        mask.addEventListener('click', function (e) {
            if (e.target === mask) close(true);
        });
        // 清空条件：复位 + 立即应用（弹窗保持打开，便于继续设置）
        dialog.querySelector('.zt-fd-clear').addEventListener('click', function () {
            var base = emptyFilters();
            for (var k in base) filterPrefs[k] = base[k];
            saveFilterPrefs();
            fillInputs();
            applyFilters();
        });
        // 打开：回填 + 显示
        mask.__ztOpen = function () {
            fillInputs();
            mask.style.display = 'flex';
        };
    }

    /** 在原站筛选触发器（.checkbox-popup）旁注入「条件筛选」入口按钮；幂等（vendor 重渲染后自动补建） */
    function ensureFilterEntry() {
        var anchor = document.querySelector('.stcokList-box .checkbox-box .checkbox-popup')
            || document.querySelector('.checkbox-box .checkbox-popup')
            || document.querySelector('.checkbox-popup');
        if (!anchor || !anchor.parentElement || anchor.parentElement.querySelector('.zt-filter-btn')) return;
        var btn = document.createElement('span');
        btn.className = 'zt-filter-btn';
        btn.textContent = '条件筛选';
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            var mask = document.getElementById('ztFilterMask');
            if (mask && mask.__ztOpen) mask.__ztOpen();
        });
        if (anchor.nextSibling) anchor.parentElement.insertBefore(btn, anchor.nextSibling);
        else anchor.parentElement.appendChild(btn);
    }

    /** 原站分页依赖 document scroll；列表改为内层滚动后需把触底事件转发给原站 Vue */
    function bindOriginalTableScroll() {
        var box = document.querySelector('.stcokList-box');
        if (!box) return;
        var table = null;
        for (var i = 0; i < box.children.length; i++) {
            var child = box.children[i];
            if (child.classList && child.classList.contains('table-wrapper')) {
                table = child;
                break;
            }
        }
        if (!table || table.__ztScrollForwardBound) return;
        table.__ztScrollForwardBound = true;
        table.addEventListener('scroll', function () {
            // 只在接近内层列表底部时转发，避免每次滚动都触发原站翻页
            if (table.scrollHeight - table.scrollTop - table.clientHeight > 80) return;
            if (table.__ztLoadMoreTimer) return;
            table.__ztLoadMoreTimer = setTimeout(function () {
                table.__ztLoadMoreTimer = null;
                var evt;
                if (typeof Event === 'function') evt = new Event('scroll');
                else if (typeof document.createEvent === 'function') {
                    evt = document.createEvent('Event');
                    evt.initEvent('scroll', false, false);
                }
                if (evt) document.dispatchEvent(evt);
            }, 120);
        }, { passive: true });
    }

    function applyUiOverrides() {
        try {
            // 把内层滚动触底事件转发给原站分页逻辑，保持涨停池等 tab 能继续加载后续页
            bindOriginalTableScroll();

            // 广告banner：整块移除，避免继续发图片请求和保留跳转逻辑入口
            var banner = document.querySelector('.baner-wrapper');
            if (banner && banner.parentNode) banner.parentNode.removeChild(banner);

            // 打板预警：保留原节点及其 .board-message（Vue 持续刷新列表），
            // 去掉自定义标题与包裹层；移到 6 个数据卡最后并撑满剩余空白区域。
            var wrap = document.querySelector('.swiper-card .swiper-wrapper');
            var warn = document.querySelector('.boardWran-box');
            if (wrap && warn) {
                var header = warn.querySelector('.cell-header');
                if (header && header.parentNode) header.parentNode.removeChild(header);
                var body = warn.querySelector('.cell-body');
                var msg = warn.querySelector('.board-message');
                if (body && msg && msg.parentNode !== warn) {
                    warn.insertBefore(msg, body);
                    if (body.parentNode) body.parentNode.removeChild(body);
                }
                // 位置：始终跟在最后一个数据卡后（Vue 重渲染后也能纠正）
                var cells = wrap.querySelectorAll('.cell-wrapper');
                var lastCell = cells.length ? cells[cells.length - 1] : null;
                if (lastCell && lastCell.parentNode && warn.previousElementSibling !== lastCell) {
                    lastCell.parentNode.insertBefore(warn, lastCell.nextSibling);
                }
                // 预警改为多列列表，禁用原站 swiper 的 transform 翻动，避免列表跳变
                if (msg && !msg.__ztWarnListMode) {
                    var swc = msg.querySelector('.swiper-container');
                    if (swc && swc.swiper && swc.swiper.autoplay) {
                        swc.swiper.autoplay.stop();
                    }
                    msg.__ztWarnListMode = true;
                }
                // 多列网格：按卡片高度算每列条数；倒序显示（最新在左列顶部）
                if (msg) {
                    var wrapperEl = msg.querySelector('.swiper-wrapper');
                    if (wrapperEl) {
                        var slides = wrapperEl.querySelectorAll('.swiper-slide');
                        var rowH = slides.length ? (slides[0].offsetHeight || 18) : 18;
                        var rows = Math.max(1, Math.floor((msg.clientHeight || 90) / Math.max(rowH, 1)));
                        wrapperEl.style.setProperty('--zt-warn-rows', String(rows));
                        // 倒序：按消息内 HH:MM:SS 比较，把末尾较新的消息移到最前
                        // （只移动末尾新增项，不整体反转，避免 Vue 追加后顺序错乱）
                        function warnTime(el) {
                            var m = String((el && el.textContent) || '').match(/\d{2}:\d{2}:\d{2}/);
                            return m ? m[0] : '';
                        }
                        var arr = Array.prototype.slice.call(wrapperEl.children);
                        var needSort = false;
                        for (var k = 1; k < arr.length; k++) {
                            var pt = warnTime(arr[k - 1]), ct = warnTime(arr[k]);
                            if (pt && ct && pt < ct) { needSort = true; break; }
                        }
                        function byTimeDesc(a, b) {
                            var ta = warnTime(a), tb = warnTime(b);
                            if (ta && tb) return ta < tb ? 1 : (ta > tb ? -1 : 0);
                            return 0;
                        }
                        if (needSort) {
                            arr.sort(byTimeDesc);
                            for (var n = 0; n < arr.length; n++) wrapperEl.appendChild(arr[n]);
                            // Vue 可能在本次排序后异步把新消息插回末尾，延迟补排一次
                            setTimeout(function () {
                                var arr2 = Array.prototype.slice.call(wrapperEl.children);
                                arr2.sort(byTimeDesc);
                                for (var m = 0; m < arr2.length; m++) wrapperEl.appendChild(arr2[m]);
                            }, 150);
                        }
                        // 列分隔：DOM 已按时间降序，首列（最新）不加，其余列左侧虚线
                        var sortedSlides = wrapperEl.querySelectorAll('.swiper-slide');
                        for (var si = 0; si < sortedSlides.length; si++) {
                            if (si >= rows) sortedSlides[si].classList.add('zt-warn-col-sep');
                            else sortedSlides[si].classList.remove('zt-warn-col-sep');
                        }
                    }
                    // 最新在最左，滚动保持在左端
                    if (msg.scrollLeft > 0) msg.scrollLeft = 0;
                }
            }

            appendPriceSubText();
            // TODO53：常驻缩小版分时预览条（注入/同步）+ 完整版打开态监听
            syncMiniStrips();
            watchFenshiOpen();
            // TODO53：筛选优化（自建条件弹窗 / 行筛选 / 天梯配色）
            ensureFilterEntry();
            ensureFilterDialog();
            applyFilters();
            applyLadderColors();
            // TODO71：连板天梯涨停原因开关与股票名称后缀（幂等重放）
            LadderReason.apply();
            // TODO55：最强风口详细/汇总子 tab（幂等注入 + 数据变化才重渲染）
            BestWindSummary.sync();
            // TODO67：涨停分类自建容器（tab 注入；激活态维持隐藏/渲染，签名变化才写 DOM）
            ZtClassify.sync();
            // TODO62：打板预警自建容器只在接口数据到达时由 scheduleWarningRender 调用，
            // 不放进 MutationObserver 主流程，避免 DOM 写入触发观察器造成页面无响应。
        } catch (e) {
            console.warn('涨停聚焦UI适配失败:', e.message);
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'vendor/zt_ui_override.css?v=74';
        document.head.appendChild(link);
        applyUiOverrides();
        if (typeof MutationObserver !== 'undefined') {
            var observer = new MutationObserver(function () { applyUiOverrides(); });
            observer.observe(document.documentElement || document, { childList: true, subtree: true });
        }
        // 宽度覆盖（右移让出 mini 分时列 + 列宽调整）应用后通知原站 Swiper 重新计算，
        // 确保右侧列铺满内容区且 transform 不残留过期偏移
        setTimeout(function () {
            refreshSwiperLayout();
            if (typeof Event === 'function') window.dispatchEvent(new Event('resize'));
        }, 600);
    });

    window.__ZT_PROXY_ADAPTER__ = true;
    // 诊断入口（验证用）：池接口捕获的分时预览数据
    window.__ZT_MINI_DEBUG__ = function () { return poolPreview; };
    // 诊断/单测入口（TODO53）：筛选谓词与数据缓存
    window.__ZT_FILTER_DEBUG__ = {
        matchRow: matchRow,
        decodeLb: decodeLb,
        tsToHHmm: tsToHHmm,
        getPrefs: function () { return JSON.parse(JSON.stringify(filterPrefs)); },
        filtersActive: filtersActive,
        applyFilters: applyFilters,
        rowData: function () { return rowData; },
        rowNameIndex: function () { return rowNameIndex; },
        injectRows: function (rows) {
            for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                var c = normCode(r && r.code);
                if (!c) continue;
                rowData[c] = r;
                if (r.name) rowNameIndex[String(r.name).trim()] = c;
            }
        },
        // TODO71 连板天梯涨停原因开关诊断/单测入口
        ladderReason: {
            key: LADDER_REASON_KEY,
            enabled: LadderReason.enabled,
            setEnabled: LadderReason.setEnabled,
            apply: LadderReason.apply
        },
        // TODO55 最强风口汇总诊断/单测入口
        bestSummary: {
            blocks: function () { return blockTopData; },
            version: function () { return blockTopVersion; },
            lastTime: BestWindSummary.lastTime,
            boardTag: BestWindSummary.boardTag,
            sortBlocks: BestWindSummary.sortBlocks,
            changeText: BestWindSummary.changeText,
            tsToHMS: BestWindSummary.tsToHMS,
            tipText: BestWindSummary.tipText,
            getMode: BestWindSummary.getMode,
            setMode: BestWindSummary.setMode,
            getSort: BestWindSummary.getSort,
            setSort: BestWindSummary.setSort,
            // TODO56 概念去重诊断/单测入口
            dedup: {
                apply: BestWindSummary.applyDedup,
                getLevel: BestWindSummary.getDedupLevel,
                setLevel: BestWindSummary.setDedupLevel,
                setOn: BestWindSummary.setDedupOn,
                isOn: BestWindSummary.isDedupOn
            },
            injectBlocks: function (blocks) {
                blockTopData = blocks || [];
                blockTopVersion++;
                BestWindSummary.sync();
            }
        },
        // TODO62 打板预警自建容器诊断/单测入口
        warning: {
            rows: WarningBoard.rows,
            hms: WarningBoard.hms,
            typeText: WarningBoard.typeText,
            /** 单测入口：模拟 change 接口增量到达（内部做合并去重） */
            append: mergeWarningData,
            inject: function (list) {
                warningData = list || [];
                warningVersion++;
                WarningBoard.sync();
            }
        },
        // TODO67 涨停分类诊断/单测入口
        classify: {
            parse: ZtClassify.parseBoardGroup,
            pickCodes: ZtClassify.pickCodes,
            sortRows: ZtClassify.sortRows,
            classifyUrl: ZtClassify.classifyUrl,
            summaryImageUrl: ZtClassify.summaryImageUrl,
            boardCacheSettled: ZtClassify.boardCacheSettled,
            isTradingSession: ZtClassify.isTradingSession,
            buildGroupsFromPoolRows: ZtClassify.buildGroupsFromPoolRows,
            groups: function () { return boardGroups ? boardGroups.groups : []; },
            byCode: function () { return boardGroups ? boardGroups.byCode : null; },
            ztCodes: function () { return ztCodes.slice(); },
            date: function () { return ztDate; },
            isActive: ZtClassify.isActive,
            theme: ZtClassify.theme,
            refresh: function () { ZtClassify.fetchBoardGroup(true); },
            /** 注入测试数据：payload=board_group_data 响应，codes=涨停池代码，date=YYYYMMDD */
            inject: function (payload, codes, date) {
                ztDate = date || '';
                ztCodes = (codes || []).slice();
                ztVersion++;
                boardGroups = parseBoardGroup(payload || {});
                boardVersion++;
                boardFetchedDate = ztDate;
                ZtClassify.sync();
            }
        }
    };
})();
