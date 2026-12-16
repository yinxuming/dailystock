/**
 * TODO52 / v182 涨停聚焦嵌入器
 * 加载同花顺原站本地化产物；顶部 tab（涨停强度/最强风口/连板天梯）
 * 通过 postMessage 与父页面双向同步，支持 #/ztfocus/{sub} URL 直达与地址栏回写。
 */
const ZTFocus = (function () {
    let initialized = false;
    let pendingSub = 'limtupStrength';
    let skipReset = false;
    const SUB_TABS = ['limtupStrength', 'bestTureye', 'linkBoardLadder'];

    /**
     * 初始化：插入 iframe（带防缓存时间戳 + URL 直达子路由），并监听子页路由上报。
     * 主流程：创建 iframe → 收到子页 route 消息 → 派发 subchange 让 main.js 更新地址栏。
     */
    function init() {
        if (initialized) return;
        const page = document.getElementById('page-ztfocus');
        if (!page) return;
        const sub = SUB_TABS.indexOf(pendingSub) >= 0 ? pendingSub : 'limtupStrength';
        page.innerHTML = '<iframe id="ztFocusFrame" class="zt-focus-frame"'
            + ' title="涨停聚焦（同花顺原站本地产物）"'
            + ' src="zt_focus/index.html?cb=' + Date.now() + '#/' + sub + '"></iframe>';
        initialized = true;
        const frame = document.getElementById('ztFocusFrame');
        window.addEventListener('message', function (e) {
            const d = e.data;
            if (!d || d.type !== 'dailystock:ztfocus:route' || d.from !== 'ztfocus') return;
            if (!frame || e.source !== frame.contentWindow) return;
            if (SUB_TABS.indexOf(d.sub) < 0) return;
            document.dispatchEvent(new CustomEvent('dailystock:subchange', {
                detail: { page: 'ztfocus', sub: d.sub }
            }));
        });
    }

    /**
     * tab 激活钩子：首次加载 iframe；再次切回且非 URL 直达时通知子页复位到默认涨停池。
     * skipReset 由 presetSub 置位，避免 URL 直达的 tab 被复位消息覆盖。
     */
    function onTabActivated() {
        init();
        const frame = document.getElementById('ztFocusFrame');
        if (frame && frame.contentWindow && !skipReset) {
            try {
                frame.contentWindow.postMessage({ type: 'dailystock:ztfocus:activate' }, '*');
            } catch (e) { /* 子页尚未就绪时忽略，首次加载自带默认页逻辑 */ }
        }
        skipReset = false;
    }

    /** URL 直达：预置子 tab；iframe 已创建则立即下发切 tab 指令 */
    function presetSub(sub) {
        if (SUB_TABS.indexOf(sub) < 0) sub = 'limtupStrength';
        pendingSub = sub;
        skipReset = true;
        const frame = document.getElementById('ztFocusFrame');
        if (initialized && frame && frame.contentWindow) switchSub(sub);
    }

    /** 向子页下发切 tab 指令；子页未就绪时退回预设，待 init 写入 iframe src */
    function switchSub(sub) {
        if (SUB_TABS.indexOf(sub) < 0) sub = 'limtupStrength';
        const frame = document.getElementById('ztFocusFrame');
        if (!initialized || !frame || !frame.contentWindow) { pendingSub = sub; return; }
        try {
            frame.contentWindow.postMessage({
                type: 'dailystock:ztfocus:switch', sub: sub, from: 'main'
            }, '*');
        } catch (e) { /* 跨域环境忽略 */ }
    }

    return { init: init, presetSub: presetSub, switchSub: switchSub, onTabActivated: onTabActivated };
})();
window.ZTFocus = ZTFocus;
