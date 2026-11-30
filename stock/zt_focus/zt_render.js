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
        page.innerHTML = '<iframe id="ztFocusFrame" class="zt-focus-frame"'
            + ' title="涨停聚焦（同花顺原站本地产物）"'
            + ' src="zt_focus/index.html#/limtupStrength"></iframe>';
        initialized = true;
    }

    /** tab 激活钩子：首次进入时加载 iframe，后续切回不重载 */
    function onTabActivated() {
        init();
    }

    return { init, onTabActivated };
})();
