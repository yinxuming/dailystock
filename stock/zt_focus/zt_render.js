/**
 * TODO52 涨停聚焦渲染层
 * 主 Tab：涨停强度 / 最强风口 / 连板天梯；涨停强度内切三池与涨停预警。
 * 仅负责 DOM 渲染与交互，数据统一来自 ZTData，避免页面直连接口。
 */
const ZTFocus = (function () {

    const MAIN_TABS = [
        { key: 'strength', label: '涨停强度' },
        { key: 'wind', label: '最强风口' },
        { key: 'ladder', label: '连板天梯' }
    ];
    const SUB_TABS = [
        { key: 'zt', label: '涨停池' },
        { key: 'continuous', label: '连板池' },
        { key: 'zb', label: '炸板池' },
        { key: 'dt', label: '跌停池' },
        { key: 'warning', label: '涨停预警' }
    ];
    const POOL_COLUMNS = {
        zt: [
            ['name', '名称'], ['code', '代码'], ['preview', '分时预览'], ['price', '现价'],
            ['change', '涨跌幅%'], ['amount', '成交额'], ['turnover', '换手%'],
            ['sealFund', '封单额'], ['firstSealTime', '首次封板'], ['lastSealTime', '最后封板'],
            ['openCount', '开板'], ['lbCount', '连板'], ['stats', '几天几板'], ['reason', '涨停原因']
        ],
        continuous: [
            ['name', '名称'], ['code', '代码'], ['preview', '分时预览'], ['price', '现价'],
            ['change', '涨跌幅%'], ['amount', '成交额'], ['sealFund', '封单额'],
            ['firstSealTime', '首次封板'], ['lastSealTime', '最后封板'], ['lbCount', '连板'], ['stats', '几天几板']
        ],
        zb: [
            ['name', '名称'], ['code', '代码'], ['preview', '分时预览'], ['price', '现价'],
            ['change', '涨跌幅%'], ['amount', '成交额'], ['turnover', '换手%'],
            ['firstSealTime', '首次封板'], ['openCount', '开板']
        ],
        dt: [
            ['name', '名称'], ['code', '代码'], ['price', '现价'], ['change', '涨跌幅%'],
            ['amount', '成交额'], ['firstSealTime', '首次跌停'], ['lastSealTime', '最后跌停']
        ]
    };

    let initialized = false;
    let board = null;
    let changes = [];
    let state = { date: '', main: 'strength', sub: 'zt', includeST: false, includeNew: false };
    let el = {};

    /** HTML 转义：接口文本可能包含换行/尖括号，渲染前统一处理 */
    function esc(v) {
        return String(v === null || v === undefined ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /** 数值展示：空值显示 --，大数换算为亿/万 */
    function fmt(v, digits) {
        if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '--';
        const n = Number(v);
        const d = digits === undefined ? 2 : digits;
        if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(d) + '亿';
        if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(d) + '万';
        return n.toFixed(d);
    }

    /** 分时预览迷你图：复用数组数据，本地生成 SVG，不依赖外部图表库运行 */
    function miniSpark(values) {
        if (!Array.isArray(values) || values.length < 2) return '<span class="zt-muted">--</span>';
        const nums = values.map(Number).filter(Number.isFinite);
        if (nums.length < 2) return '<span class="zt-muted">--</span>';
        const min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
        const span = max - min || 1;
        const pts = nums.map((v, i) =>
            (i / (nums.length - 1) * 220).toFixed(1) + ',' + (48 - (v - min) / span * 42).toFixed(1)).join(' ');
        const color = nums[nums.length - 1] >= nums[0] ? '#f05b5b' : '#26a269';
        return '<svg class="zt-spark" viewBox="0 0 220 52" preserveAspectRatio="none">' +
            '<polyline fill="none" stroke="' + color + '" stroke-width="1.6" points="' + pts + '"></polyline></svg>';
    }

    /** 结构初始化：只建一次骨架，后续刷新仅替换内部内容 */
    function buildSkeleton() {
        const page = document.getElementById('page-ztfocus');
        if (!page) return;
        page.innerHTML =
            '<header class="page-header zt-header">' +
            '  <h2 class="page-title">涨停聚焦</h2>' +
            '  <div class="header-actions zt-toolbar">' +
            '    <label class="zt-date-label">日期：<input type="date" id="ztDate" class="date-picker"></label>' +
            '    <span id="ztMeta" class="data-date"></span>' +
            '    <label class="zt-check"><input type="checkbox" id="ztIncludeST">显示ST</label>' +
            '    <label class="zt-check"><input type="checkbox" id="ztIncludeNew">显示未开板新股</label>' +
            '    <button id="ztRefresh" class="btn btn-primary" title="强制刷新同花顺涨停聚焦接口">刷新</button>' +
            '  </div>' +
            '</header>' +
            '<div id="ztMainTabs" class="sub-tabs zt-main-tabs"></div>' +
            '<div id="ztWarn" class="zt-warn" style="display:none"></div>' +
            '<div id="ztBody" class="zt-body"></div>' +
            '<div id="ztModal" class="zt-modal" style="display:none">' +
            '  <div class="zt-modal-mask"></div>' +
            '  <div class="zt-modal-box"><button class="zt-modal-close" type="button">×</button>' +
            '    <h3 id="ztModalTitle"></h3><div id="ztModalBody"></div></div>' +
            '</div>';
        el = {
            date: document.getElementById('ztDate'),
            meta: document.getElementById('ztMeta'),
            includeST: document.getElementById('ztIncludeST'),
            includeNew: document.getElementById('ztIncludeNew'),
            refresh: document.getElementById('ztRefresh'),
            mainTabs: document.getElementById('ztMainTabs'),
            warn: document.getElementById('ztWarn'),
            body: document.getElementById('ztBody'),
            modal: document.getElementById('ztModal'),
            modalTitle: document.getElementById('ztModalTitle'),
            modalBody: document.getElementById('ztModalBody')
        };
        state.date = (typeof StockAPI !== 'undefined' && StockAPI.todayStr)
            ? StockAPI.todayStr() : new Date().toISOString().slice(0, 10);
        el.date.value = state.date;
    }

    /** 主 tab / 子 tab 渲染 */
    function renderTabs() {
        el.mainTabs.innerHTML = MAIN_TABS.map(t =>
            '<button class="sub-tab' + (state.main === t.key ? ' active' : '') +
            '" data-zt-main="' + t.key + '">' + t.label + '</button>').join('');
    }

    /** 顶部统计条与错误提示 */
    function renderMeta() {
        if (!board) { el.meta.textContent = '暂无数据'; return; }
        const total = board.zt.length + board.continuous.length;
        el.meta.textContent = '数据日期 ' + board.date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')
            + ' · 涨停 ' + board.zt.length + ' · 连板 ' + board.continuous.length
            + ' · 炸板 ' + board.zb.length + ' · 跌停 ' + board.dt.length
            + ' · 概念 ' + board.wind.length + (board.errors.length ? ' · 部分接口失败' : '');
        el.warn.style.display = board.errors.length ? '' : 'none';
        el.warn.textContent = board.errors.join('；');
    }

    /** 通用池表渲染：列定义驱动，减少三池重复实现 */
    function renderPoolTable(key) {
        const cols = POOL_COLUMNS[key] || POOL_COLUMNS.zt;
        let rows = board[key] || [];
        if (!state.includeNew) rows = rows.filter(r => !r.isNew);
        const reasonMap = new Map();
        (board.wind || []).forEach(b => b.stocks.forEach(s => {
            if (!reasonMap.has(s.code)) reasonMap.set(s.code, s.reasonInfo || s.reasonType || '暂无涨停原因');
        }));
        const head = '<tr><th>#</th>' + cols.map(c => '<th data-zt-col="' + c[0] + '">' + c[1] + '</th>').join('') + '</tr>';
        const body = rows.map((r, i) => {
            const cells = cols.map(c => {
                const k = c[0];
                if (k === 'preview') return '<td class="zt-preview">' + miniSpark(r.timePreview) + '</td>';
                if (k === 'reason') {
                    const txt = r.reasonType || reasonMap.get(r.code) || '';
                    return '<td class="zt-reason" title="' + esc(txt) + '" data-zt-reason="' + esc(r.code) +
                        '" data-zt-name="' + esc(r.name) + '">' + esc(txt || '--') + '</td>';
                }
                if (['amount', 'sealFund', 'floatMV'].includes(k)) return '<td title="' + esc(r[k]) + '">' + fmt(r[k]) + '</td>';
                const v = r[k];
                return '<td title="' + esc(v) + '">' + esc(v === null || v === undefined || v === '' ? '--' : v) + '</td>';
            }).join('');
            return '<tr>' + '<td>' + (i + 1) + '</td>' + cells + '</tr>';
        }).join('');
        el.body.innerHTML = '<div class="zt-sub-tabs">' + SUB_TABS.map(t =>
            '<button class="sub-tab' + (state.sub === t.key ? ' active' : '') +
            '" data-zt-sub="' + t.key + '">' + t.label + '</button>').join('') + '</div>' +
            '<div class="table-wrapper zt-table-wrapper"><table class="stock-table zt-table" id="ztPoolTable">' +
            '<thead>' + head + '</thead><tbody>' + (body || '<tr><td colspan="' + (cols.length + 1) + '">暂无数据</td></tr>') +
            '</tbody></table></div>';
        if (typeof TableColSettings !== 'undefined') {
            TableColSettings.apply(document.getElementById('ztPoolTable'), {
                key: 'zt_focus_' + key, lockKeys: ['名称'], disableSave: true
            });
        }
    }

    /** 涨停预警列表：首次涨停 / 回封 / 炸板事件流 */
    function renderWarning() {
        const rows = changes.map(c =>
            '<tr><td>' + esc(new Date(c.time * 1000).toLocaleTimeString('zh-CN', { hour12: false })) + '</td>' +
            '<td>' + esc(c.code) + '</td><td>' + esc(c.name) + '</td>' +
            '<td class="zt-tag-' + esc(c.type) + '">' + esc(c.typeText) + '</td>' +
            '<td>' + fmt(c.orderAmount) + '</td><td>' + fmt(c.turnover) + '</td></tr>').join('');
        el.body.innerHTML = '<div class="zt-sub-tabs">' + SUB_TABS.map(t =>
            '<button class="sub-tab' + (state.sub === t.key ? ' active' : '') +
            '" data-zt-sub="' + t.key + '">' + t.label + '</button>').join('') + '</div>' +
            '<div class="table-wrapper zt-table-wrapper"><table class="stock-table zt-table"><thead><tr>' +
            '<th>时间</th><th>代码</th><th>名称</th><th>事件</th><th>封单额</th><th>成交额</th></tr></thead><tbody>' +
            (rows || '<tr><td colspan="6">暂无实时异动</td></tr>') + '</tbody></table></div>';
    }

    /** 最强风口：概念板块卡片 + 成分股表格 */
    function renderWind() {
        const cards = board.wind.map((b, idx) =>
            '<section class="zt-wind-card"><header><span class="zt-wind-no">' + (idx + 1) + '</span>' +
            '<strong>' + esc(b.name) + '</strong><span>涨停 ' + b.limitUpNum + '</span>' +
            '<span>连板 ' + b.continuousPlateNum + '</span><span>最高 ' + esc(b.high || '--') + '</span>' +
            '<span>涨幅 ' + fmt(b.change) + '%</span></header>' +
            '<div class="table-wrapper"><table class="stock-table zt-table"><thead><tr>' +
            '<th>#</th><th>名称</th><th>代码</th><th>现价</th><th>涨幅%</th><th>连板</th><th>高度</th><th>涨停原因</th>' +
            '</tr></thead><tbody>' + b.stocks.map((s, i) =>
                '<tr><td>' + (i + 1) + '</td><td>' + esc(s.name) + '</td><td>' + esc(s.code) + '</td>' +
                '<td>' + fmt(s.price) + '</td><td>' + fmt(s.change) + '</td><td>' + esc(s.lbCount) + '</td>' +
                '<td>' + esc(s.stats) + '</td><td class="zt-reason" title="' + esc(s.reasonType || s.reasonInfo) +
                '" data-zt-reason="' + esc(s.code) + '" data-zt-name="' + esc(s.name) + '">' +
                esc((s.reasonType || s.reasonInfo || '').slice(0, 80)) + '</td></tr>').join('') +
            '</tbody></table></div></section>').join('');
        el.body.innerHTML = cards || '<div class="zt-empty">暂无风口数据</div>';
    }

    /** 连板天梯：按高度分组展示卡片列 */
    function renderLadder() {
        const groups = board.ladder.map(g =>
            '<section class="zt-ladder-group"><h4>' + g.height + '板 <span>(' + g.number + ')</span></h4>' +
            g.stocks.map(s => '<div class="zt-ladder-stock" title="' + esc(s.name + ' ' + s.code) + '">' +
                '<strong>' + esc(s.name) + '</strong><span>' + esc(s.code) + '</span>' +
                '<em>' + esc(s.stats || (s.lbCount + '连板')) + '</em></div>').join('') + '</section>').join('');
        el.body.innerHTML = groups || '<div class="zt-empty">暂无连板天梯数据</div>';
    }

    /** 总渲染入口 */
    function render() {
        renderTabs();
        renderMeta();
        if (!board) return;
        if (state.main === 'wind') renderWind();
        else if (state.main === 'ladder') renderLadder();
        else if (state.sub === 'warning') renderWarning();
        else renderPoolTable(state.sub === 'dt' || state.sub === 'zb' ? state.sub : state.sub === 'continuous' ? 'continuous' : 'zt');
    }

    /** 刷新数据：首次加载和手动刷新共用 */
    async function refresh(force) {
        if (typeof ZTData === 'undefined' || typeof StockAPI === 'undefined') return;
        el.meta.textContent = '正在加载涨停聚焦数据...';
        board = await ZTData.loadBoard(state.date, {
            includeST: state.includeST, includeNew: state.includeNew, force: !!force
        }, (url) => StockAPI.request(url));
        try { changes = await ZTData.loadChanges((url) => StockAPI.request(url)); }
        catch (e) { changes = []; }
        render();
    }

    /** 打开涨停原因弹窗：完整显示 reasonInfo，避免表格截断 */
    function openReason(code, name) {
        let info = '';
        (board.wind || []).forEach(b => b.stocks.forEach(s => {
            if (s.code === code && !info) info = s.reasonInfo || s.reasonType || '';
        }));
        el.modalTitle.textContent = (name || code) + ' 涨停原因';
        el.modalBody.textContent = info || '该股票暂无涨停原因详情';
        el.modal.style.display = '';
    }

    /** 事件绑定（事件委托，表格重绘后仍有效） */
    function bindEvents() {
        el.mainTabs.addEventListener('click', e => {
            const btn = e.target.closest('[data-zt-main]');
            if (!btn) return;
            state.main = btn.dataset.ztMain;
            render();
        });
        el.body.addEventListener('click', e => {
            const sub = e.target.closest('[data-zt-sub]');
            if (sub) { state.sub = sub.dataset.ztSub; render(); return; }
            const reason = e.target.closest('[data-zt-reason]');
            if (reason) openReason(reason.dataset.ztReason, reason.dataset.ztName);
        });
        el.date.addEventListener('change', () => { state.date = el.date.value; refresh(true); });
        el.includeST.addEventListener('change', () => { state.includeST = el.includeST.checked; refresh(true); });
        el.includeNew.addEventListener('change', () => { state.includeNew = el.includeNew.checked; render(); });
        el.refresh.addEventListener('click', () => refresh(true));
        el.modal.querySelector('.zt-modal-mask').addEventListener('click', () => { el.modal.style.display = 'none'; });
        el.modal.querySelector('.zt-modal-close').addEventListener('click', () => { el.modal.style.display = 'none'; });
    }

    /** 模块初始化（main.js 启动或 tab 首次激活时调用） */
    function init() {
        if (initialized) return;
        buildSkeleton();
        if (!el.date) return;
        bindEvents();
        initialized = true;
    }

    /** tab 激活钩子：首次进入懒加载数据 */
    function onTabActivated() {
        init();
        if (el.date && !board) refresh(false);
    }

    return { init, onTabActivated, refresh, render };
})();
