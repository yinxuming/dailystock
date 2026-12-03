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
            || raw.indexOf('data.10jqka.com.cn/dataapi/limit_up') >= 0;
        if (!isTarget) return url;
        var base = String(proxyBase() || PROXY_FALLBACK).replace(/\/+$/, '');
        return base + '/proxy?target=' + encodeURIComponent(raw);
    }

    // 原站 Vue 应用通过 axios 发起 XHR；改写 open，保留原对象方法与原型链
    var NativeXHR = window.XMLHttpRequest;
    function ProxiedXHR() {
        var xhr = new NativeXHR();
        var nativeOpen = xhr.open;
        xhr.open = function (method, url) {
            // 记录改写前 URL，用于池接口响应捕获（缩小版分时预览数据源）
            xhr.__ztUrl = String(url || '');
            xhr.addEventListener('load', function () { capturePoolResponse(xhr); });
            arguments[1] = proxify(url);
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

    /** 拦截池接口响应：抓取 code→time_preview(9004)/change_rate + TODO53 全字段行缓存 */
    function capturePoolResponse(xhr) {
        try {
            var url = String(xhr.__ztUrl || '');
            if (url.indexOf('/dataapi/limit_up/') < 0) return;
            var d = JSON.parse(xhr.responseText);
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
                        warningData = d.data.slice();
                        warningVersion++;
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
            for (var i = 0; i < list.length; i++) {
                var row = list[i];
                var code = normCode(row && row.code);
                if (!code) continue;
                // TODO53：全字段缓存（code→row + 名称索引），供筛选谓词使用
                rowData[code] = row;
                if (row.name) rowNameIndex[String(row.name).trim()] = code;
                captured = true;
                if (!Array.isArray(row.time_preview) || row.time_preview.length < 2) continue;
                poolPreview[code] = {
                    p: row.time_preview,
                    c: typeof row.change_rate === 'number' ? row.change_rate : 0
                };
                changed = true;
            }
            if (changed) {
                poolDataVersion++;
                syncMiniStrips();
            }
            if (captured) scheduleFilterApply();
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
            Array.prototype.forEach.call(bodyRights, function (tabRight) {
                var strip = ensureStrip(tabRight, false);
                var tabLeft = tabRight.parentElement && tabRight.parentElement.querySelector('.tab-left');
                var rows = tabLeft ? tabLeft.children : [];
                var sig = [];
                for (var i = 0; i < rows.length; i++) {
                    var codeEl = rows[i].querySelector('.tab-left-code');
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

    /** 宽度让位后通知 Swiper 重新测量（容器宽度变化必须 update，否则 transform 过期露底） */
    function refreshSwiperLayout() {
        var containers = document.querySelectorAll(
            '.stcokList-box .swiper-container');
        Array.prototype.forEach.call(containers, function (swc) {
            try {
                if (swc.swiper && typeof swc.swiper.update === 'function') swc.swiper.update();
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
            var reason = String((s && s.reason_type) || '').trim();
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

        /** 渲染条目：HH:mm:ss【类型】名称；非首列加虚线分隔 */
        function renderHtml() {
            var list = rows();
            var html = '';
            for (var i = 0; i < list.length; i++) {
                var r = list[i];
                html += '<div class="zt-warn-item' + (i >= state.rows ? ' zt-warn-col-sep' : '') + '">'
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
            state.rows = Math.max(1, Math.floor((state.box.clientHeight || 90) / 22));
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

    function applyUiOverrides() {
        try {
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
            // TODO55：最强风口详细/汇总子 tab（幂等注入 + 数据变化才重渲染）
            BestWindSummary.sync();
            // TODO62：打板预警自建容器只在接口数据到达时由 scheduleWarningRender 调用，
            // 不放进 MutationObserver 主流程，避免 DOM 写入触发观察器造成页面无响应。
        } catch (e) {
            console.warn('涨停聚焦UI适配失败:', e.message);
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'vendor/zt_ui_override.css?v=38';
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
            inject: function (list) {
                warningData = list || [];
                warningVersion++;
                WarningBoard.sync();
            }
        }
    };
})();
