/** TODO52 涨停聚焦数据层单测：纯函数映射 + 看板请求参数 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'zt_data.js'), 'utf8');
let passed = 0, failed = 0;

function assert(name, ok) {
    if (ok) { passed++; console.log('PASS ' + name); }
    else { failed++; console.log('FAIL ' + name); }
}

const ctx = {
    console, Date, Math, JSON, Number, String, Array, Object, Map, Promise,
    encodeURIComponent,
    FupanRealtime: {
        normalizeRow(raw) {
            return raw && raw.code ? { code: String(raw.code), name: raw.name || '' } : null;
        },
        parsePoolResponse(resp) {
            return { rows: (resp && resp.data && resp.data.info) || [], total: 0 };
        }
    }
};
vm.createContext(ctx);
vm.runInContext(CODE, ctx);
const ZT = vm.runInContext('ZTData', ctx);

(async () => {
    console.log('1. 筛选参数');
    assert('默认不含 ST', ZT.filterOf({}) === 'HS,GEM2STAR');
    assert('勾选 ST 后追加', ZT.filterOf({ includeST: true }) === 'HS,GEM2STAR,ST');

    console.log('2. 连板天梯解析');
    const ladder = ZT.parseLadder({ status_code: 0, data: [
        { height: 2, number: 1, code_list: [{ code: '000001', name: '两板股', continue_num: 2 }] },
        { height: 5, number: 1, code_list: [{ code: '600001', name: '五板股', continue_num: 5 }] }
    ] });
    assert('按高度倒序', ladder.length === 2 && ladder[0].height === 5 && ladder[0].stocks[0].name === '五板股');

    console.log('3. 最强风口解析');
    const wind = ZT.parseWind({ status_code: 0, data: [
        { code: '885001', name: '概念A', limit_up_num: 2, stock_list: [
            { code: '000001', name: 'A1', reason_type: '概念A', reason_info: '长文本' },
            { code: '000002', name: 'A2', reason_type: '概念A', reason_info: '' }
        ] },
        { code: '885002', name: '概念B', limit_up_num: 5, stock_list: [
            { code: '600001', name: 'B1', reason_type: '概念B', reason_info: '' }
        ] }
    ] });
    assert('按涨停数倒序并保留原因', wind.length === 2 && wind[0].name === '概念B'
        && wind[1].stocks[0].reasonInfo === '长文本');

    console.log('4. 实时异动解析');
    const changes = ZT.parseChanges({ status_code: 0, data: [
        { code: '000001', name: 'A', type: 'FIRST_LIMIT', time: 2, order_amount: '100', turnover: '200' },
        { code: '000001', name: 'A', type: 'FIRST_LIMIT', time: 2, order_amount: '100', turnover: '200' },
        { code: '600001', name: 'B', type: 'LIMIT_FAILED', time: 3, order_amount: '0', turnover: '300' }
    ] });
    assert('去重并按时间倒序', changes.length === 2 && changes[0].code === '600001'
        && changes[1].typeText === '首次涨停');

    console.log('5. 交易日解析');
    const dates = ZT.parseTradeDates({ status_code: 0, data: [{ date: '2026-11-30' }, { date: '20261127' }] });
    assert('日期统一为 YYYYMMDD', dates.join(',') === '20261127,20261130');

    console.log('6. 看板请求参数');
    const urls = [];
    const board = await ZT.loadBoard('2026-11-30', { includeST: true }, async url => {
        urls.push(url);
        if (url.includes('continuous_limit_up')) {
            return { status_code: 0, data: [{ height: 2, number: 1, code_list: [] }] };
        }
        if (url.includes('block_top')) return { status_code: 0, data: [] };
        return { status_code: 0, data: { info: [{ code: '000001', name: '测试' }] } };
    });
    assert('六个并发接口均带日期与筛选', urls.length === 6
        && urls.every(u => u.includes('date=20261130') && u.includes('filter=HS%2CGEM2STAR%2CST')));
    assert('看板汇总四池数据', board.zt.length === 1 && board.dt.length === 1
        && board.zb.length === 1 && board.continuous.length === 1 && board.errors.length === 0);

    console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
    process.exitCode = failed ? 1 : 0;
})();
