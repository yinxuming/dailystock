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

    /** 拦截池接口响应：抓取 code→time_preview(9004)/change_rate */
    function capturePoolResponse(xhr) {
        try {
            var url = String(xhr.__ztUrl || '');
            if (url.indexOf('/dataapi/limit_up/') < 0) return;
            var d = JSON.parse(xhr.responseText);
            // 池接口行数据在 data.info（实测 2026-11-30），兼容 data.list 兜底
            var list = d && d.data && (d.data.info || d.data.list);
            if (!Array.isArray(list)) return;
            var changed = false;
            for (var i = 0; i < list.length; i++) {
                var row = list[i];
                var code = normCode(row && row.code);
                if (!code || !Array.isArray(row.time_preview) || row.time_preview.length < 2) continue;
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

    function applyUiOverrides() {
        try {
            // 广告banner：整块移除，避免继续发图片请求和保留跳转逻辑入口
            var banner = document.querySelector('.baner-wrapper');
            if (banner && banner.parentNode) banner.parentNode.removeChild(banner);

            // 打板预警：保留原节点及其 .board-message（Vue 持续刷新列表），
            // 去掉自定义标题与包裹层，让原站预警 Swiper 列表直接展示并滚动；
            // 移到第3个数据卡「涨停打开」后面。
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
                if (!warn.classList.contains('zt-warning-cell')) {
                    warn.classList.add('zt-warning-cell');
                    var cells = wrap.querySelectorAll('.cell-wrapper');
                    if (cells.length >= 3 && cells[2].parentNode) {
                        cells[2].parentNode.insertBefore(warn, cells[2].nextSibling);
                    }
                }
                // 预警改为多行列表，禁用原站 swiper 的 transform 翻动，避免列表跳变
                if (msg && !msg.__ztWarnListMode) {
                    var swc = msg.querySelector('.swiper-container');
                    if (swc && swc.swiper && swc.swiper.autoplay) {
                        swc.swiper.autoplay.stop();
                    }
                    msg.__ztWarnListMode = true;
                }
                // 消息流：新消息追加到底部后滚动到最底，旧消息依次向上顶出，
                // 满屏时最新一条始终完整显示在底部。
                if (msg && msg.scrollHeight > msg.clientHeight) {
                    msg.scrollTop = msg.scrollHeight;
                }
            }

            appendPriceSubText();
            // TODO53：常驻缩小版分时预览条（注入/同步）+ 完整版打开态监听
            syncMiniStrips();
            watchFenshiOpen();
        } catch (e) {
            console.warn('涨停聚焦UI适配失败:', e.message);
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'vendor/zt_ui_override.css?v=17';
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
})();
