/** TODO53 筛选优化单测：匹配谓词 / 板数解码 / 时间换算 / 偏好持久化 / 天梯标记 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'zt_proxy_adapter.js'), 'utf8');
let passed = 0, failed = 0;
function assert(name, ok) {
    if (ok) { passed++; console.log('PASS ' + name); }
    else { failed++; console.log('FAIL ' + name); }
}

function NativeXHR() {
    this.open = function (method, url) { void method; void url; };
}

// 最小桩：仅需让 IIFE 顶层跑通（initTabMemory 在无 hash/无 localStorage 时应静默降级）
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
assert('暴露 __ZT_FILTER_DEBUG__ 调试入口', !!F && typeof F.matchRow === 'function');

// ---------- 板数解码 decodeLb ----------
assert('high_days_value 编码解码：65537 → 首板1板', F.decodeLb({ high_days: '首板', high_days_value: 65537 }) === 1);
assert('high_days_value 编码解码：196611 → 3天3板=3', F.decodeLb({ high_days: '3天3板', high_days_value: 196611 }) === 3);
assert('high_days_value 编码解码：6天4板 → 4', F.decodeLb({ high_days_value: (4 * 65536) + 6 }) === 4);
assert('数字型 high_days 兼容（按编码解读）', F.decodeLb({ high_days: (4 * 65536) + 6 }) === 4);
assert('回退 continue_num', F.decodeLb({ continue_num: 3 }) === 3);
assert('字符串 high_days 不误判为编码', F.decodeLb({ high_days: '首板' }) === null);
assert('均缺失返回 null', F.decodeLb({}) === null && F.decodeLb(null) === null);

// ---------- matchRow：板数区间（真实数据形态：3天3板命中3，2天2板命中2） ----------
const ROW_LB = { code: '603009', high_days: '3天3板', high_days_value: 196611, continue_num: undefined };
assert('板数：3天3板命中区间 [3,3]', F.matchRow(ROW_LB, { lbMin: '3', lbMax: '3' }));
assert('板数：区间 [1,1] 排除 3天3板', !F.matchRow(ROW_LB, { lbMin: '1', lbMax: '1' }));
assert('板数：首板(65537)命中 [1,1]', F.matchRow({ high_days: '首板', high_days_value: 65537 }, { lbMin: '1', lbMax: '1' }));
assert('板数：仅下限 [4,) 排除', !F.matchRow(ROW_LB, { lbMin: '4', lbMax: '' }));
assert('板数：行缺板数字段 → 忽略该条件（通过）', F.matchRow({ code: 'x' }, { lbMin: '2', lbMax: '' }));

// ---------- 时间换算 tsToHHmm ----------
const TS = 1764555600;
const expectedHHmm = new Date(TS * 1000 + 8 * 3600 * 1000).toISOString().slice(11, 16);
assert('秒级时间戳 → 北京时间 HH:mm（UTC+8 换算一致）',
    /^\d{2}:\d{2}$/.test(F.tsToHHmm(TS)) && F.tsToHHmm(TS) === expectedHHmm);
assert('非法时间戳返回空串', F.tsToHHmm(0) === '' && F.tsToHHmm(null) === '' && F.tsToHHmm('abc') === '');

// ---------- matchRow：最后涨停时间段（含首尾边界） ----------
const ROW = {
    code: '600519', name: '贵州茅台',
    last_limit_up_time: 1764555600,   // 对应北京时间某时刻（下断言用同口径换算）
    limit_up_type: '换手板',
    continue_num: 1, high_days: (4 * 65536) + 6,  // 6天4板 → 板数4
    currency_value: 2.3e10            // 230亿（元口径）
};
const tStr = F.tsToHHmm(ROW.last_limit_up_time);   // 取该行的 HH:mm 作为区间端点，做边界断言
assert('时间段：命中端点值（含首尾）', F.matchRow(ROW, { timeStart: tStr, timeEnd: tStr }));
const later = F.tsToHHmm(Number(ROW.last_limit_up_time) + 3600);
assert('时间段：晚于结束时间的行被排除', !F.matchRow(ROW, { timeStart: later, timeEnd: later }));
assert('时间段：行缺时间字段 → 忽略该条件（通过）', F.matchRow({ code: 'x' }, { timeStart: '09:30', timeEnd: '10:00' }));
assert('时间段：非法区间字符串 → 条件不启用', F.matchRow(ROW, { timeStart: 'abc', timeEnd: '' }));

// ---------- matchRow：涨停形态 ----------
assert('形态：勾选命中', F.matchRow(ROW, { types: ['换手板'] }));
assert('形态：勾选未含该形态被排除', !F.matchRow(ROW, { types: ['一字板', 'T字板'] }));
assert('形态：全不选 = 全部（不筛）', F.matchRow(ROW, { types: [] }));
assert('形态：行缺形态字段 → 忽略该条件（通过）', F.matchRow({ code: 'x' }, { types: ['一字板'] }));

// ---------- matchRow：板数区间（6天4板命中4） ----------
assert('板数：6天4板命中区间 [4,4]', F.matchRow(ROW, { lbMin: '4', lbMax: '4' }));
assert('板数：区间 [1,3] 排除', !F.matchRow(ROW, { lbMin: '1', lbMax: '3' }));
assert('板数：仅下限 [5,) 排除', !F.matchRow(ROW, { lbMin: '5', lbMax: '' }));
assert('板数：仅上限 (,4] 命中', F.matchRow(ROW, { lbMin: '', lbMax: '4' }));
assert('板数：行缺板数字段 → 忽略该条件（通过）', F.matchRow({ code: 'x' }, { lbMin: '2', lbMax: '' }));

// ---------- matchRow：流通市值（亿） ----------
assert('市值：230亿命中 [200,300]', F.matchRow(ROW, { mvMin: '200', mvMax: '300' }));
assert('市值：[300,) 排除', !F.matchRow(ROW, { mvMin: '300', mvMax: '' }));
assert('市值：行缺市值字段 → 忽略该条件（通过）', F.matchRow({ code: 'x' }, { mvMin: '100', mvMax: '' }));

// ---------- matchRow：无数据行保守显示 / 空条件全通过 ----------
assert('无数据行 → 通过（保守显示）', F.matchRow(null, { lbMin: '2', lbMax: '' }));
assert('空条件 → 任意行通过', F.matchRow(ROW, {}));

// ---------- 多条件组合（与逻辑） ----------
assert('组合：时间+形态+板数+市值同时命中', F.matchRow(ROW, {
    timeStart: tStr, timeEnd: tStr, types: ['换手板'], lbMin: '4', lbMax: '4', mvMin: '200', mvMax: '300'
}));
assert('组合：市值越界即整体排除', !F.matchRow(ROW, {
    timeStart: tStr, timeEnd: tStr, types: ['换手板'], mvMin: '1000', mvMax: ''
}));

// ---------- 行缓存注入（拦截数据 → code/名称索引） ----------
F.injectRows([ROW, { code: '000001', name: '平安银行', continue_num: 2 }]);
assert('injectRows 后 rowData 可按 code 取回', !!F.rowData()['600519'] && F.rowData()['600519'].limit_up_type === '换手板');
assert('injectRows 后名称索引可用', F.rowNameIndex()['平安银行'] === '000001');

// ---------- 偏好持久化形状 ----------
const prefs = F.getPrefs();
assert('默认偏好含全部条件键', ['timeStart', 'timeEnd', 'types', 'lbMin', 'lbMax', 'mvMin', 'mvMax']
    .every(k => k in prefs) && Array.isArray(prefs.types));

// ---------- TODO55 最强风口汇总：排序 / 板数备注 / 涨幅格式 / 数据缓存 ----------
const B = F.bestSummary;
const BLOCKS = [
    { name: '华为概念', change: 2.93, limit_up_num: 15, stock_list: [] },
    { name: '算力', change: 1.2, limit_up_num: 6, stock_list: [] },
    { name: '机器人概念', change: -0.5, limit_up_num: 5, stock_list: [] }
];
assert('暴露 bestSummary 诊断入口', !!B && typeof B.sortBlocks === 'function');
assert('涨停数降序', B.sortBlocks(BLOCKS, 'limit_up_num', true).map(b => b.name).join(',') === '华为概念,算力,机器人概念');
assert('概念涨幅升序', B.sortBlocks(BLOCKS, 'change', false).map(b => b.name).join(',') === '机器人概念,算力,华为概念');
assert('概念名按中文排序', B.sortBlocks(BLOCKS, 'name', false).map(b => b.name).join(',') === '华为概念,机器人概念,算力');
assert('排序不修改原数组', BLOCKS[0].name === '华为概念');
assert('最终涨停时间升序（秒级时间戳）', B.lastTime({ last_limit_up_time: '100' }) < B.lastTime({ last_limit_up_time: '200' }));
assert('无效时间排末尾', B.lastTime({}) === Number.MAX_VALUE);
assert('首板无括号备注', B.boardTag({ high: '首板', high_days_value: 65537 }) === '');
assert('多板备注取 high 描述', B.boardTag({ high: '4天3板', high_days_value: 196612 }) === '（4天3板）');
assert('多板无 high 回退 N连板', B.boardTag({ high_days_value: 196612 }) === '（3连板）');
assert('涨幅正数带加号', B.changeText(2.93) === '+2.93%');
assert('涨幅负数保留符号', B.changeText(-0.0728) === '-0.07%');
B.injectBlocks(BLOCKS);
assert('injectBlocks 后板块缓存可读', B.blocks().length === BLOCKS.length && B.version() > 0);

// ---------- TODO56 概念去重：优先级 / 本地级别 / 开关 ----------
const D = B.dedup;
assert('暴露 dedup 诊断入口', !!D && typeof D.apply === 'function');
assert('概念去重默认开启', D.isOn() === true);
assert('概念去重级别默认为0', D.getLevel('去重测试概念A') === 0);
assert('设置级别后可读', D.setLevel('去重测试概念A', 5) === 5 && D.getLevel('去重测试概念A') === 5);
assert('级别上限截断为1000', D.setLevel('去重测试概念A', 9999) === 1000 && D.getLevel('去重测试概念A') === 1000);
assert('负数按0处理', D.setLevel('去重测试概念A', -3) === 0);
assert('设置0清除级别（默认值不存储）', D.getLevel('去重测试概念A') === 0);

const DUP_BLOCKS = [
    { name: '低优先', change: 9, limit_up_num: 20, stock_list: [{ code: '000002', name: '股2' }, { code: '000003', name: '股3' }] },
    { name: '高优先', change: 1, limit_up_num: 2, stock_list: [{ code: '000001', name: '股1' }, { code: '000002', name: '股2' }] }
];
D.setLevel('高优先', 10);
const deduped = D.apply(DUP_BLOCKS);
assert('高优先级概念先保留全部股票', deduped[1].stock_list.length === 2);
assert('低优先级概念剔除重复股票', deduped[0].stock_list.length === 1 && deduped[0].stock_list[0].code === '000003');
assert('去重不改动原数组', DUP_BLOCKS[0].stock_list.length === 2);
const SAME_LEVEL = [
    { name: '涨幅低', change: 1, limit_up_num: 99, stock_list: [{ code: '000002', name: '股2' }] },
    { name: '涨幅高', change: 5, limit_up_num: 1, stock_list: [{ code: '000002', name: '股2' }, { code: '000001', name: '股1' }] }
];
const sameResult = D.apply(SAME_LEVEL);
assert('同级别按涨幅高者优先去重', sameResult[1].stock_list.length === 2 && sameResult[0].stock_list.length === 0);
D.setOn(false);
const raw = D.apply(DUP_BLOCKS);
assert('关闭去重后保留全部股票', raw[0].stock_list.length === 2 && raw[1].stock_list.length === 2);
D.setOn(true);
assert('重新开启去重', D.isOn() === true);
D.setLevel('高优先', 0);

// ---------- 股票 hover tip：时间格式与文本 ----------
assert('秒级时间戳转北京 HH:mm:ss', /^\d{2}:\d{2}:\d{2}$/.test(B.tsToHMS(1796175792)));
assert('非法时间戳返回占位', B.tsToHMS('') === '—' && B.tsToHMS(null) === '—');
const TIP = B.tipText({ reason_type: '封装基板+PCB', first_limit_up_time: '1796175792', last_limit_up_time: '1796182140' });
assert('tip 含涨停原因', TIP.indexOf('涨停原因：封装基板+PCB') === 0);
assert('tip 含首次与最终涨停时间', TIP.indexOf('\n首次涨停：') > 0 && TIP.indexOf('\n最终涨停：') > 0);
assert('tip 原因缺失显示占位', B.tipText({}).indexOf('涨停原因：—') === 0);
assert('暴露 setMode 诊断入口', typeof B.setMode === 'function');

// ---------- TODO58 去重优先级跟随当前列表排序字段 ----------
assert('默认按概念涨幅降序排列', B.getSort().key === 'change' && B.getSort().desc === true);
const SORT_BLOCKS = [
    { name: '涨幅高涨停少', change: 10, limit_up_num: 2, stock_list: [{ code: '000002', name: '股2' }] },
    { name: '涨幅低涨停多', change: 1, limit_up_num: 20, stock_list: [{ code: '000002', name: '股2' }, { code: '000001', name: '股1' }] }
];
B.setSort('change', true);
const byChange = D.apply(SORT_BLOCKS);
assert('按涨幅排序时涨幅高者优先保留', byChange[0].stock_list.length === 1 && byChange[1].stock_list.length === 1);
B.setSort('limit_up_num', true);
const byNum = D.apply(SORT_BLOCKS);
assert('按涨停数排序时涨停多者优先保留', byNum[0].stock_list.length === 0 && byNum[1].stock_list.length === 2);
B.setSort('change', true);
assert('排序状态可切回默认', B.getSort().key === 'change' && B.getSort().desc === true);

console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
process.exitCode = failed ? 1 : 0;
