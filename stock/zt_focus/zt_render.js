/**
 * TODO52 涨停聚焦嵌入器
 * 直接加载同花顺原站本地化产物 index.html，不在我方重画业务页面。
 * 原站 HTML/CSS/JS 保持原样，仅由 vendor/zt_proxy_adapter.js 改写网络层。
 */
const ZTFocus = (function () {

    let initialized = false;

    /** 初始化：只在页面容器中插入 iframe，业务功能全部由原站本地产物提供 */
    function init() {
        if (initialized) return;
        const page = document.getElementById('page-ztfocus');
        if (!page) return;
        // iframe src 带动态时间戳参数防缓存：本页 HTML 内部虽对 adapter/css 用 ?v=N 控制，
        // 但 iframe 自身的 HTML 若无版本参数会被浏览器缓存旧版（旧 HTML 引用旧 adapter，
        // 表现为定制列丢失等）。时间戳参数保证外壳每次加载都取最新 HTML（HTML 极小，代价可忽略）。
        page.innerHTML = '<iframe id="ztFocusFrame" class="zt-focus-frame"'
            + ' title="涨停聚焦（同花顺原站本地产物）"'
            + ' src="zt_focus/index.html?cb=' + Date.now() + '#/limtupStrength"></iframe>';
        initialized = true;
    }

    /** tab 激活钩子：首次进入时加载 iframe，后续切回不重载，仅通知子页复位到默认涨停池 */
    function onTabActivated() {
        init();
        const frame = document.getElementById('ztFocusFrame');
        if (frame && frame.contentWindow) {
            try {
                frame.contentWindow.postMessage({ type: 'dailystock:ztfocus:activate' }, '*');
            } catch (e) { /* 子页尚未就绪时忽略，首次加载自带默认页逻辑 */ }
        }
    }

    return { init, onTabActivated };
})();
