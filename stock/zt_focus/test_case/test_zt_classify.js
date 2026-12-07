/** TODO67 涨停分类单测：解析 / 题材过滤 / 排序 / URL / 诊断注入  node test_case/test_zt_classify.js */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'zt_proxy_adapter.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'zt_ui_override.css'), 'utf8');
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
assert('分类缓存使用 v2 键且写入受16点门槛约束',
    CODE.indexOf("cacheRead('zt_cls_board_v2_', date)") >= 0
    && CODE.indexOf("cacheWrite('zt_cls_board_v2_', date,") >= 0
    && CODE.indexOf('!boardCacheSettled(date)) return;') >= 0);
assert('rank 接口走代理（无 CORS 头，必须代理）', (() => {
    const xhr = new ctx.XMLHttpRequest();
    xhr.open('GET', 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank/board_group_data?date=20261204');
    return xhr.lastUrl.indexOf('/proxy?target=') > 0 && xhr.lastUrl.indexOf('board_group_data') > 0;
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
assert('涨停强度页禁用外部滚动条',
    CSS.indexOf('html:has(.limtupStrength-wrapper)') >= 0
    && CSS.indexOf('body:has(.limtupStrength-wrapper) .entance-box') >= 0
    && CSS.indexOf('height: 100vh !important;') >= 0);
assert('顶部占位块不被 flex 压缩，避免卡片被裁切',
    CSS.indexOf('.entance-box > .fix-fill') >= 0 && CSS.indexOf('height: 1.9rem !important;') >= 0);
assert('列表内层滚动且底部保留 10px 间距',
    CSS.indexOf('.stcokList-box > .table-wrapper') >= 0
    && CSS.indexOf('body:has(.limtupStrength-wrapper) .zt-cls-panel') >= 0
    && CSS.indexOf('overflow-y: auto !important;') >= 0
    && CSS.indexOf('margin-bottom: .2rem !important;') >= 0);
assert('涨停分类左右栏共用单个滚动容器',
    CSS.indexOf('body:has(.limtupStrength-wrapper) .zt-cls-main') >= 0
    && CSS.indexOf('body:has(.limtupStrength-wrapper) .zt-cls-side') >= 0
    && CSS.indexOf('overflow: visible !important;') >= 0);

const PARENT_CSS = fs.readFileSync(path.join(__dirname, '..', 'zt.css'), 'utf8');
const RENDER_JS = fs.readFileSync(path.join(__dirname, '..', 'zt_render.js'), 'utf8');
const PARENT_HTML = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
assert('外壳嵌入层 iframe 不再产生基线滚动',
    PARENT_CSS.indexOf('.zt-focus-frame') >= 0
    && PARENT_CSS.indexOf('display: block;') >= 0
    && PARENT_CSS.indexOf('vertical-align: top;') >= 0);
assert('嵌入式涨停聚焦中间层禁止滚动',
    PARENT_CSS.indexOf('body.embedded:has(#page-ztfocus.active)') >= 0);
assert('父应用加载新版 zt.css', PARENT_HTML.indexOf('zt_focus/zt.css?v=3') >= 0);
assert('切回涨停强度时通知子页复位到涨停池',
    RENDER_JS.indexOf("dailystock:ztfocus:activate") >= 0
    && CODE.indexOf("e.data.type === 'dailystock:ztfocus:activate'") >= 0
    && CODE.indexOf('resetToDefault: function ()') >= 0);
assert('父应用加载新版 zt_render.js', PARENT_HTML.indexOf('zt_focus/zt_render.js?v=3') >= 0);
assert('涨停池首屏请求提升到 limit=200',
    CODE.indexOf('function boostZtPoolLimit(url)') >= 0
    && CODE.indexOf("/dataapi\\/limit_up\\/limit_up_pool/.test(url)") >= 0
    && CODE.indexOf("'$1200'") >= 0);
assert('涨停池内层滚动触底转发给原站分页',
    CODE.indexOf('function bindOriginalTableScroll()') >= 0
    && CODE.indexOf('bindOriginalTableScroll();') >= 0
    && CODE.indexOf('document.dispatchEvent(evt)') >= 0);
assert('自建 tab 顺序为涨停池→涨停分类→原站四池',
    CODE.indexOf("var TAB_LABELS = ['涨停池', '涨停分类', '冲刺涨停', '连板池', '炸板池', '跌停池'];") >= 0
    && CODE.indexOf("var TAB_VALUES = ['limit_up_pool', '', 'limit_up', 'continuous_limit_pool', 'open_limit_pool', 'lower_limit_pool'];") >= 0);
assert('点击涨停分类走新下标 1', CODE.indexOf('if (idx === 1) { activate(); return; }') >= 0);
assert('进入涨停强度默认选中涨停池',
    /markTab\(0\);\s*switchOriginalTab\(0\);\s*\}, 120\);/.test(CODE)
    && /bar\.__ztRestored = false;\s*state\.active = false;\s*state\.panel = null;/.test(CODE));

console.log('\n' + passed + ' PASS, ' + failed + ' FAIL');
process.exit(failed ? 1 : 0);
