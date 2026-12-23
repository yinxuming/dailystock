/** TODO52 原站产物代理适配器单测 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'zt_proxy_adapter.js'), 'utf8');
let passed = 0, failed = 0;
function assert(name, ok) {
    if (ok) { passed++; console.log('PASS ' + name); }
    else { failed++; console.log('FAIL ' + name); }
}

const opens = [];
function NativeXHR() {
    this.open = function (method, url) { opens.push({ method, url }); };
    // 拦截层会挂 load 监听（mini-strip 分时捕获），桩需支持
    this.addEventListener = function () {};
}

const ctx = {
    console, Object, encodeURIComponent, String,
    setInterval: function () { return 1; }, clearInterval: function () {}, setTimeout: function () { return 1; },
    MutationObserver: function () { this.observe = function () {}; },
    location: { protocol: 'https:' },
    Request: function (url) { this.url = url; },
    document: {
        documentElement: {},
        addEventListener: function () {},
        createElement: function () { return { textContent: '', style: {} }; },
        querySelector: function () { return null; },
        querySelectorAll: function () { return []; },
        head: { appendChild: function () {} },
        body: { classList: { add: function () {} } }
    }
};
ctx.window = ctx;
ctx.XMLHttpRequest = NativeXHR;
vm.createContext(ctx);
vm.runInContext(CODE, ctx);

const xhr = new ctx.XMLHttpRequest();
// TODO84：实测同花顺接口已开放 CORS，池接口改为直连（不再改写代理 URL）
xhr.open('GET', '//data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1');
xhr.open('GET', 'https://example.com/other');
// TODO84：basicapi 非 cmdb 路径保留代理（未实测 CORS）
xhr.open('GET', '/basicapi/other/config');

assert('TODO84 池接口直连不改写', opens[0].url === 'https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1');
assert('非目标接口不改写', opens[1].url === 'https://example.com/other');
// TODO84 修正：basicapi 全部走代理（cmdb 直连相对路径会打到本站 404）
assert('basicapi 全部走代理', opens[2].url.indexOf('/proxy?target=') > 0
    && decodeURIComponent(opens[2].url.split('target=')[1]) === 'https://data.10jqka.com.cn/basicapi/other/config');

// TODO84：filterBoardGroupsByPool 纯函数——board_group_data 分组按当前池过滤
const dbg = ctx.__ZT_FILTER_DEBUG__;
const filterFn = dbg.classify.filterBoardGroupsByPool;
const parsed = {
    groups: [
        { name: '量子科技', num: 3, codes: ['002889', '600933', '002467'] },
        { name: '机器人', num: 1, codes: ['301252'] }
    ],
    byCode: Object.create(null)
};
const f = filterFn(parsed, ['002889', '600933', '600173']);
assert('过滤后组内股票全部在池中', f.groups.length === 1 && f.groups[0].name === '量子科技'
    && f.groups[0].codes.join(',') === '002889,600933');
assert('组内股票不在池中则整组剔除', !f.groups.some(g => g.name === '机器人'));
assert('byCode 与过滤后分组一致', f.byCode['002889'].join(',') === '量子科技' && !f.byCode['301252']);
assert('空池过滤返回空分组', filterFn(parsed, []).groups.length === 0);

console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
process.exitCode = failed ? 1 : 0;
