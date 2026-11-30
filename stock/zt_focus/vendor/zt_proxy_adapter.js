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
    function escapeHtml(value) {
        return String(value === null || value === undefined ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function applyUiOverrides() {
        try {
            // 广告banner：整块移除，避免继续发图片请求和保留跳转逻辑入口
            var banner = document.querySelector('.baner-wrapper');
            if (banner && banner.parentNode) banner.parentNode.removeChild(banner);

            // 打板预警：保留原节点（保留Vue点击跳转事件），替换成与数据卡一致的文字卡片，
            // 并移动到第3个数据卡「涨停打开」后面。
            var wrap = document.querySelector('.swiper-card .swiper-wrapper');
            var warn = document.querySelector('.boardWran-box');
            if (wrap && warn && !warn.classList.contains('zt-warning-cell')) {
                var cells = wrap.querySelectorAll('.cell-wrapper');
                var msg = warn.querySelector('.board-message');
                var text = msg ? String(msg.innerText || msg.textContent || '').trim() : '';
                warn.classList.add('zt-warning-cell');
                warn.innerHTML = '<div class="cell-header"><span>打板预警</span></div>'
                    + '<div class="cell-body"><div class="zt-warn-text" title="' + escapeHtml(text) + '">'
                    + (escapeHtml(text) || '暂无预警') + '</div></div>';
                if (cells.length >= 3 && cells[2].parentNode) {
                    cells[2].parentNode.insertBefore(warn, cells[2].nextSibling);
                }
            }
        } catch (e) {
            console.warn('涨停聚焦UI适配失败:', e.message);
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'vendor/zt_ui_override.css';
        document.head.appendChild(link);
        applyUiOverrides();
        if (typeof MutationObserver !== 'undefined') {
            var observer = new MutationObserver(function () { applyUiOverrides(); });
            observer.observe(document.documentElement || document, { childList: true, subtree: true });
        }
    });

    window.__ZT_PROXY_ADAPTER__ = true;
})();
