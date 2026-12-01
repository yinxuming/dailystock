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
xhr.open('GET', '//data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1');
xhr.open('GET', 'https://example.com/other');

assert('同花顺接口被改写为代理', opens[0].url.indexOf('https://vercel-proxy-p.vercel.app/proxy?target=') === 0);
assert('原始目标URL被完整编码', decodeURIComponent(opens[0].url.split('target=')[1])
    === 'https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1');
assert('非目标接口不改写', opens[1].url === 'https://example.com/other');

console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
process.exitCode = failed ? 1 : 0;
