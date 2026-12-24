/** TODO67 涨停分类单测：解析 / 题材过滤 / 排序 / URL / 诊断注入  node test_case/test_zt_classify.js */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'zt_proxy_adapter.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'zt_ui_override.css'), 'utf8').replace(/\r\n/g, '\n');  // 工作区 CRLF→LF，多行断言不受换行符影响
let passed = 0, failed = 0;
function assert(name, ok) {
    if (ok) { passed++; console.log('PASS ' + name); }
    else { failed++; console.log('FAIL ' + name); }
}

function NativeXHR() {
    this.lastUrl = '';
    this.addEventListener = function () {};                             // ProxiedXHR 挂 load 监听用
    this.open = function (method, url) { this.lastUrl = String(url); };  // 记录改写后的最终 URL
}

// 最小桩：仅需让 IIFE 顶层跑通
const ctx = {
    console, Object, Array, JSON, Math, Number, String, isFinite, Date,
    encodeURIComponent, parseInt, parseFloat, RegExp, Error,
    setInterval: function () { return 1; }, clearInterval: function () {}, setTimeout: function () { return 1; },
    MutationObserver: function () { this.observe = function () {}; },
    location: { protocol: 'https:', hash: '', pathname: '/zt_focus/', search: '' },
    Request: function (url) { this.url = url; },
    document: {
        documentElement: {},
        addEventListener: function () {},
        createElement: function () { return { textContent: '', style: {}, classList: { contains: function () { return false; } } }; },
        querySelector: function () { return null; },
        querySelectorAll: function () { return []; },
        head: { appendChild: function () {} },
        body: { classList: { add: function () {}, toggle: function () {} } }
    }
};
ctx.window = ctx;
ctx.XMLHttpRequest = NativeXHR;
vm.createContext(ctx);
vm.runInContext(CODE, ctx);

const F = ctx.__ZT_FILTER_DEBUG__;
assert('暴露 __ZT_FILTER_DEBUG__.classify 调试入口', !!F && !!F.classify && typeof F.classify.parse === 'function');
const C = F.classify;

// ---------- URL 生成 ----------
assert('分类 URL：date 去横线', C.classifyUrl('2026-12-04') === 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank/board_group_data?date=20261204');
assert('简图 URL：date 去横线', C.summaryImageUrl('2026-12-04') === 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank/summary_image?date=20261204');
assert('分类缓存16点定型门槛',
    C.boardCacheSettled('20261204', new Date(Date.UTC(2026, 11, 4, 7))) === false
    && C.boardCacheSettled('20261204', new Date(Date.UTC(2026, 11, 4, 8))) === true
    && C.boardCacheSettled('20261203', new Date(Date.UTC(2026, 11, 4, 7))) === true);
assert('连板天梯涨停原因开关默认开启且持久化',
    CODE.indexOf("var LADDER_REASON_KEY = 'zt_ladder_reason_v1'") >= 0
    && CODE.indexOf("v === null || v === '1'") >= 0
    && CODE.indexOf('// TODO71：连板天梯涨停原因开关与股票名称后缀（幂等重放）') >= 0
    && CSS.indexOf('.zt-ladder-reason-toggle') >= 0);
assert('连板天梯按 Vue code_list 映射股票代码',
    CODE.indexOf('data && data.list && data.list[gi]') >= 0
    && CODE.indexOf('dg.code_list[ii]') >= 0);
assert('连板天梯涨停原因独立 span，便于股票名/原因分别着色',
    CODE.indexOf("reasonEl.className = 'zt-ladder-reason';") >= 0
    && CODE.indexOf(".stock-list .item-wrapper > span") >= 0);
assert('连板天梯股票名蓝色、涨停原因灰色',
    CSS.indexOf('#93c5fd !important') >= 0 && CSS.indexOf('.zt-ladder-reason') >= 0
    && CSS.indexOf('#94a3b8 !important') >= 0);
assert('连板天梯原因写入防 MutationObserver 重入',
    CODE.indexOf('var applying = false;') >= 0
    && CODE.indexOf('if (applying) return;') >= 0
    && CODE.indexOf('if (nameNode.nodeValue !== name) nameNode.nodeValue = name;') >= 0
    && CODE.indexOf('if (span.textContent !== name) span.textContent = name;') >= 0);
assert('涨停原因兜底函数为顶层共用实现',
    CODE.indexOf('function reasonText(row)') >= 0
    && (CODE.match(/function reasonText\(/g) || []).length === 1);
assert('分类缓存使用 v3 键（带 rise/board_name 元信息）且写入受16点门槛约束',
    CODE.indexOf("cacheRead('zt_cls_board_v3_', date)") >= 0
    && CODE.indexOf("cacheWrite('zt_cls_board_v3_', date,") >= 0
    && CODE.indexOf('!boardCacheSettled(date)) return;') >= 0);
// TODO84：ozone rank 接口实测已开放 CORS（动态回显 Origin），改为直连不再走代理
assert('rank 接口直连不改写（TODO84 CORS 放行）', (() => {
    const xhr = new ctx.XMLHttpRequest();
    xhr.open('GET', 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank/board_group_data?date=20261204');
    return xhr.lastUrl.indexOf('/proxy?target=') < 0 && xhr.lastUrl.indexOf('board_group_data') > 0;
})());

// ---------- parseBoardGroup ----------
const PAYLOAD = {
    status_code: 0,
    data: {
        tab_list: [{
            tab_name: '机器人', stock_num: 3, board_list: [{
                board_name: '人形机器人', stock_num: 3, tab_data: [
                    { stock_code: '600519', stock_name: '贵州茅台', rise: 10.01 },
                    { stock_code: '000001', stock_name: '平安银行', rise: 10.02 },
                    { stock_code: '300001.SZ', stock_name: '创业板A', rise: 20.01 },
                    { stock_code: '600519', stock_name: '贵州茅台', rise: 10.01 }  // 同题材重复代码去重
                ]
            }]
        }, {
            tab_name: '算力', stock_num: 1, board_list: [{
                board_name: 'CPO', stock_num: 1, tab_data: [{ stock_code: '600519', stock_name: '贵州茅台' }]
            }]
        }, { tab_name: '', board_list: [] }]
    }
};
const parsed = C.parse(PAYLOAD);
assert('解析题材：2 个有效题材（空名剔除）', parsed.groups.length === 2 && parsed.groups[0].name === '机器人');
assert('题材代码去重 + 后缀剥离 + 补零', parsed.groups[0].codes.join(',') === '600519,000001,300001');
assert('题材 num：接口值优先', parsed.groups[0].num === 3);
assert('byCode 交叉题材：600519 属于 [机器人, 算力]', parsed.byCode['600519'].join(',') === '机器人,算力');
assert('异常响应返回空结构', C.parse(null).groups.length === 0 && C.parse({ status_code: 1, data: {} }).groups.length === 0);

// ---------- pickCodes ----------
assert('全部 → 涨停池代码原序', C.pickCodes(parsed.groups, ['600519', '300001', '000001'], '__all__').join(',') === '600519,300001,000001');
assert('题材 → 该题材代码', C.pickCodes(parsed.groups, ['600519', '300001'], '算力').join(',') === '600519');
assert('未知题材 → 空列表', C.pickCodes(parsed.groups, ['600519'], '不存在').length === 0);
assert('题材列表为空 → 空列表', C.pickCodes(null, ['600519'], '机器人').length === 0);

// ---------- sortRows ----------
const ROWS = [
    { code: '600519', name: '贵州茅台', change_rate: 10.01, high_days_value: 65537, first_limit_up_time: 1764500000, last_limit_up_time: 1764501000 },
    { code: '000001', name: '平安银行', change_rate: 20.02, high_days_value: 131073, first_limit_up_time: 1764500500, last_limit_up_time: 1764500500 },
    { code: '300001', name: '创业板A', change_rate: 5.00, first_limit_up_time: 0, last_limit_up_time: 0 }
];
assert('按涨幅降序', C.sortRows(ROWS, 'change', true)[0].code === '000001');
assert('按涨幅升序', C.sortRows(ROWS, 'change', false)[0].code === '300001');
assert('按板数降序（131073→2板 在前）', C.sortRows(ROWS, 'lb', true)[0].code === '000001');
assert('按首次涨停降序（无效时间恒排末尾）', C.sortRows(ROWS, 'first', true)[0].code === '000001');
assert('按首次涨停升序（无效时间仍排末尾）', C.sortRows(ROWS, 'first', false)[2].code === '300001');
assert('按名称中文典序升序（创<贵<平）', C.sortRows(ROWS, 'name', false)[0].name === '创业板A');
assert('按最终涨停时间升序（无效时间仍排末尾）',
    C.sortRows(ROWS, 'last', false)[0].code === '000001' && C.sortRows(ROWS, 'last', false)[2].code === '300001');
assert('按最终涨停时间降序（无效时间仍排末尾）', C.sortRows(ROWS, 'last', true)[0].code === '600519');

// ---------- 诊断注入 + URL 换日 ----------
C.inject(PAYLOAD, ['600519', '000001'], '20261204');
assert('注入后 groups/ztCodes/date 可读',
    C.groups().length === 2 && C.ztCodes().join(',') === '600519,000001' && C.date() === '20261204');
assert('独立打开时面板未激活（无 DOM）', C.isActive() === false);

// ---------- TODO72 盘中实时分类（不使用昨日缓存） ----------
assert('交易时段判定：工作日 10:00 / 15:30 / 周末',
    C.isTradingSession('20261208', new Date(Date.UTC(2026, 11, 8, 2))) === true
    && C.isTradingSession('20261208', new Date(Date.UTC(2026, 11, 8, 7, 30))) === false
    && C.isTradingSession('20261206', new Date(Date.UTC(2026, 11, 6, 2))) === false);
F.injectRows([
    { code: '600001', name: 'A', reason_type: 'AI+机器人' },
    { code: '600002', name: 'B', reason_type: 'AI' }
]);
C.inject(null, ['600001', '600002'], '20261208');
const liveGroups = C.buildGroupsFromPoolRows();
assert('盘中按实时 reason_type 分组（接口优先）',
    liveGroups.groups.length === 2
    && liveGroups.groups[0].name === 'AI' && liveGroups.groups[0].num === 2
    && liveGroups.groups[1].name === '机器人' && liveGroups.groups[1].num === 1
    && liveGroups.byCode['600001'].join(',') === 'AI,机器人');
assert('盘中禁用涨停池缓存且按实时池重建题材',
    CODE.indexOf('if (isTradingSession(bjToday())) return false;') >= 0
    && CODE.indexOf("prefix === 'zt_cls_pool_' && isTradingSession(date)") >= 0
    && CODE.indexOf("var intraday = isTradingSession(today);") >= 0
    && CODE.indexOf('intradayGroupVersion !== ztVersion') >= 0);
assert('打板预警内容上下各留 10px、按实际行高计算行数',
    CSS.indexOf('padding: .2rem 10px !important;') >= 0
    && CODE.indexOf('(state.box.clientHeight || 90) - 20') >= 0
    && CODE.indexOf('parseFloat(getComputedStyle(first).lineHeight)') >= 0);
assert('打板预警卡片宽度受控且列数不无限增长',
    CSS.indexOf('max-width: 100% !important;') >= 0
    && CSS.indexOf('grid-auto-columns: minmax(0, 1fr) !important;') >= 0
    && CODE.indexOf('rows().slice(0, state.rows * 3)') >= 0);
assert('盘中分类按池行版本幂等重建，不触发 observer 死循环',
    CODE.indexOf('intradayGroupVersion === ztVersion && boardGroups) return;') >= 0
    && CODE.indexOf('if (!force && boardFetchedDate === today && intradayGroupVersion === ztVersion') >= 0);

// ---------- 打板预警增量合并 ----------
F.warning.inject([{ code: '600001', type: 1, time: 300, name: 'A' }]);
F.warning.append([
    { code: '600002', type: 2, time: 200, name: 'B' },
    { code: '600001', type: 1, time: 300, name: 'A' },   // 同条重复不新增
    { code: '600003', type: 3, time: 100, name: 'C' }
]);
assert('预警增量合并保留多行且去重',
    F.warning.rows().length === 3
    && F.warning.rows()[0].code === '600001'
    && F.warning.rows()[1].code === '600002'
    && F.warning.rows()[2].code === '600003');

// ---------- 默认全量 + 缓存版本 + 强制重建 + 卡片配色 ----------
assert('分类默认状态=全部+最终涨停时间升序',
    CODE.indexOf("theme: '__all__', sortKey: 'last', sortDesc: false") >= 0);
assert('每次激活都重置默认筛选与排序',
    CODE.indexOf("state.theme = '__all__';") >= 0
    && CODE.indexOf("state.sortKey = 'last';") >= 0
    && CODE.indexOf('state.sortDesc = false;') >= 0);
assert('涨停池缓存带 v2 版本号且仅全量落地才写缓存',
    CODE.indexOf('{ v: 2, rows: ztPoolRows, complete: true }') >= 0
    && CODE.indexOf('if (!ztDate || poolPagesPending > 0) return;') >= 0);
assert('分页 pending 仅由 limit=200 响应递减',
    CODE.indexOf('/[?&]limit=200/.test(url) && poolPagesPending > 0') >= 0);
assert('数据到齐后强制重建完整列表',
    CODE.indexOf('forceRender: function () { state.sig = \'\'; render(); }') >= 0
    && CODE.indexOf('}, 1500);') >= 0);
assert('卡片标题前三浅红/后三浅绿分层配色',
    ['rgba(239, 68, 68, .24)', 'rgba(248, 113, 113, .18)', 'rgba(252, 165, 165, .13)',
        'rgba(34, 197, 94, .24)', 'rgba(74, 222, 128, .18)', 'rgba(134, 239, 172, .13)']
        .every(function (color) { return CSS.indexOf(color) >= 0; }));
assert('涨停强度页恢复原站外层滚动，不锁进表格',
    CSS.indexOf('html:has(.limtupStrength-wrapper)') < 0
    && CSS.indexOf('height: 100vh !important;') < 0
    && CSS.indexOf('body:has(.limtupStrength-wrapper) .stcokList-box > .table-wrapper') >= 0
    && CSS.indexOf('body:has(.limtupStrength-wrapper) .zt-cls-panel') >= 0
    && CSS.indexOf('body:has(.limtupStrength-wrapper) .zt-hot-panel') >= 0
    && CSS.indexOf('margin-bottom: 20px !important;') >= 0
    && /\.zt-cls-main\s*\{[\s\S]*?padding-bottom:\s*20px\s*!important/.test(CSS));
assert('涨停聚焦页整体底部预留 20px',
    CSS.indexOf('.entance-box {') >= 0
    && CSS.indexOf('padding-bottom: 20px !important;') >= 0);

const PARENT_CSS = fs.readFileSync(path.join(__dirname, '..', 'zt.css'), 'utf8');
const RENDER_JS = fs.readFileSync(path.join(__dirname, '..', 'zt_render.js'), 'utf8');
const PARENT_HTML = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
assert('外壳嵌入层 iframe 不再产生基线滚动',
    PARENT_CSS.indexOf('.zt-focus-frame') >= 0
    && PARENT_CSS.indexOf('display: block;') >= 0
    && PARENT_CSS.indexOf('vertical-align: top;') >= 0);
assert('嵌入式涨停聚焦中间层禁止滚动',
    PARENT_CSS.indexOf('body.embedded:has(#page-ztfocus.active)') >= 0);
assert('父应用加载新版 zt.css', PARENT_HTML.indexOf('zt_focus/zt.css?v=6') >= 0);
assert('切回涨停强度时通知子页复位到涨停池',
    RENDER_JS.indexOf("dailystock:ztfocus:activate") >= 0
    && CODE.indexOf("e.data.type === 'dailystock:ztfocus:activate'") >= 0
    && CODE.indexOf('resetToDefault: function ()') >= 0);
assert('父应用加载新版 zt_render.js', PARENT_HTML.indexOf('zt_focus/zt_render.js?v=5') >= 0);
// TODO76：范围扩大到全部 /dataapi/limit_up/ 下带 limit=15 的接口（不再限定 limit_up_pool）
assert('池接口首屏请求提升到 limit=200',
    CODE.indexOf('function boostZtPoolLimit(url)') >= 0
    && CODE.indexOf("/dataapi\\/limit_up\\//.test(url)") >= 0
    && CODE.indexOf("'$1200'") >= 0);
assert('涨停池内层滚动触底转发给原站分页',
    CODE.indexOf('function bindOriginalTableScroll()') >= 0
    && CODE.indexOf('bindOriginalTableScroll();') >= 0
    && CODE.indexOf('document.dispatchEvent(evt)') >= 0);
// TODO85/v139：自建 tab 顺序为涨停池→涨停分类→涨停追踪→原站四池；连板天梯只在顶部导航
assert('自建池 tab 不含连板天梯、涨停池后新增昨日热点（真正在顶部 /linkBoardLadder 路由）',
    CODE.indexOf("var TAB_LABELS = ['涨停池', '昨日热点', '涨停分类', '涨停追踪', '冲刺涨停', '连板池', '炸板池', '跌停池'];") >= 0
    && CODE.indexOf("var TAB_VALUES = ['limit_up_pool', '', 'limit_up', 'continuous_limit_pool', 'open_limit_pool', 'lower_limit_pool'];") >= 0
    && CODE.indexOf('var vIdx = idx > 3 ? idx - 2 : idx;') >= 0
    && CODE.indexOf('var vIdx = activeIdx > 3 ? activeIdx - 2 : activeIdx;') >= 0
    && CODE.indexOf('连板天梯不放进池内 tab 栏') >= 0
    && CODE.indexOf('if (idx === 7)') < 0
    && CODE.indexOf('markTab(7)') < 0);
assert('点击涨停分类走新下标 2', CODE.indexOf('if (idx === 2) { activate(); return; }') >= 0);
// TODO81：路由切换不再清 state.active（手机端重渲染会把激活中的分类退回涨停池）；
// v139：默认进入涨停池守卫需同时尊重追踪激活态
assert('进入涨停强度默认选中涨停池（追踪/天梯激活时不抢回）',
    /markTab\(0\);\s*switchOriginalTab\(0\);\s*\}, 120\);/.test(CODE)
    && CODE.indexOf('bar.__ztRestored = false;') >= 0
    && CODE.indexOf('(window.__ZT_LADDER__ && window.__ZT_LADDER__.isActive())') >= 0
    && CODE.indexOf('(window.__ZT_HOT__ && window.__ZT_HOT__.isActive())) return;') >= 0);

// ---------- v139 涨停追踪四项反馈回归 ----------
assert('点击追踪走 idx=3 分支且与分类互斥（先 deactivate 再 toggle）',
    CODE.indexOf('if (idx === 3) {') >= 0
    && CODE.indexOf('window.__ZT_TRACK__.toggle();') >= 0
    && CODE.indexOf('if (idx === 2) { activate(); return; }') >= 0);
assert('追踪激活时 ensureTab 保持追踪高亮（markTab(3)）',
    /} else if \(trackActive\) \{\s*\/\/ TODO85：追踪激活时保持追踪高亮（bar 重建后不丢）\s*markTab\(3\);/.test(CODE));
assert('追踪分类按+号拆分原因且空归其他',
    CODE.indexOf("reason.split('+').map(function (s) { return String(s || '').trim(); })") >= 0);
assert('追踪表头/行完全复用分类样式类（zt-cls-row/zt-cls-nav/zt-cls-head-row）',
    CODE.indexOf("'<div class=\"zt-cls-row zt-track-grid\">'") >= 0
    && CODE.indexOf("'<span class=\"zt-cls-nav\"><i class=\"' + (active && !sortDesc ? 'up' : '') + '\"></i>'") >= 0
    && CODE.indexOf('zt-cls-head-row zt-track-grid') >= 0);

// ---------- v141 涨停追踪第二批反馈回归 ----------
assert('列头 sticky top 动态适配为分类/追踪/昨日热点共享实现（各调用一次）',
    CODE.indexOf('function watchHeadStickyTop(headScroll)') >= 0
    && (CODE.match(/watchHeadStickyTop\(headScroll\);/g) || []).length === 3);
assert('搜索建议 input 事件委托到 panel（直绑节点随 render 重建丢失）',
    CODE.indexOf("p.addEventListener('input'") >= 0
    && CODE.indexOf("search.addEventListener('input'") < 0);
assert('涨停原因列支持点击表头排序',
    CODE.indexOf('reason: function (a, b)') >= 0
    && CODE.indexOf("headCell('reason', '涨停原因')") >= 0);
assert('涨停追踪排序箭头方向正确：升序给上三角 up、降序给下三角 down（不再统一加 last-child）',
    (CODE.match(/var active = \(sortKey === k\);[\s\S]{0,260}\(active && !sortDesc \? 'up' : ''\)[\s\S]{0,120}\(active && sortDesc \? 'down' : ''\)/g) || []).length === 1);
assert('首次/最后涨停时间列恢复 HH:MM:SS，完整日期由 title/tip 展示（排序仍按原始时间戳）',
    CODE.indexOf("return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());") >= 0
    && CODE.indexOf("return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '") >= 0
    && CSS.indexOf('1.5rem 1.5rem 1.5rem 1.5rem') >= 0);
assert('首次/最后涨停列头可排序，直接按原始秒级时间戳排序（展示才格式化成时分秒）',
    CODE.indexOf('function trackDateTime(v, key)') >= 0
    && CODE.indexOf('return (isFinite(t) && t > 0) ? t : Infinity;') >= 0
    && CODE.indexOf("ft: function (a, b) { return trackDateTime(a, 'ft') - trackDateTime(b, 'ft'); }") >= 0
    && CODE.indexOf("lt: function (a, b) { return trackDateTime(a, 'lt') - trackDateTime(b, 'lt'); }") >= 0
    && CODE.indexOf('headCell(\'ft\', \'首次涨停\') + headCell(\'lt\', \'最后涨停\')') >= 0
    && CODE.indexOf('var timeSort = (sortKey === \'ft\' || sortKey === \'lt\');') >= 0);
assert('追踪分页按钮暗色主题（非白底）',
    (() => { const i = CSS.indexOf('.zt-track-pager button'); return i >= 0 && CSS.slice(i, i + 300).indexOf('#1e293b') >= 0; })());

// ---------- v142 涨停追踪手机版搜索恢复回归 ----------
assert('移动端搜索框不再 display:none（恢复手机版搜索可用性）',
    CSS.indexOf('.zt-track-search-wrap { display: none !important; }') < 0
    && CSS.indexOf('position: sticky !important;\n        left: 0;') >= 0);
assert('移动端搜索框钉在 chips 横滑区左缘且背景与 side 一致（chips 不穿透）',
    (() => { const i = CSS.indexOf('.zt-track-search-wrap {\n        position: sticky'); const j = CSS.indexOf('#12161f', i); return i >= 0 && j >= 0 && j < i + 400; })());
assert('移动端建议下拉脱离窄搜索框宽度（v146 fixed 定位 + 固定宽不截断）',
    /\.zt-track-sugg \{ position: fixed !important; width: 4\.8rem; max-width: calc\(100vw/.test(CSS));

// ---------- v143 追踪态点其他 tab 无响应回归（v130 分类态同类问题） ----------
assert('短路守卫扩展到追踪态（!trackActive，v130 !state.active 同源）',
    /if \(idx > 3 && !state\.active && !trackActive\s*&& refreshPoolTabIfCurrent\(TAB_VALUES\[vIdx\]\)\) return;/.test(CODE));
assert('离开追踪前先记录激活态，池 tab 分支 hide 恢复原表（activate 内已互斥）',
    CODE.indexOf('var trackActive = window.__ZT_TRACK__ && window.__ZT_TRACK__.isActive();') >= 0
    && CODE.indexOf('var trackActive') < CODE.indexOf('refreshPoolTabIfCurrent(TAB_VALUES[vIdx])')
    && /if \(trackActive\) window\.__ZT_TRACK__\.hide\(\);\s*deactivate\(\);/.test(CODE));
assert('原站池下标→自建 tab 高亮索引偏移（TODO92 插入热点 tab 后移两位）',
    (CODE.match(/markTab\(idx > 0 \? idx \+ 2 : 0\);/g) || []).length === 2);

// ---------- v144 分类多时左右滚动互串回归 ----------
assert('PC 左侧分类列 sticky 限高独立纵滚（复用 --zt-sticky-top）',
    (() => { const i = CSS.indexOf('.zt-cls-side {', CSS.indexOf('/* 左侧题材分类列')); const b = CSS.slice(i, i + 600);
        return i >= 0 && b.indexOf('position: sticky') >= 0 && b.indexOf('overflow-y: auto') >= 0
            && b.indexOf('max-height: calc(100vh - var(--zt-sticky-top') >= 0; })());
assert('PC 右侧列表限高独立纵滚（在右侧滚轮滚股票列表而非页面/左侧）',
    (() => { const i = CSS.indexOf('.zt-cls-main {', CSS.indexOf('/* 右侧主区：v144')); const b = CSS.slice(i, i + 400);
        return i >= 0 && b.indexOf('overflow-y: auto') >= 0 && b.indexOf('max-height: calc(100vh') >= 0; })());
assert('手机端回退 PC 的 sticky/限高（chips 横滑+列表随页面滚不受影响）',
    /\.zt-cls-side \{[\s\S]{0,500}position: static !important;[\s\S]{0,200}max-height: none !important;/.test(CSS)
    && /\.zt-cls-main \{[\s\S]{0,300}max-height: none !important;[\s\S]{0,120}overflow-y: visible !important;/.test(CSS));
assert('吸顶实测值写入 CSS 变量供左右两列共用',
    CODE.indexOf("document.documentElement.style.setProperty('--zt-sticky-top', top + 'px')") >= 0);
assert('分类点击不再 scrollIntoView 滚页面，改为手动滚左侧容器+右侧回第1条',
    CODE.indexOf("on.scrollIntoView({ block: 'nearest' })") < 0
    && CODE.indexOf('side.scrollTop += ir.top - sr.top - 2') >= 0
    && CODE.indexOf('main.scrollTop = 0;') >= 0);

// ---------- v145 左侧分类回顶按钮回归 ----------
assert('回顶按钮在 panel 级渲染且滚动阈值 200px 切换显示（非 side 内）',
    CODE.indexOf("'<div class=\"zt-track-backtop\" title=\"回到分类列表顶部\">↑ 顶部</div>'") >= 0
    && (CODE.match(/scrollTop > 200/g) || []).length === 2
    && CODE.indexOf("html += '<div class=\"zt-track-backtop\"") < 0);
assert('回顶按钮点击走 panel 委托且滚动侧栏到顶部',
    CODE.indexOf("e.target.closest('.zt-track-backtop')") >= 0
    && CODE.indexOf('sideWrap.scrollTop = 0;') >= 0);
assert('侧栏滚动监听幂等绑定（__ztBacktopBound 守卫）',
    CODE.indexOf('sideEl.__ztBacktopBound') >= 0);
assert('PC 回顶按钮 absolute 钉侧栏右上角、手机端隐藏',
    /\.zt-track-backtop \{[\s\S]{0,400}position: absolute;[\s\S]{0,300}background: rgba\(30, 41, 59/.test(CSS)
    && /\.zt-track-backtop \{ display: none !important; \}/.test(CSS)
    && /\.zt-cls-panel \{[\s\S]{0,200}position: relative;/.test(CSS));

// ---------- v146 手机搜索建议被 overflow 裁剪修复 ----------
assert('手机端建议下拉 fixed 脱离 overflow 裁剪（去掉 left/right !important）',
    /\.zt-track-sugg \{ position: fixed !important; width: 4\.8rem;/.test(CSS)
    && CSS.indexOf('.zt-track-sugg { left: 0 !important; right: auto !important;') < 0);
assert('建议显示时按搜索框视口矩形动态定位（PC absolute 不动）',
    CODE.indexOf("getComputedStyle(sugg).position === 'fixed'") >= 0
    && CODE.indexOf('sugg.style.left = Math.round(sr.left)') >= 0);
assert('建议下拉靠近屏幕底部时向上翻转（避免超出视口）',
    CODE.indexOf('sr.bottom + 2 + sh > window.innerHeight') >= 0
    && CODE.indexOf('Math.round(sr.top - sh - 2)') >= 0);
assert('adapter 启动日志版本动态解析（杜绝写死版本误导排查）',
    CODE.indexOf("__selfV.split('?v=')[1]") >= 0 && CODE.indexOf('adapter v141 loaded') < 0);

// ---------- v148 日期 hover 提示回归 ----------
assert('视图模型生成完整日期与近10日/近1年日期列表（含 YYYY-MM-DD 格式化）',
    CODE.indexOf('function fmtDate(n)') >= 0
    && CODE.indexOf("datesAll.push(fmtDate(dates[i]))") >= 0
    && CODE.indexOf("if (dates[i] >= cutoff) dates10.push(fmtDate(dates[i]))") >= 0
    && CODE.indexOf('d0Full: fmtDate(d0), dates10Text: dates10.join') >= 0);
assert('最近涨停/近10日/近1年三列 title 提示（次数与日期列表口径一致）',
    CODE.indexOf('title="\' + esc(v.d0Full)') >= 0
    && CODE.indexOf('title="近10日涨停日期：') >= 0
    && CODE.indexOf('title="近1年涨停日期：') >= 0
    && CODE.indexOf('c10: dates10.length') >= 0);

// ---------- v149 连板天梯股票单元格左对齐 ----------
assert('连板天梯股票单元格 PC 段左对齐（vendor 原生 center 被覆盖）',
    (() => {
        const anchor = CSS.indexOf('v149：股票数据单元格左对齐');
        const b = CSS.slice(anchor, anchor + 700);
        return anchor >= 0 && b.indexOf('justify-content: flex-start !important') >= 0
            && b.indexOf('text-align: left !important') >= 0 && b.indexOf('padding-left: .12rem') >= 0;
    })());

// ---------- TODO86 题材分类开关 + 日级缓存 ----------
assert('题材缓存 URL 与三份缓存日级 localStorage 工具（每日只拉一次）',
    // v151：线上 Pages 项目页部署在 /dailystock/ 下，根绝对路径 /stock/... 会 404，须补前缀
    CODE.indexOf("location.hostname === 'yinxuming.github.io' ? '/dailystock' : ''") >= 0
    && CODE.indexOf("var DATA_URL = DATA_BASE + 'latest_zt_stock.json'") >= 0
    && CODE.indexOf("var REASON_URL = DATA_BASE + 'latest_zt_reason_type.json'") >= 0
    && CODE.indexOf("var SECTOR_URL = DATA_BASE + 'latest_sector_zt_stock.json'") >= 0
    && CODE.indexOf("var CACHE_PREFIX = 'zt_track_cache_v1_'") >= 0
    && CODE.indexOf('function readDayCache(name)') >= 0
    && CODE.indexOf('function loadCached(name, url)') >= 0
    && CODE.indexOf("loadCached('stock', DATA_URL)") >= 0
    && CODE.indexOf("Promise.all([loadReasons(), loadSectors()])") >= 0);
assert('原因分类开关默认关闭、可持久化、按模式选分组函数',
    /var reasonMode = \(function \(\) \{\s*try \{ return localStorage\.getItem\(SECTOR_MODE_KEY\) === '1';/.test(CODE)
    && CODE.indexOf('groupsMap = reasonMode ? buildGroups() : buildSectorGroups();') >= 0
    && CODE.indexOf("class=\"zt-cls-reason-ck\"' + (reasonMode ? ' checked' : '')") >= 0
    && CODE.indexOf("p.addEventListener('change', function (e)") >= 0);
assert('题材分组按缓存顺序（最新日期在前）、保留 stock 缓存存在的代码',
    CODE.indexOf('function buildSectorGroups()') >= 0
    && CODE.indexOf('var t = (sectorMap && sectorMap.t) || {};') >= 0
    && CODE.indexOf('if (stocks[src[i]] && codes.indexOf(src[i]) < 0) codes.push(src[i]);') >= 0);
assert('v152：取消原因分类同步恢复题材分组，不再强跳缓存导致列表空白',
    CODE.indexOf('function restoreBoardGroups()') >= 0
    && /boardGroups = filterBoardGroupsByPool\(boardGroupsRaw, ztCodes\);\s*boardFilteredVersion = ztVersion;\s*}\s*fetchBoardGroup\(false\);/.test(CODE)
    && !/boardGroups = null;\s*fetchBoardGroup\(true\);/.test(CODE)
    && (CODE.match(/restoreBoardGroups\(\);/g) || []).length === 2
    && CODE.indexOf('sectorMap = m || null;') >= 0);  // 题材缓存拉取失败不锁死重试
assert('v153：切换原因分类自动校准选中分类，列表随分组变化（不再停在「全部」）',
    CODE.indexOf('function syncThemeAfterToggle()') >= 0
    && CODE.indexOf("state.theme = gs.length ? gs[0].name : '__all__';") >= 0
    && (CODE.match(/syncThemeAfterToggle\(\);/g) || []).length === 2);
assert('v154：涨停分类/涨停追踪开关全链路日志 + diag 入口',
    CODE.indexOf('[ZT-CLS-TOGGLE] ') >= 0
    && CODE.indexOf('[ZT-TRACK-TOGGLE] ') >= 0
    && CODE.indexOf('diag: function ()') >= 0
    && (CODE.match(/toggleLog\('RENDER-SIG'/g) || []).length === 1
    && /ZtClassify\.forceRender\(\);\s*scheduleZtClassifyRender\(\);/.test(CODE));
assert('v155：原因分类开启时题材缓存/接口/XHR 三条路径均不覆盖 boardGroups',
    (CODE.match(/if \(!state\.reasonMode\) \{/g) || []).length === 3
    && CODE.indexOf('v155：原因分类开启时题材响应只更新 raw') >= 0);
assert('TODO88 题材涨停日期榜：h 透传 + 标题行原因分类左侧按钮 + 暗色弹窗 + 表格排序',
    CODE.indexOf('var hist = (entry && entry.h) || [];') >= 0
    && CODE.indexOf("var histSortKey = 'date';") >= 0
    && CODE.indexOf('var histSortDesc = true;') >= 0
    && CODE.indexOf("mask.__ztOpen = function (groupName)") >= 0
    && CODE.indexOf("var th = e.target.closest && e.target.closest('[data-hsort]')") >= 0
    && CODE.indexOf("t = e.target.closest('.zt-track-history-btn');") >= 0
    // 按钮在标题行原因分类 label 之前（不在 sideHtml 搜索框里）
    && /题材涨停日期榜入口[\s\S]{0,200}zt-track-history-btn[\s\S]{0,300}zt-cls-reason-toggle/.test(CODE)
    && /\.zt-history-dialog\s*\{[\s\S]*?background:\s*#1e293b/.test(CSS)
    && CSS.indexOf('.zt-history-row') >= 0);
assert('v164 日期榜新增股票列表列：按 code 查名称顿号分隔，涨停数=代码列表长度',
    CODE.indexOf('function historyNames(codes)') >= 0
    && CODE.indexOf("var rec = (stocks || {})[code];") >= 0
    && CODE.indexOf("names.push(rec && rec[0] ? String(rec[0]) : code);") >= 0
    && CODE.indexOf("return names.join('、');") >= 0
    && CODE.indexOf("'<div class=\"zt-history-names\">股票列表</div></div>'") >= 0
    && CODE.indexOf("codes.length + '</div>'") >= 0
    && /grid-template-columns:\s*\.45rem\s+1\.7rem\s+\.8rem\s+minmax\(0,\s*1fr\)/.test(CSS));
assert('标题行不显示 dbg 调试信息；题材最新日期/数量取 h[0] 代码列表长度（缓存不再存 d/n）',
    CODE.indexOf('dbg[s=') < 0
    && CODE.indexOf('latest[0] || (entry && entry.d) || 0') >= 0
    && CODE.indexOf('var latestCodes = Array.isArray(latest[1]) ? latest[1] : [];') >= 0
    && CODE.indexOf('num: latestCodes.length || codes.length') >= 0);
assert('v165 封单量→成交额：涨停池/连板池 field 133971 替换为 19，封单额 133970 保留',
    /limit_up_pool:\s*\[[^\]]*'19',\s*'133970'[^\]]*\]/.test(CODE)
    && /continuous_limit_pool:\s*\[[^\]]*'19',\s*'133970'[^\]]*\]/.test(CODE)
    && !/limit_up_pool:\s*\[[^\]]*'133971'/.test(CODE)
    && !/continuous_limit_pool:\s*\[[^\]]*'133971'/.test(CODE));
assert('v165 涨停分类封单量列改成交额：列头排序键 turnover、行渲染 r.turnover',
    CODE.indexOf("'<div class=\"zt-cls-c9\" data-sort=\"turnover\">成交金额'") >= 0
    && CODE.indexOf("'<div class=\"zt-cls-c9\">' + fmtAmt(r.turnover) + '</div>'") >= 0);
assert('v165 涨停追踪新增成交额/换手率两列 + 排序 + 九元组读取',
    CODE.indexOf("turnover: arr[7] || 0, turnoverRate: arr[8] || 0") >= 0
    && CODE.indexOf("turnover: function (a, b) { return a.turnover - b.turnover; }") >= 0
    && CODE.indexOf("turnoverRate: function (a, b) { return a.turnoverRate - b.turnoverRate; }") >= 0
    && CODE.indexOf("headCell('turnover', '成交额')") >= 0
    && CODE.indexOf("headCell('turnoverRate', '换手率')") >= 0
    && CODE.indexOf("(v.turnover > 0 ? v.turnover.toFixed(2) : '--')") >= 0
    && CODE.indexOf("(v.turnoverRate > 0 ? v.turnoverRate.toFixed(2) + '%' : '--')") >= 0
    && /grid-template-columns:\s*2rem\s+1\.5rem\s+minmax\(2\.6rem,\s*2fr\)\s+1\.5rem\s+1\.5rem\s+1\.5rem\s+1\.5rem\s+1\.5rem\s+1\.5rem\s+2rem\s+2rem\s+1\.5rem/.test(CSS));
assert('TODO87 自建日期条替换原站组件：隐藏原站 date-picker + 原生日期输入 + 上一日/下一日 + 原站刷新链路',
    CODE.indexOf('function ensureDateBar()') >= 0
    && CODE.indexOf('picker.style.display = \'none\';') >= 0
    && CODE.indexOf('class="zt-date-input"') >= 0
    && CODE.indexOf('function ztDateShift(dateStr, delta)') >= 0
    && CODE.indexOf('vm.handleSelectDate(compact);') >= 0
    && CODE.indexOf('ensureDateBar();') >= 0
    && CSS.indexOf('.zt-date-bar input[type=date]') >= 0
    && CSS.indexOf('color-scheme: dark;') >= 0);

// ---------- v166 TODO89 日期榜弹窗 / 时间提示 / 空池降级 ----------
assert('TODO89 日期榜弹窗加宽 + 股票列表完整换行 + 仅纵向滚动',
    /\.zt-history-dialog\s*\{[\s\S]{0,160}width:\s*18rem[\s\S]{0,80}max-width:\s*94vw/.test(CSS)
    && /\.zt-history-names\s*\{[^}]*white-space:\s*normal[^}]*word-break:\s*break-all/.test(CSS)
    && /\.zt-history-body\s*\{[^}]*overflow-y:\s*auto[^}]*overflow-x:\s*hidden/.test(CSS));
assert('TODO89 三列 hover title + 点击 tip（移动端）绑定完整',
    CODE.indexOf('class="zt-track-tip-cell" title="') >= 0
    && CODE.indexOf('data-tip="首次涨停：') >= 0
    && CODE.indexOf('data-tip="最后涨停：') >= 0
    && CODE.indexOf("var tipCell = e.target.closest && e.target.closest('.zt-track-tip-cell');") >= 0
    && CODE.indexOf("tip.id = 'ztTrackTip';") >= 0
    && CODE.indexOf('tip.__ztTimer = setTimeout(function () { tip.style.display = \'none\'; }, 3000);') >= 0
    && CSS.indexOf('.zt-track-tip-cell { cursor: pointer; }') >= 0);
const TRACK = ctx.__ZT_TRACK__;
const ts166 = Math.floor(new Date(2026, 0, 2, 3, 4, 5).getTime() / 1000);
assert('TODO89 fmtTime 只显示 HH:MM:SS、fmtTimeFull 显示完整日期时间（排序不受影响）',
    !!TRACK && typeof TRACK.fmtTime === 'function' && typeof TRACK.fmtTimeFull === 'function'
    && TRACK.fmtTime(String(ts166)) === '03:04:05'
    && TRACK.fmtTimeFull(String(ts166)) === '2026-01-02 03:04:05'
    && TRACK.fmtTime('093015') === '09:30:15'
    && typeof TRACK.ensureCache === 'function');
assert('TODO89 parseBoardGroup 透传逐股 rise / board_name / stock_name',
    parsed.meta['600519'].rise === 10.01
    && parsed.meta['600519'].boardName === '人形机器人'
    && parsed.meta['600519'].name === '贵州茅台');
assert('TODO89 池接口无数据时「全部」回退题材代码全集',
    C.pickCodes(parsed.groups, [], '__all__').join(',') === '600519,000001,300001');
C.inject(PAYLOAD, [], '20250127');
const fr166 = C.fallbackRow('600519');
const bnPayload166 = {
    status_code: 0,
    data: { tab_list: [{ tab_name: '机器人', stock_num: 1, board_list: [{
        board_name: '二板', board_num: 2,
        tab_data: [{ stock_code: '600519', stock_name: '贵州茅台', rise: 10.01 }]
    }] }] }
};
assert('TODO89 空池降级行：涨幅取 rise、最高板取 board_name，依赖池字段留空',
    fr166.code === '600519' && fr166.name === '贵州茅台' && fr166.change_rate === 10.01
    && fr166.high_days === '人形机器人' && fr166.high_days_value === 0
    && fr166.limit_up_type === '' && fr166.latest === ''
    && C.boardNumOf('二板') === 2 && C.boardNumOf('首板') === 1 && C.boardNumOf('3天3板') === 3
    && C.parse(bnPayload166).meta['600519'].boardNum === 2);
assert('TODO89 空池时题材分组不被过滤 + 降级缓存复用 ZtTrack',
    CODE.indexOf('boardGroups = (!ztCodes || !ztCodes.length) ? parsed : filterBoardGroupsByPool(parsed, ztCodes);') >= 0
    && CODE.indexOf("api.ensureCache().then(function (d)") >= 0
    && CODE.indexOf('fallbackDate = \'\';   // TODO89：换日后允许重新加载降级缓存') >= 0);

// ---------- v167 用户反馈：空池分组过滤错位 + 日期榜加宽/高频红字 ----------
assert('v167 空池时不再用空涨停池过滤分组（避免降级数据/分组错位）',
    CODE.indexOf('boardGroupsRaw && ztCodes.length && boardFilteredVersion !== ztVersion') >= 0
    && CODE.indexOf('var allCount = ztCodes.length;') >= 0
    && CODE.indexOf('allCount = Object.keys(seen).length;') >= 0);
const hist167 = [
    [20260101, ['000001', '000002', '000003', '000004', '000005', '000006', '000007']],
    [20260102, ['000001', '000002', '000003', '000004', '000005', '000006']],
    [20260103, ['000001', '000002', '000003', '000004', '000005']]
];
const hot167 = TRACK.historyHotCodes(hist167);
const hotHtml167 = TRACK.historyNamesHtml(['000001', '000006'], hot167);
assert('TODO88.1 高频前7股票统计（次数降序，同次数按最早涨停，默认前7）',
    !!hot167['000001'] && !!hot167['000002'] && !!hot167['000003']
    && !!hot167['000004'] && !!hot167['000005'] && !!hot167['000006'] && !!hot167['000007']
    && /<span class="zt-history-hot zt-history-name"[^>]*>000001<\/span>/.test(hotHtml167)
    && CODE.indexOf('historyNamesHtml(codes, hotCodes, histRiseOn ? histRiseData[date] : null)') >= 0
    && CSS.indexOf('.zt-history-hot { color: #f87171 !important; font-weight: 600; }') >= 0);

// ---------- v168 日期榜红字前N可在涨停聚焦设置弹窗调整 ----------
assert('v168 设置弹窗新增「日期榜红字前N」并回填/保存/限幅 1~20',
    CODE.indexOf('data-k="historyTopN" type="number" min="1" max="20"') >= 0
    && CODE.indexOf('if (hn) hn.value = s.historyTopN;') >= 0
    && CODE.indexOf('historyTopN: hn') >= 0
    && CODE.indexOf('Math.max(HISTORY_TOP_N_MIN, Math.min(HISTORY_TOP_N_MAX, hn))') >= 0
    && CODE.indexOf('Math.min(topN, ranked.length)') >= 0);
assert('v168 设置默认前7/最近20次且桥接给独立 IIFE 的涨停追踪',
    !!ctx.__ZT_SETTINGS__ && ctx.__ZT_SETTINGS__().historyTopN === 7
    && ctx.__ZT_SETTINGS__().historyRecent === 20
    && CODE.indexOf('window.__ZT_SETTINGS__ = getRefreshSettings;') >= 0);
const origSettings168 = ctx.__ZT_SETTINGS__;
ctx.__ZT_SETTINGS__ = function () { return { historyTopN: 2, historyRecent: 20 }; };
const hot2_168 = TRACK.historyHotCodes(hist167);
ctx.__ZT_SETTINGS__ = origSettings168;
assert('v168 前N改为2时日期榜仅前2只股票红字',
    !!hot2_168['000001'] && !!hot2_168['000002']
    && !hot2_168['000003'] && !hot2_168['000004'] && !hot2_168['000005']);

// ---------- TODO94 v201：龙头股标红——最近N次日期 + 同频次取最早涨停 ----------
assert('TODO94 设置弹窗龙头股标红双参数（最近N次 0=全部 + TOP前M）',
    CODE.indexOf('data-k="historyRecent" type="number" min="0" max="999"') >= 0
    && CODE.indexOf('data-k="historyTopN" type="number" min="1" max="20"') >= 0
    && CODE.indexOf('if (hr) hr.value = s.historyRecent;') >= 0
    && CODE.indexOf('historyRecent: hr, historyTopN: hn') >= 0
    && CODE.indexOf('var HISTORY_RECENT_DEFAULT = 20;') >= 0
    && CODE.indexOf('var HISTORY_TOP_N_DEFAULT = 7;') >= 0);
// 构造 6 个降序日期（最新在前）；最近 2 次只有 000009，其余日期有 000001..000005
const hist94 = [
    [20260606, ['000009']],
    [20260605, ['000009']],
    [20260604, ['000001', '000002', '000003', '000004', '000005']],
    [20260603, ['000001', '000002', '000003', '000004', '000005']],
    [20260602, ['000001', '000002', '000003', '000004', '000005']]
];
ctx.__ZT_SETTINGS__ = function () { return { historyTopN: 7, historyRecent: 2 }; };
const hot94Recent2 = TRACK.historyHotCodes(hist94);
ctx.__ZT_SETTINGS__ = function () { return { historyTopN: 7, historyRecent: 0 }; };
const hot94All = TRACK.historyHotCodes(hist94);
ctx.__ZT_SETTINGS__ = origSettings168;
assert('TODO94 行为：最近2次日期只统计000009（N=0不限制时统计全部日期）',
    Object.keys(hot94Recent2).length === 1 && !!hot94Recent2['000009']
    && Object.keys(hot94All).length === 6 && !!hot94All['000009'] && !!hot94All['000001']);
// 同频次取最早涨停：000002 比 000001 早涨停（列表下标更小），频次相同时 000002 应排在 000001 前
const hist94Tie = [
    [20260606, ['000001', '000002']],
    [20260605, ['000002', '000001']]
];
ctx.__ZT_SETTINGS__ = function () { return { historyTopN: 1, historyRecent: 0 }; };
const hot94Tie = TRACK.historyHotCodes(hist94Tie);
ctx.__ZT_SETTINGS__ = origSettings168;
assert('TODO94 行为：同频次取最早涨停（000002 最早涨停优先于 000001）',
    !!hot94Tie['000002'] && !hot94Tie['000001']
    && CODE.indexOf('var key = date * 1000 + j;') >= 0
    && CODE.indexOf('return d ? d : firstKey[a] - firstKey[b];') >= 0);

// ---------- v169 炸板池列头/数据清单不同步修复 ----------
assert('v169 列清单守卫按可见实例纠偏（列头 nowType 滞后不再漏掉）',
    CODE.indexOf('if (!visible) continue;') >= 0
    && CODE.indexOf("dbg('guard reset ' + pool + ' nowType=' + (t.nowType || '?')") >= 0
    && CODE.indexOf("if (!refetchInst && typeof t.getTableInitData === 'function') refetchInst = t;") >= 0
    && CODE.indexOf('if (!t || t.nowType !== pool) continue;') < 0);
assert('v169 炸板池 11 列基线顺序正确（最新列必须存在，避免 nth-child(3) 误藏原因列）',
    CODE.indexOf("open_limit_pool: ['199112', '10', '9001', '330323', '330324', '9002', '48', '1968584', '19', '3475914', '9003']") >= 0);

// ---------- v170 tab 索引映射修复：冲刺涨停/炸板池池类型误判 ----------
assert('v170/TODO92 四处池类型判定统一走 activePoolFromTab（含 v193 hookUserList 回调）',
    CODE.indexOf('function activePoolFromTab() {') >= 0
    && (CODE.match(/var pool = activePoolFromTab\(\);/g) || []).length === 4
    && CODE.indexOf('TAB_VALUES[activeIdx]') < 0
    && CODE.indexOf('var vIdx = activeIdx > 3 ? activeIdx - 2 : activeIdx;') >= 0);
// 用桩 DOM 真实执行映射函数，验证各自建 tab 下标→原站池类型，避免只做字符串匹配
(function () {
    const m = CODE.match(/function activePoolFromTab\(\) \{[\s\S]*?\n    \}/);
    if (!m) { assert('v170 映射函数可被提取执行', false); return; }
    let curIdx = 0;
    const sandbox = {
        document: {
            querySelector: function () {
                return { getAttribute: function () { return String(curIdx); } };
            }
        },
        parseInt: parseInt,
        TAB_VALUES: ['limit_up_pool', '', 'limit_up', 'continuous_limit_pool', 'open_limit_pool', 'lower_limit_pool']
    };
    vm.createContext(sandbox);
    vm.runInContext(m[0] + '\nthis.__fn = activePoolFromTab;', sandbox);
    const expect = {
        0: 'limit_up_pool', 4: 'limit_up', 5: 'continuous_limit_pool',
        6: 'open_limit_pool', 7: 'lower_limit_pool',
        1: '', 2: '', 3: ''   // 昨日热点/涨停分类/涨停追踪为自建项，无原站池类型
    };
    let ok = true;
    Object.keys(expect).forEach(function (k) {
        curIdx = Number(k);
        if (sandbox.__fn() !== expect[k]) ok = false;
    });
    assert('v170/TODO92 映射：热点(1)/分类(2)/追踪(3)→空、冲刺(4)→limit_up、连板(5)→continuous_limit_pool、炸板(6)→open_limit_pool、跌停(7)→lower_limit_pool', ok);
})();

// ---------- v171 涨停分类/追踪面板 DOM 串台修复 ----------
assert('v171 分类面板选择器排除追踪面板（两模块不再共用同一 DOM）',
    CODE.indexOf("var panel = box.querySelector('.zt-cls-panel:not(.zt-track-panel):not(.zt-ladder-panel)');") >= 0
    && CODE.indexOf("panel.className = 'zt-cls-panel zt-track-panel';") >= 0);
assert('v171 追踪渲染加激活态守卫（异步回调不覆写已切回的分类页）',
    CODE.indexOf("if (!active || !panel || panel.style.display === 'none') return;") >= 0
    && CODE.indexOf('function render() {') >= 0);

// ---------- v172 分类→追踪→分类专有列空修复 ----------
assert('v172 分类行只用涨停池专属 ztPoolRows（不再退到共享 rowData）',
    CODE.indexOf('var r = ztPoolRows[codes[i]];') >= 0
    && CODE.indexOf('var r = ztPoolRows[codes[i]] || rowData[codes[i]];') < 0
    && CODE.indexOf("console.log('[ZT-CLS] clsRows miss pool rows='") >= 0);
assert('v173 缓存恢复只写完整涨停池行（残缺行不覆盖实时数据）',
    CODE.indexOf('function isFullPoolRow(row) {') >= 0
    && CODE.indexOf('if (!isFullPoolRow(c.rows[code])) continue;') >= 0
    && CODE.indexOf('if (!isFullPoolRow(row) && isFullPoolRow(oldPoolRow)) {') >= 0
    && CODE.indexOf('function tryRestorePoolCache(force) {') < 0
    && CODE.indexOf('var restored = tryRestorePoolCache();') >= 0);

// ---------- v174 仅成交金额列空（残缺行判定漏掉 turnover） ----------
assert('v174 完整行判定纳入成交金额 19/turnover（覆盖仅缺该列的残缺行）',
    CODE.indexOf("var hasTurnover = row['19'] !== undefined || row.turnover !== undefined;") >= 0
    && CODE.indexOf('&& hasOpen && hasTurnover;') >= 0);

// ---------- TODO90 自建连板天梯页面 ----------
assert('TODO90 自建连板天梯面板/接口/复选开关均已接入',
    CODE.indexOf("'跌停池'];") >= 0
    && CODE.indexOf('var ZtLadder = (function () {') >= 0
    && CODE.indexOf("panel.className = 'zt-cls-panel zt-ladder-panel'") >= 0
    && CODE.indexOf('continuous_limit_up') >= 0
    && CODE.indexOf("var FAILED_KEY = 'zt_ladder_failed_v1';") >= 0
    && CODE.indexOf('data-zt-ladder-reason') >= 0
    && CODE.indexOf('data-zt-ladder-failed') >= 0
    && CODE.indexOf('ZtLadder.sync();') >= 0
    && CSS.indexOf('.zt-ladder-panel {') >= 0
    && CSS.indexOf('.zt-ladder-failed-tag {') >= 0);
assert('TODO90 顶层 /linkBoardLadder 路由接管 vendor 连板天梯页',
    CODE.indexOf("if (r2 === '/linkBoardLadder') window.__ZT_LADDER__.activateRoute();") >= 0
    && CODE.indexOf('function activateRoute() {') >= 0
    && CODE.indexOf('function deactivateRoute() {') >= 0
    && CODE.indexOf("document.getElementById('app') || document.body") >= 0
    && CODE.indexOf("document.body.classList.toggle('zt-ladder-route-active', show);") >= 0
    && CODE.indexOf("if (currentRoute() === '/linkBoardLadder' && window.__ZT_LADDER__) window.__ZT_LADDER__.activateRoute();") >= 0
    && CODE.indexOf('if (!state.active || state.routeMode) return;') >= 0
    && CODE.indexOf('顶层 /linkBoardLadder 路由由 hashchange/启动钩子单独接管') >= 0
    && CODE.indexOf("window.setInterval(function () {") >= 0
    && CODE.indexOf("history.replaceState 改 hash 且不触发 hashchange") >= 0
    && CSS.indexOf('body.zt-ladder-route-active .board-ladder {') >= 0
    && CSS.indexOf('body.zt-ladder-route-active .zt-ladder-route-panel {') >= 0);
assert('TODO90 天梯接口直连失败回退代理',
    CODE.indexOf('function ladderProxyUrl(url) {') >= 0
    && CODE.indexOf("'/proxy?target=' + encodeURIComponent(url)") >= 0
    && CODE.indexOf('return fetchJsonOnce(ladderProxyUrl(url));') >= 0
    && CODE.indexOf('直连失败时回退到现有代理') >= 0);
assert('TODO90 连板天梯 PC 最多3列 + Excel式隔行底色 + 单元格左对齐 + 同板数同背景',
    CSS.indexOf('.zt-ladder-row:nth-child(odd)') >= 0
    && CSS.indexOf('.zt-ladder-row:nth-child(even)') >= 0
    && CSS.indexOf('.zt-ladder-row[data-zt-h="2"]') < 0
    && CSS.indexOf('.zt-ladder-row[data-zt-h="4"]') < 0
    && CSS.indexOf('grid-template-columns: repeat(3, minmax(0, 1fr));') >= 0
    && CSS.indexOf('grid-template-columns: repeat(2, minmax(0, 1fr));') >= 0
    && CSS.indexOf('.zt-ladder-stock:nth-child(3n)') >= 0
    && /\.zt-ladder-stock\s*\{[^}]*justify-content:\s*flex-start/.test(CSS)
    && /\.zt-ladder-stock\s*\{[^}]*text-align:\s*left/.test(CSS)
    && /\.zt-ladder-stock\.is-failed\s*\{[^}]*\}/.test(CSS)
    && !/\.zt-ladder-stock\.is-failed\s*\{[^}]*background\s*:/.test(CSS));
assert('TODO90 未晋级开关才请求 board_group_data：昨日不复用天梯接口',
    CODE.indexOf('if (pDate) tasks.push(getJson(classifyUrl(pDate)));') >= 0
    && CODE.indexOf('if (pDate) tasks.push(getJson(ladderUrl(pDate)));') < 0
    && CODE.indexOf('cache.prev = pDate ? parseBoardGroupLadder(results[1]) : [];') >= 0
    && CODE.indexOf('var pDate = failedOn() ? prevDate(date) : \'\';') >= 0);
const LADDER = ctx.__ZT_LADDER_DEBUG__;
assert('TODO90 暴露自建天梯纯函数调试入口',
    !!LADDER && typeof LADDER.parseLadderResponse === 'function'
    && typeof LADDER.parseBoardGroupLadder === 'function'
    && typeof LADDER.boardHeightFromName === 'function'
    && typeof LADDER.buildRows === 'function' && typeof LADDER.prevDate === 'function');
const ladderParsed = LADDER.parseLadderResponse({
    status_code: 0,
    data: [{ height: '3', number: 1, code_list: [{ code: '1', name: '测试股', reason_type: '机器人' }] }]
});
assert('TODO90 天梯响应解析：代码补零 + 按高度倒序结构',
    ladderParsed.length === 1 && ladderParsed[0].height === 3
    && ladderParsed[0].stocks[0].code === '000001'
    && ladderParsed[0].stocks[0].reasonType === '机器人');
assert('TODO90 上一交易日按跳周末计算，今日接口 URL 指向 continuous_limit_up',
    LADDER.prevDate('20261214') === '20261211'
    && LADDER.ladderUrl('20261214').indexOf('/dataapi/limit_up/continuous_limit_up') > 0
    && LADDER.ladderUrl('20261214').indexOf('date=20261214') > 0);
assert('TODO90 中文板名兜底解析：首板=1、二板=2、五板=5',
    LADDER.boardHeightFromName('首板') === 1
    && LADDER.boardHeightFromName('一板') === 1
    && LADDER.boardHeightFromName('二板') === 2
    && LADDER.boardHeightFromName('五板') === 5);
const groupLadder = LADDER.parseBoardGroupLadder({
    status_code: 0,
    data: { tab_list: [{
        tab_name: '题材A', board_list: [
            { board_name: '首板', board_num: 1, tab_data: [
                { stock_code: '000001', stock_name: '首板股A' },
                { stock_code: '000002', stock_name: '首板股B' }
            ] },
            { board_name: '二板', board_num: 2, tab_data: [{ stock_code: '000003', stock_name: '二板股' }] }
        ]
    }, {
        tab_name: '题材B', board_list: [
            { board_name: '首板', board_num: 1, tab_data: [{ stock_code: '000001', stock_name: '首板股A' }] }
        ]
    }] }
});
assert('TODO90 board_group_data 解析含首板且跨题材去重取最高板',
    groupLadder.length === 2 && groupLadder[0].height === 2 && groupLadder[1].height === 1
    && groupLadder[1].stocks.length === 2
    && groupLadder[1].stocks.some(function (s) { return s.code === '000001' && s.name === '首板股A'; })
    && groupLadder[1].stocks.some(function (s) { return s.code === '000002'; }));
const ladderRows = LADDER.buildRows(
    [{ height: 3, number: 1, stocks: [{ code: '000001', name: '今日3板股', reasonType: 'AI' }] }],
    [{ height: 2, number: 2, stocks: [
        { code: '000001', name: '晋级股', reasonType: 'AI' },
        { code: '000002', name: '断板股', reasonType: '机器人' }
    ] }], true);
const ladderRow3 = ladderRows.filter(function (r) { return r.height === 3; })[0];
assert('TODO90 未晋级股票映射：昨日2板并入今日3板行，晋级率=晋级数/昨日2板数',
    !!ladderRow3 && ladderRow3.rate === '50%' && ladderRow3.promoted === 1 && ladderRow3.prevTotal === 2
    && ladderRow3.stocks.length === 2
    && ladderRow3.stocks.some(function (s) { return s.code === '000001' && s.failed === false; })
    && ladderRow3.stocks.some(function (s) { return s.code === '000002' && s.failed === true; }));
const ladderRowsFirst = LADDER.buildRows(
    [{ height: 2, number: 1, stocks: [{ code: '000011', name: '今日2板股' }] }],
    [{ height: 1, number: 2, stocks: [
        { code: '000011', name: '晋级首板' },
        { code: '000012', name: '未晋级首板' }
    ] }], true);
const ladderRowFirst = ladderRowsFirst.filter(function (r) { return r.height === 2; })[0];
assert('TODO90 昨日首板并入今日2板行（天梯接口不返回首板，由 board_group_data 提供）',
    !!ladderRowFirst && ladderRowFirst.prevTotal === 2 && ladderRowFirst.promoted === 1
    && ladderRowFirst.rate === '50%'
    && ladderRowFirst.stocks.some(function (s) { return s.code === '000012' && s.failed === true; }));

// ---------- v181 涨幅列现价小字取值修复 ----------
assert('v181 涨幅列小字按代码从 rowData 取 latest，不再从隐藏 DOM 列抓取',
    CODE.indexOf('var code = normCode(codeEl && codeEl.textContent);') >= 0
    && CODE.indexOf('var row = code && rowData[code];') >= 0
    && CODE.indexOf('var value = Number(lv).toFixed(2);') >= 0
    && CODE.indexOf('var priceItems = cols[1].children;') < 0
    && CODE.indexOf('cols[1].children[i]') < 0
    && CODE.indexOf("if (changeItem.querySelector && changeItem.querySelector('.zt-price-sub')) continue;") < 0
    && CODE.indexOf("if ((sub.textContent || '').trim() !== value) sub.textContent = value;") >= 0);

// ---------- v182 顶部 tab URL 直达 ----------
const MAIN_CODE = fs.readFileSync(path.join(__dirname, '..', '..', 'js', 'main.js'), 'utf8');
const RENDER_CODE = fs.readFileSync(path.join(__dirname, '..', 'zt_render.js'), 'utf8');
assert('v182 子页路由桥：父→子切 tab + 子→父上报 + 轮询兜底',
    CODE.indexOf('var ZtRouteBridge = (function () {') >= 0
    && CODE.indexOf("'dailystock:ztfocus:route'") >= 0
    && CODE.indexOf("'dailystock:ztfocus:switch'") >= 0
    && CODE.indexOf('window.setInterval(report, 500)') >= 0
    && CODE.indexOf('ZtRouteBridge.init();') >= 0
    && CODE.indexOf("var SUB_TABS = ['limtupStrength', 'bestTureye', 'linkBoardLadder'];") >= 0);
assert('v182 父页支持 #/ztfocus/{sub} 直达且地址栏随点击变化',
    MAIN_CODE.indexOf("ztfocus:   ['limtupStrength', 'bestTureye', 'linkBoardLadder']") >= 0
    && MAIN_CODE.indexOf("route.page === 'ztfocus' && typeof ZTFocus !== 'undefined' && ZTFocus.presetSub") >= 0
    && RENDER_CODE.indexOf("' src=\"zt_focus/index.html?cb='") >= 0
    && RENDER_CODE.indexOf("'dailystock:ztfocus:route'") >= 0
    && RENDER_CODE.indexOf("'dailystock:ztfocus:switch'") >= 0
    && RENDER_CODE.indexOf('onTabActivated: onTabActivated') >= 0);
const ROOT_DIR = path.join(__dirname, '..', '..', '..');
const SHELL_CODE = fs.readFileSync(path.join(ROOT_DIR, 'web_shell', 'js', 'shell.js'), 'utf8');
const SHELL_HTML = fs.readFileSync(path.join(ROOT_DIR, 'web_shell', 'index.html'), 'utf8');
assert('v182 外壳支持 #/ztfocus/{sub} 直达、地址栏回写与 src 下发',
    SHELL_CODE.indexOf("const ZTFOCUS_SUBS = ['limtupStrength', 'bestTureye', 'linkBoardLadder']") >= 0
    && SHELL_CODE.indexOf("dailystock:shell:subchange") >= 0
    && SHELL_CODE.indexOf('stockSrc(target, btn.dataset.src)') >= 0
    && SHELL_CODE.indexOf('syncMenuHash(menu, currentSub)') >= 0
    && MAIN_CODE.indexOf("type: 'dailystock:shell:subchange'") >= 0
    && MAIN_CODE.indexOf("data.page === 'ztfocus' && typeof ZTFocus !== 'undefined'") >= 0
    && SHELL_HTML.indexOf('js/shell.js?v=7') >= 0);

// ---------- v183 连板天梯切日重拉 ----------
assert('v183 连板天梯切日重拉：日期条通知 + 轮询兜底 + loading 暂存补拉',
    CODE.indexOf('function onDateChange(dateStr)') >= 0
    && CODE.indexOf('function finishPendingDate()') >= 0
    && CODE.indexOf('function watchDateChange()') >= 0
    && CODE.indexOf('watchDateChange();') >= 0
    && CODE.indexOf('function load(force, dateOverride)') >= 0
    && CODE.indexOf('var date = dateOverride || currentDate();') >= 0
    && CODE.indexOf('window.__ZT_LADDER__.onDateChange(compact);') >= 0
    && CODE.indexOf('onDateChange: onDateChange,') >= 0);
assert('v183 适配器版本已升级（当前 184）',
    /zt_proxy_adapter\.js\?v=(18[3-9]|19\d|20\d)/
        .test(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')));

// ---------- v184 切回涨停强度不残留天梯面板 ----------
assert('v184 离开天梯路由时用 hidden 属性真正隐藏面板（覆盖 display:block!important）',
    CODE.indexOf('state.panel.hidden = true;') >= 0
    && CODE.indexOf("classList.remove('zt-ladder-route-panel')") >= 0
    && CODE.indexOf('state.panel.hidden = false;') >= 0
    && CSS.indexOf('.zt-ladder-panel[hidden]') >= 0
    && /\.zt-ladder-panel\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(CSS)
    && /zt_ui_override\.css\?v=(10[8-9]|1[1-9]\d)/.test(CODE));
assert('v184 适配器版本已升级（当前 185）',
    /zt_proxy_adapter\.js\?v=(18[4-9]|19\d|20\d)/
        .test(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')));

// ---------- TODO92 昨日热点 ----------
assert('TODO92 昨日热点模块/面板/工具栏/互斥/刷新/切日均已接入',
    CODE.indexOf('var ZtYesterdayHot = (function () {') >= 0
    && CODE.indexOf('window.__ZT_HOT__ = ZtYesterdayHot;') >= 0
    && CODE.indexOf('ZtYesterdayHot.sync();') >= 0
    && CODE.indexOf('window.__ZT_HOT__.onDateChange(compact);') >= 0
    && CODE.indexOf('if (window.__ZT_HOT__ && window.__ZT_HOT__.hide) window.__ZT_HOT__.hide();') >= 0
    && /if \(idx === 1\) \{\s*if \(window\.__ZT_HOT__ && window\.__ZT_HOT__\.activate\) window\.__ZT_HOT__\.activate\(\);/.test(CODE)
    && CODE.indexOf("return ZtLadder.getJson(classifyUrl(prev) + '&_=' + Date.now())") >= 0
    && CODE.indexOf('if (Date.now() - state.lastFetchAt < sec * 1000) return;') >= 0);
assert('TODO92 昨日热点纯函数调试入口暴露',
    !!ctx.__ZT_HOT_DEBUG__
    && typeof ctx.__ZT_HOT_DEBUG__.parseHotBoardGroup === 'function'
    && typeof ctx.__ZT_HOT_DEBUG__.sortHotThemes === 'function'
    && typeof ctx.__ZT_HOT_DEBUG__.hotBoardNum === 'function'
    && typeof ctx.__ZT_HOT_DEBUG__.hotMaxBoard === 'function');
const HOT = ctx.__ZT_HOT_DEBUG__;
assert('TODO92 板数兜底解析：首板/一板=1、二板=2、五板=5',
    HOT.hotBoardNum({ board_num: 3, board_name: '二板' }) === 3
    && HOT.hotBoardNum({ board_name: '首板' }) === 1
    && HOT.hotBoardNum({ board_name: '一板' }) === 1
    && HOT.hotBoardNum({ board_name: '二板' }) === 2
    && HOT.hotBoardNum({ board_name: '五板' }) === 5);
const hotParsed = HOT.parseHotBoardGroup({
    status_code: 0,
    data: { tab_list: [{
        tab_name: '题材A', stock_num: 3, board_list: [
            { board_name: '首板', board_num: 1, tab_data: [
                { stock_code: '000001', stock_name: '股A', rise: -4.58 },
                { stock_code: '000002', stock_name: '股B', rise: 10.01 }
            ] },
            { board_name: '二板', board_num: 2, tab_data: [
                { stock_code: '000003', stock_name: '股C', rise: 20.01 }
            ] }
        ]
    }, {
        tab_name: '题材B', stock_num: 1, board_list: [
            { board_name: '首板', tab_data: [{ ths_code: '000004.SH', stock_name: '股D', rise: 9.98 }] }
        ]
    }] }
});
assert('TODO92 board_group_data 解析：保留题材顺序 + 负 rise + 代码补零 + 中文板名兜底',
    hotParsed.length === 2
    && hotParsed[0].name === '题材A' && hotParsed[1].name === '题材B'
    && hotParsed[0].stocks.length === 3
    && hotParsed[0].stocks[0].code === '000001' && hotParsed[0].stocks[0].rise === -4.58
    && hotParsed[0].stocks[2].boardNum === 2
    && hotParsed[1].stocks[0].code === '000004' && hotParsed[1].stocks[0].boardNum === 1);
const hotThemes = [
    { name: '低板多股', stocks: [{ boardNum: 1 }, { boardNum: 1 }, { boardNum: 1 }] },
    { name: '高板少股', stocks: [{ boardNum: 4 }, { boardNum: 3 }] },
    { name: '同高板', stocks: [{ boardNum: 4 }] }
];
const byHeight = HOT.sortHotThemes(hotThemes, 'height').map(function (t) { return t.name; });
const byCount = HOT.sortHotThemes(hotThemes, 'count').map(function (t) { return t.name; });
assert('TODO92 题材排序：按连板高度降序 / 按涨停家数降序 + 同分稳定',
    byHeight[0] === '高板少股' && byHeight[1] === '同高板' && byHeight[2] === '低板多股'
    && byCount[0] === '低板多股' && byCount[1] === '高板少股' && byCount[2] === '同高板');
assert('TODO92 昨日热点面板 PC/移动端样式 + hidden 兜底 + 版本升级',
    CSS.indexOf('.zt-hot-panel {') >= 0
    && /\.zt-hot-panel\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(CSS)
    && CSS.indexOf('.zt-hot-scroll') >= 0
    && CSS.indexOf('.zt-hot-theme-stocks') >= 0
    && /@media \(max-width: 768px\)[\s\S]*\.zt-hot-mobile\s*\{\s*display:\s*block/.test(CSS)
    && CODE.indexOf('zt_ui_override.css?v=120') >= 0
    && fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').indexOf('zt_proxy_adapter.js?v=201') >= 0);

// 2026-12-16 用户反馈昨日热点展示细节修复回归
assert('昨日热点：股票名按涨幅阈值染色（>6% 红 / <-6% 绿）并写入名称类名',
    CODE.indexOf('function nameClass(riseVal)') >= 0
    && CODE.indexOf("n > 6) return ' hot-name-up'") >= 0
    && CODE.indexOf("n < -6) return ' hot-name-down'") >= 0
    && CODE.indexOf('nameClass(s.rise)') >= 0);

assert('昨日热点：涨停原因带 title 全文 + tabindex 可点击聚焦',
    CODE.indexOf('class="zt-hot-reason" title="') >= 0
    && CODE.indexOf('tabindex="0"') >= 0);

assert('昨日热点：三行汇总统计已移除，仅保留列头涨停数',
    CODE.indexOf('汇总统计仅保留列头的涨停数') >= 0
    && CODE.indexOf('最多板数') < 0
    && CODE.indexOf('连板家数') < 0
    && CODE.slice(CODE.indexOf('var ZtYesterdayHot'),
        CODE.indexOf('window.__ZT_HOT__ = ZtYesterdayHot')).indexOf('昨日涨停') < 0);

assert('昨日热点：定时刷新仅在交易窗口内请求（收盘数据完整 / 未开盘不重拉）',
    /function startAutoRefresh\(\)[\s\S]*?if \(!inRefreshWindow\(\)\) return;[\s\S]*?var settings = getRefreshSettings\(\)/.test(CODE));

assert('昨日热点 CSS：原因省略号 + hover/focus 展开 + 涨跌色 + 字号增大 + 弹性均分列宽',
    /\.zt-hot-reason\s*\{[\s\S]*?text-overflow:\s*ellipsis[\s\S]*?\}/.test(CSS)
    && /\.zt-hot-reason:hover,\s*\.zt-hot-reason:focus[\s\S]*?white-space:\s*normal/.test(CSS)
    && CSS.indexOf('.zt-hot-stock .hot-name.hot-name-up') >= 0
    && CSS.indexOf('.zt-hot-stock .hot-name.hot-name-down') >= 0
    && /\.zt-hot-stock\s*\{[\s\S]*?font-size:\s*\.26rem/.test(CSS)
    && /\.zt-hot-rise\s*\{[\s\S]*?font-size:\s*\.24rem/.test(CSS)
    && /\.zt-hot-row\s*\{[\s\S]*?width:\s*100%[\s\S]*?min-width:\s*0/.test(CSS)
    && /\.zt-hot-cell\s*\{[\s\S]*?flex:\s*1 1 0[\s\S]*?var\(--zt-hot-cell-min/.test(CSS)
    && /\.zt-hot-cell\.zt-hot-label\s*\{[\s\S]*?flex:\s*0 0 1\.2rem/.test(CSS));

assert('昨日热点：题材 ≤10 列均分撑满不滚动、>10 才保留最小列宽允许横向滚动',
    CODE.indexOf("'--zt-hot-cell-min'") >= 0
    && CODE.indexOf("themes.length <= 10 ? '0' : '2.8rem'") >= 0
    && CSS.indexOf('min-width: min-content') < 0);

assert('昨日热点：移动端按板数分组（标签行首一次）+ 吸顶间距 5px',
    CODE.indexOf('zt-hot-board-group') >= 0
    && CODE.indexOf('zt-hot-board-label') >= 0
    && CODE.indexOf('stockHtml(grp[w], false)') >= 0
    && CODE.indexOf('boardOrder.sort(function (x, y) { return y - x; })') >= 0
    && /\.sapce-margin\.basic-global-bgColor\s*\{[\s\S]*?margin:\s*5px 0\s*!important/.test(CSS));

assert('昨日热点：股票名与涨幅之间插入一个空格、涨幅字号调大一号',
    CODE.indexOf("'\">&nbsp;' + hotEsc(rise.text)") >= 0);

// 2026-12-17 列头吸顶 + 强制刷新按钮 + 尾部更新时间
assert('昨日热点：表头独立 sticky 容器 + 横滚同步 + 动态吸顶 top',
    CODE.indexOf('zt-hot-head-scroll') >= 0
    && CODE.indexOf('headScroll.innerHTML = headHtml') >= 0
    && CODE.indexOf('bindHotScrollSync(panel)') >= 0
    && CODE.indexOf('watchHeadStickyTop(headScroll)') >= 0
    && /\.zt-hot-head-scroll\s*\{[\s\S]*?position:\s*sticky[\s\S]*?top:\s*var\(--zt-sticky-top/.test(CSS)
    && /@media[\s\S]*?\.zt-hot-head-scroll\s*\{\s*display:\s*none/.test(CSS)
    && /\.zt-hot-panel\s*\{[\s\S]*?overflow:\s*visible/.test(CSS));

assert('昨日热点：强制刷新按钮（原因复选框后）绕过间隔定时重拉',
    CODE.indexOf('class="zt-hot-refresh"') >= 0
    && CODE.indexOf("t.classList.contains('zt-hot-refresh')") >= 0
    && /contains\('zt-hot-refresh'\)\)\s*return;\s*load\(true\)/.test(CODE));

assert('昨日热点：操作区尾部显示列表数据更新时间（HH:MM:SS，纳入签名）',
    CODE.indexOf('function hotTimeText(ts)') >= 0
    && CODE.indexOf("' · 更新 ' + hotTimeText(state.lastFetchAt)") >= 0
    && CODE.indexOf('state.lastFetchAt, themes]') >= 0
    && CODE.indexOf('hotTimeText: ZtYesterdayHot.hotTimeText') >= 0);

// 2026-12-17 v193 连板池数据错乱：列头用连板池基线、数据实例清单/nowType 停留炸板池
// （连板池第7/8列=330329几天几板/330325涨停形态，炸板池=48涨速/1968584换手率→显示百分比）
assert('连板池清单守卫：可见实例同步 nowType=当前池（避免重拉旧池/initSort 按旧池重置）',
    CODE.indexOf('if (typeof t.nowType === \'string\' && t.nowType !== pool) {') >= 0
    && CODE.indexOf('t.nowType = pool;') >= 0
    && CODE.indexOf('var typeFixed = false;') >= 0
    && CODE.indexOf('if (typeFixed || listFixed) {') >= 0);

assert('hookUserList 异步回调用 activePoolFromTab() 取池类型（不再用陈旧 inst.nowType）',
    /function hookUserList\(inst\) \{[\s\S]*?var pool = activePoolFromTab\(\);[\s\S]*?落地清单偏离基线[\s\S]*?\n    \}/.test(CODE)
    && CODE.indexOf('var pool = inst.nowType;') < 0);

// 2026-12-17 v194 昨日热点 11 题材横滚出现两条横向滚动条，只保留表体一条
assert('v194 昨日热点表头 overflow-x:hidden 只由表体承载唯一横向滚动条',
    /\.zt-hot-head-scroll\s*\{[\s\S]*?overflow-x:\s*hidden[\s\S]*?\}/.test(CSS)
    && /\.zt-hot-scroll\s*\{[\s\S]*?overflow-x:\s*auto[\s\S]*?\}/.test(CSS)
    && /\.zt-hot-head-scroll::-webkit-scrollbar\s*\{[\s\S]*?width:\s*0[\s\S]*?height:\s*0/.test(CSS)
    && CODE.indexOf('bindHotScrollSync(panel)') >= 0);

// 2026-12-17 v195 真正根因：panel width:100%+border 无 border-box → 页面级 2px 横溢滚动条
assert('v195 昨日热点面板 border-box 消除页面级横向溢出（第二个滚动条真正根因）',
    /\.zt-hot-panel\s*\{[\s\S]*?box-sizing:\s*border-box[\s\S]*?border:\s*1px/.test(CSS)
    && CODE.indexOf('zt_ui_override.css?v=120') >= 0);

assert('v195 适配器版本已升级',
    /zt_proxy_adapter\.js\?v=201/.test(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')));

// 2026-12-23 TODO93 题材涨停日期榜增加最新涨幅（v197 / css v119，用户复核调整）
assert('TODO93 弹窗工具行：最新涨幅默认不勾选 + 自动刷新默认不勾选（已去掉前 N 输入）',
    CODE.indexOf("HIST_RISE_KEY = 'zt_history_rise_v1'") >= 0
    && CODE.indexOf("HIST_RISE_AUTO_KEY = 'zt_history_rise_auto_v1'") >= 0
    && CODE.indexOf('var histRiseOn = false;') >= 0
    && CODE.indexOf('var histRiseAuto = false;') >= 0
    && CODE.indexOf('data-hrise>最新涨幅') >= 0
    && CODE.indexOf('data-hrise-auto>自动刷新') >= 0
    && CODE.indexOf('data-hrise-n') < 0
    && CODE.indexOf('zt_history_rise_n_v1') < 0);

assert('TODO93 复用昨日热点接口解析 code→rise 映射（fetchRiseMap + riseText 导出）',
    CODE.indexOf('function fetchRiseMap(date)') >= 0
    && CODE.indexOf('fetchRiseMap: fetchRiseMap') >= 0
    && CODE.indexOf('riseText: riseText') >= 0
    && CODE.indexOf('riseMap && hotApi && typeof hotApi.riseText') >= 0
    && /<em class="zt-hot-rise ' \+ rt\.cls \+ '">/.test(CODE));

assert('TODO93 涨停股票数为 0 的日期不显示也不查询',
    CODE.indexOf('if (codes.length > 0) rows.push(raw[r]);') >= 0
    && CODE.indexOf('if (!histCheckedDates[date] || !valid[date]) continue;') >= 0);

assert('TODO93 日期列前复选框 + 勾选自动刷新默认选中前 3 + 按选中日期列表刷新',
    CODE.indexOf('var HIST_RISE_CHECK_DEFAULT = 3;') >= 0
    && CODE.indexOf('function ensureDefaultCheckedDates()') >= 0
    && CODE.indexOf('data-hcheck-all') >= 0
    && /data-hcheck="' \+ esc\(date\)/.test(CODE)
    && CODE.indexOf('function refreshHistoryCheckedDates(force)') >= 0
    && CODE.indexOf('function startHistoryRiseAutoRefresh()') >= 0
    && CODE.indexOf("window.__ZT_SETTINGS__()") >= 0
    && CODE.indexOf('refreshHistoryCheckedDates(true);') >= 0
    && CODE.indexOf('refreshHistoryTopNRises') < 0);

assert('TODO93 弹窗加宽至 18rem + 工具行/复选框/刷新图标样式',
    /\.zt-history-dialog\s*\{[\s\S]{0,160}width:\s*18rem/.test(CSS)
    && /\.zt-history-toolbar\s*\{/.test(CSS)
    && /\.zt-history-rise-refresh\s*\{/.test(CSS)
    && /\.zt-history-sel,\s*\.zt-history-sel-head\s*\{/.test(CSS)
    && /\.zt-history-body\s*\{[^}]*max-height:\s*9rem/.test(CSS));

// 2026-12-23 v198 用户反馈「加了复选框列表布局整个错乱」：rise-on 必须挂在 .zt-history-dialog
assert('v198 复选框 4 列网格：rise-on 挂在 .zt-history-dialog 而非 mask',
    CSS.indexOf('.zt-history-head, .zt-history-row {') >= 0
    && /grid-template-columns:\s*1\.7rem \.8rem minmax\(0, 1fr\)/.test(CSS)
    && /\.zt-history-dialog\.rise-on \.zt-history-head,\s*\.zt-history-dialog\.rise-on \.zt-history-row[\s\S]*?grid-template-columns:\s*\.45rem 1\.7rem \.8rem minmax\(0, 1fr\)/.test(CSS)
    && CODE.indexOf("var dialog = mask.querySelector('.zt-history-dialog');") >= 0
    && CODE.indexOf("dialog.classList.toggle('rise-on', histRiseOn);") >= 0
    && CODE.indexOf("mask.classList.toggle('rise-on'") < 0);

// 2026-12-23 v199 收盘后/非交易时间日期榜自动刷新停止定时请求，仅保留 1 次初始请求
assert('v199 日期榜自动刷新复用 inRefreshWindow 守卫（收盘后/非交易时间只请求初始 1 次）',
    /function startHistoryRiseAutoRefresh\(\)[\s\S]*?if \(!inRefreshWindow\(\)\) return;[\s\S]*?refreshHistoryCheckedDates\(true\)/.test(CODE));

// 行为测试：勾选最新涨幅后股票名后附涨幅（复用 __ZT_HOT__.riseText 格式与 .zt-hot-rise 类）
const riseHtml93 = TRACK.historyNamesHtml(['000001', '000006'], null, { '000001': 5.2, '000006': -3.1 });
assert('TODO93 行为：带涨幅映射时股票名后附 +5.20% / -3.10% 且带红涨绿跌类名',
    /000001<\/span><em class="zt-hot-rise up">&nbsp;\+5\.20%<\/em>/.test(riseHtml93)
    && /000006<\/span><em class="zt-hot-rise down">&nbsp;-3\.10%<\/em>/.test(riseHtml93));
const plainHtml93 = TRACK.historyNamesHtml(['000001'], null, null);
assert('TODO93 行为：未勾选涨幅（无 riseMap）时不附涨幅标签',
    plainHtml93.indexOf('zt-hot-rise') < 0);

// 2026-12-24 v200 日期榜股票名 hover/点击显示涨停原因（复用 reasonOf + showTrackTip）
assert('v200 日期榜股票名挂 title/data-tip 显示涨停原因、点击委托 showTrackTip',
    CODE.indexOf('var reason = reasonOf(code);') >= 0
    && CODE.indexOf('title="涨停原因：\' + esc(reason) + \'" data-tip="涨停原因：\' + esc(reason) + \'"') >= 0
    && /mask\.addEventListener\('click'[\s\S]*?\.zt-history-name[\s\S]*?showTrackTip\(/.test(CODE)
    && CODE.indexOf("e.target.closest('.zt-track-tip-cell, .zt-history-name')") >= 0
    && CSS.indexOf('.zt-history-name { cursor: help; }') >= 0);

console.log('\n' + passed + ' PASS, ' + failed + ' FAIL');
process.exit(failed ? 1 : 0);
