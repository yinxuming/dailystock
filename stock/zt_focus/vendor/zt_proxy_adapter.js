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

    // 主题使用当前项目暗色风格：只在原站样式之后追加覆盖，不改业务结构
    document.addEventListener('DOMContentLoaded', function () {
        try { document.body.classList.add('black-new'); } catch (e) { /* 忽略 */ }
        var style = document.createElement('style');
        style.textContent = [
            'html,body,#app{background:#0f141f!important;color:#d8e1ee!important}',
            '.van-nav-bar,.van-tab,.van-cell,.van-popup,.van-dialog{background:#151c29!important;color:#d8e1ee!important}',
            '.van-tab--active{color:#4dabf7!important}',
            'table,th,td,.van-cell{border-color:#2b3444!important}',
            'img[src*="card_bg"],img[src*="empty"]{opacity:.85}'
        ].join('');
        document.head.appendChild(style);
    });

    window.__ZT_PROXY_ADAPTER__ = true;
})();
