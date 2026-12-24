/**
 * 涨停聚焦原站产物代理适配器
 * 不改动原站 HTML/CSS/JS 业务逻辑：只在网络层把同花顺接口请求改写到项目代理，
 * 使原站压缩后的 Vue 应用可以直接在本地/GitHub Pages 域名下运行。
 */
(function () {
    'use strict';

    var PROXY_FALLBACK = 'https://vercel-proxy-p.vercel.app';

    /** 取当前项目代理地址：优先复用父页面 StockAPI 的代理切换状态 */
    function proxyBase() {
        try {
            var api = window.parent && window.parent.StockAPI;
            if (api && typeof api.getCurrentProxyUrl === 'function') return api.getCurrentProxyUrl();
            if (api && typeof api.getProxyConfig === 'function') {
                var cfg = api.getProxyConfig();
                if (cfg && cfg.primaryUrl) return cfg.primaryUrl;
            }
        } catch (e) { /* 跨域或独立打开时使用默认代理 */ }
        return PROXY_FALLBACK;
    }

    /**
     * 把原始同花顺 URL 改写为代理 URL；非目标接口保持不动。
     * TODO84：实测同花顺全部数据接口已开放 CORS（/dataapi/limit_up/* 返回 ACAO=*，
     * ozone board_group_data 动态回显 Origin）——改为直连，降低代理波动导致的
     * 20s 超时/刷新失败；页面已加 <meta name="referrer" content="no-referrer">
     * 消除 Referer 溯源。注意：跨域 fetch 的 Origin 头无法去除，公开站点直连
     * 仍可能被服务端按 Origin 封禁；如需回退代理，恢复下方 isTarget 判断即可。
     */
    function proxify(url) {
        if (typeof url !== 'string') return url;
        var raw = url;
        var base = String(proxyBase() || PROXY_FALLBACK).replace(/\/+$/, '');
        if (raw.indexOf('//') === 0) raw = location.protocol + raw;
        // 原站业务配置请求使用根相对路径 /basicapi/...，本地页面需还原为原站域名
        // （cmdb 配置接口未实测 CORS 且直连相对路径会打到本站 404——basicapi 一律走代理）
        if (raw.indexOf('/basicapi/') === 0) {
            return base + '/proxy?target=' + encodeURIComponent('https://data.10jqka.com.cn' + raw);
        }
        // TODO84：以下接口全部实测 CORS 放行，直连（原代理清单留存备查）：
        // /dataapi/limit_up/（池/change/trade_day/block_top，ACAO=*）
        // /draw_lots/v1/rank/（board_group_data，ozone 域动态回显 Origin）
        return raw;   // 协议相对 URL（//domain/...）统一展开为显式协议
    }

    /** 池接口首屏只请求 15 条，统一改为接口上限 200，一次拿全避免内层滚动后分页受代理波动影响。
     *  TODO76：范围从涨停池扩展到所有 /dataapi/limit_up/ 下带 limit=15 的接口
     *  （limit_up_pool/open_limit_pool/continuous_limit_pool/lower_limit_pool 等） */
    function boostZtPoolLimit(url) {
        if (/dataapi\/limit_up\//.test(url) && /[?&]limit=15(?:&|$)/.test(url)) {
            return url.replace(/([?&]limit=)15\b/, '$1200');
        }
        return url;
    }

    // 原站 Vue 应用通过 axios 发起 XHR；改写 open，保留原对象方法与原型链
    var NativeXHR = window.XMLHttpRequest;
    function ProxiedXHR() {
        var xhr = new NativeXHR();
        var nativeOpen = xhr.open;
        xhr.open = function (method, url) {
            // 记录改写后 URL，用于池接口响应捕获（缩小版分时预览数据源）
            var requestUrl = boostZtPoolLimit(String(url || ''));
            xhr.__ztUrl = requestUrl;
            // TODO78：目标池接口 20s 超时兜底——代理波动挂起时 vendor 的 isLoadFlag 锁
            // 永不复位导致后续拉数据全部静默短路；超时让 axios 进 catch 复位锁
            if (/dataapi\/limit_up\//.test(requestUrl)) {
                try { xhr.timeout = 20000; } catch (e) { /* 不支持时忽略 */ }
            }
            xhr.addEventListener('load', function () { capturePoolResponse(xhr); });
            arguments[1] = proxify(requestUrl);
            return nativeOpen.apply(xhr, arguments);
        };
        return xhr;
    }
    ProxiedXHR.prototype = NativeXHR.prototype;
    Object.keys(NativeXHR).forEach(function (k) { ProxiedXHR[k] = NativeXHR[k]; });
    window.XMLHttpRequest = ProxiedXHR;

    // 兼容原站可能使用 fetch 的分支
    var nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
        window.fetch = function (input, init) {
            if (typeof input === 'string') input = proxify(boostZtPoolLimit(input));
            else if (input && typeof input.url === 'string') input = new Request(proxify(boostZtPoolLimit(input.url)), input);
            return nativeFetch.call(window, input, init);
        };
    }

    // 原站 mounted 阶段直接 getUserid().slice()，未登录时返回 null 会中断渲染；
    // 这里只补齐一个合法的字符串用户标识，不改原站业务逻辑。
    function patchF10UserId() {
        var candidates = [];
        try { candidates.push(window.F10Utils); } catch (e) { /* 忽略 */ }
        try { candidates.push(window._f); } catch (e) { /* 忽略 */ }
        try { candidates.push(window.Ke && window.Ke.F10Utils); } catch (e) { /* 忽略 */ }
        candidates.forEach(function (obj) {
            if (obj && typeof obj.getUserid === 'function') {
                obj.getUserid = function () { return '0000000000'; };
            }
        });
    }
    var userIdTimer = setInterval(patchF10UserId, 30);
    setTimeout(function () { clearInterval(userIdTimer); }, 5000);

    // UI定制：恢复原站浅色背景；广告位移除；6卡平铺；打板预警改为同款卡片并放到涨停打开后面

    /**
     * 把最新价写成「涨幅」列下方小字（原「最新」列由 CSS 隐藏，DOM 节点保留）。
     * 取值改为 rowData 缓存（与涨停分类自建面板同源），按左侧 tab-left 行代码一一对应；
     * 不再从被隐藏的 DOM 列抓取：切池过渡帧列会错位，且旧逻辑的幂等跳过会把首次错值
     * 永久固化（用户反馈电子城 600658 小字 58.53 ≠ 原站最新价 4.17）。
     * 主流程：定位各池列表 swiper → 逐行取左侧代码 → 从 rowData 取 latest → 创建/更新小字。
     */
    function appendPriceSubText() {
        var box = document.querySelector('.stcokList-box');
        if (!box) return;
        var wrappers = box.querySelectorAll(
            '.table-wrapper .tab-item .tab-right .swiper-container > .swiper-wrapper');
        Array.prototype.forEach.call(wrappers, function (wrap) {
            var item = wrap.closest ? wrap.closest('.tab-item') : null;
            var tl = item && item.querySelector('.tab-left');
            if (!tl) return;
            var cols = Array.prototype.filter.call(wrap.children, function (child) {
                return child.classList && child.classList.contains('swiper-table');
            });
            if (!cols.length) return;
            var changeItems = cols[0].children;
            var rows = tl.children;
            for (var i = 0; i < changeItems.length; i++) {
                var changeItem = changeItems[i];
                var codeEl = rows[i] && rows[i].querySelector('.tab-left-code');
                var code = normCode(codeEl && codeEl.textContent);
                var row = code && rowData[code];
                if (!row) continue;
                var lv = row.latest;
                if (lv === null || lv === undefined || lv === '') continue;
                var value = Number(lv).toFixed(2);
                var sub = changeItem.querySelector && changeItem.querySelector('.zt-price-sub');
                if (!sub) {
                    sub = document.createElement('span');
                    sub.className = 'zt-price-sub';
                    changeItem.appendChild(sub);
                }
                if ((sub.textContent || '').trim() !== value) sub.textContent = value;
            }
        });
    }

    // ===== TODO53 常驻缩小版分时预览条 =====
    // 原理：tab-right 预留 --zt-mini-w 固定列（CSS），swiper-container 右移让位；
    // 适配器拦截池接口响应取 9004(time_preview) 数据，逐行绘制 sparkline；
    // 右滑完整版分时（vendor slide 0 激活）时给 body 加 zt-fenshi-open 隐藏常驻条。

    /** 池接口行数据缓存：code(6位) -> { p:[分钟涨幅%], c:涨跌幅 } */
    var poolPreview = Object.create(null);
    /** 数据版本号：每次捕获到新数据自增，用于触发行条重建（行签名相同但数据后到/更新时） */
    var poolDataVersion = 0;

    /** 提取6位代码（tab-left-code 文本可能带空白/后缀） */
    function normCode(text) {
        var m = String(text || '').match(/\d{6}/);
        return m ? m[0] : '';
    }

    /** TODO70：展示用涨停原因（接口优先，空值从共用最近原因缓存兜底） */
    function reasonText(row) {
        if (typeof LatestZTReason !== 'undefined') {
            return LatestZTReason.resolve(row && row.code, row && row.reason_type);
        }
        return String((row && row.reason_type) || '').trim();
    }

    /** TODO70.3：池表格原因列空值兜底——THS 池接口 reason_type 有分片翻转（同一只股有时返回
     *  有时为空，空时 vendor 渲染 "--"）。按行 code 用 reasonText（接口值优先→LatestZTReason
     *  共用缓存兜底）填充。
     *  TODO78 修复：原因列不再用"含+文本"启发式识别——旧启发式存在致命缺陷：涨幅列单元格
     *  "+7.35%"含+会被误判，且一旦某帧列序错位把原因写入非原因列，含+的原因文本让该列
     *  plusCount 永久达标（正反馈），向列内所有 "--" 扩散填充（炸板池末停时间列被原因覆盖成
     *  乱码的根因）。改为按实例列清单精确定位：tabListNameRender.indexOf('9001') →
     *  slide 索引（slide 0 为分时预览列，其后列顺序与 field 一致）；当前池清单无 9001
     *  （炸板池/跌停池）直接不填充。加安全守卫：列首非空单元格若为 HH:mm 时间格式则视为
     *  映射错位，放弃填充（防止任何情况下写错列）。 */
    /** 北京时间 HH:MM:SS（秒级时间戳；已是 HH:mm:ss 格式则原样返回） */
    function fmtZtTime(v) {
        var s = String(v === null || v === undefined ? '' : v).trim();
        if (!s || s === '--') return '';
        if (/^\d{2}:\d{2}/.test(s)) return s; // 已是格式化时间
        var n = Number(s);
        if (!isFinite(n) || n <= 0) return '';
        var d = new Date(n * 1000 + 8 * 3600 * 1000); // 北京 = UTC+8
        var p = function (x) { return ('0' + x).slice(-2); };
        return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    }

    /** 定长小数（仿 vendor 逐位补零，与 toFixed 的四舍五入结果一致） */
    function roundZtN(v, d) {
        var a = (Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).toString();
        if (a.indexOf('.') < 0) a += '.';
        for (var z = 0; z < d; z++) a += '0';
        return a.substr(0, a.indexOf('.') + d + 1);
    }

    /** 金额自适应格式（仿 vendor Zt.c：万/亿/万亿 动态单位与精度，不带"元"后缀） */
    function fmtZtAmount(v) {
        if (v === null || v === undefined || v === '') return '--';
        var num = Number(v);
        if (!isFinite(num)) return '--';
        var neg = num < 0 ? '-' : '';
        var x = Math.abs(num);
        var val, unit;
        if (x / 1e4 < 1) { val = x; unit = ''; }
        else if (x / 1e8 < 1) { val = x / 1e4; unit = '万'; }
        else if (x / 1e12 < 1) { val = x / 1e8; unit = '亿'; }
        else { val = x / 1e12; unit = '万亿'; }
        var text;
        if (unit === '万亿') text = roundZtN(val, 2);
        else if (unit === '亿' || unit === '万') {
            text = val < 10 ? roundZtN(val, 3) : val < 100 ? roundZtN(val, 2) : val < 1000 ? roundZtN(val, 1) : roundZtN(val, 0);
        } else text = roundZtN(val, 2);
        return neg + text + unit;
    }

    /** TODO78：炸板池/连板池三列（涨停原因/首次涨停时间/最后涨停时间）渲染接管。
     *  背景：切池过渡帧后 vendor 渲染偶发错位（首停列显示原因文本等，间歇性，
     *  vendor 数据与模板均正确、错位机制无法从外部稳定复现），且 vendor patch 遇相同
     *  vnode 文本会跳过更新导致错误残留。
     *  方案：每帧按 rowData 缓存（capturePoolResponse 捕获的池接口行）强制覆写三列文本
     *  ——列位置由 POOL_BASE_FIELDS 基线（适配器硬重置、恒定不变）推算，vendor 渲染正确时
     *  覆写值与其同源一致（无感），错乱帧残留一帧内被纠正；rowData 缺行时跳过不覆盖。
     *  三列字段：9001→reason_type（缓存兜底）、330323→first_limit_up_time、
     *  330324→last_limit_up_time（秒级时间戳，北京时间格式化）。 */
    /** TODO78 接管字段映射：field ID → rowData 行数据键。值类型分五类：
     *  reason_type=原因（缓存兜底）；时间列=秒级时间戳（fmtZtTime 格式化）；
     *  48 涨速/1968584 换手率=百分数值（toFixed(2)+%）；9003 封板率=×100 再 2 位+%；
     *  3475914 流通市值/19 成交额=亿格式自适应（fmtAmount，仿 vendor Zt.c）；
     *  10 最新价=数值（toFixed(2)）；9002 开板=文本直出。
     *  缺失/null 值统一显示 '--'（纠正其他池过渡帧残留的旧值）。
     *  注：接管列显示值跟随 rowData（池接口 5 秒轮询节奏），略滞后于 vendor 行情轮询
     *  但保证不被过渡帧残留污染。330329（几天几板）不接管：接口行只有 high_days_value
     *  数字编码，vendor 自行渲染中文串，接管反而会写坏。 */
    var RENDER_TAKEOVER_FIELDS = {
        '9001': 'reason_type',
        '330323': 'first_limit_up_time',
        '330324': 'last_limit_up_time',
        '330333': 'first_limit_down_time',
        '330334': 'last_limit_down_time',
        '9002': 'open_num',
        '48': 'rise_rate',
        '10': 'latest',
        '1968584': 'turnover_rate',
        '3475914': 'currency_value',
        '19': 'turnover',
        '9003': 'limit_up_suc_rate'
    };

    /** v174：判定是否为"完整涨停池行"。涨停池接口行含 330323/330324（首末涨停时间）、
     *  9002（开板次数）、19（成交金额=turnover）等字段；其他池行可能缺其中部分。
     *  兼容两种键名：接口原始 field id 与驼峰语义名（缓存快照两者都可能出现）。
     *  放在外层作用域，供 capturePoolResponse（写入保护）与 ZtClassify（缓存恢复过滤）共用。
     *  v174：把成交金额(19/turnover)纳入判定——仅缺该字段的残缺行曾导致分类页只有
     *  成交金额一列空白（首末停/开板次数正常），partial 统计漏报。 */
    function isFullPoolRow(row) {
        if (!row || typeof row !== 'object') return false;
        var hasFirst = row['330323'] !== undefined || row.first_limit_up_time !== undefined;
        var hasLast = row['330324'] !== undefined || row.last_limit_up_time !== undefined;
        var hasOpen = row['9002'] !== undefined || row.open_num !== undefined;
        var hasTurnover = row['19'] !== undefined || row.turnover !== undefined;
        // 含首/末涨停之一、开板次数、成交金额，视为涨停池完整行
        return (hasFirst || hasLast) && hasOpen && hasTurnover;
    }

    function syncPoolRenderedColumns() {
        // 当前激活池（自建栏 .on 状态为 UI 真相，v170 统一映射 TAB_LABELS→TAB_VALUES）；仅接管定义了基线的池
        var pool = activePoolFromTab();
        var base = POOL_BASE_FIELDS[pool];
        if (!base) return;
        var tl = document.querySelector('.stcokList-box .table-wrapper .tab-item .tab-left');
        var wrap = document.querySelector('.stcokList-box .table-wrapper .tab-item .tab-right .swiper-container > .swiper-wrapper');
        if (!tl || !wrap) return;
        var rows = tl.children;
        if (!rows.length) return;
        // 诊断摘要（10 秒一次）：行内容/行高 + 祖先链每层高度与 overflow（定位手机端视觉空白在哪一层）
        var dbgBox = document.querySelector('.stcokList-box');
        var dbgChain = [];
        var dbgEl = dbgBox;
        while (dbgEl && dbgEl !== document.documentElement && dbgChain.length < 10) {
            var dbgCs = window.getComputedStyle(dbgEl);
            var dbgCls = (typeof dbgEl.className === 'string' && dbgEl.className)
                ? '.' + dbgEl.className.split(' ').slice(0, 2).join('.') : '';
            dbgChain.push(dbgEl.tagName + dbgCls + ' h=' + dbgEl.offsetHeight
                + ' ovY=' + dbgCs.overflowY + ' pos=' + dbgCs.position);
            dbgEl = dbgEl.parentElement;
        }
        var dbgFrame = null;
        try { dbgFrame = window.frameElement; } catch (e) { /* 跨域时不可得 */ }
        // iframe 外侧（stock 应用）祖先链：定位 iframe 被压到 150px 的直接来源
        var dbgOuter = [];
        var dbgOEl = dbgFrame;
        while (dbgOEl && dbgOuter.length < 7) {
            var dbgOcs = window.getComputedStyle(dbgOEl);
            var dbgOCls = (typeof dbgOEl.className === 'string' && dbgOEl.className)
                ? '.' + dbgOEl.className.split(' ').slice(0, 2).join('.') : '';
            dbgOuter.push(dbgOEl.tagName + dbgOCls + ' h=' + dbgOEl.offsetHeight
                + ' ovY=' + dbgOcs.overflowY + ' flex=' + dbgOcs.flex);
            dbgOEl = dbgOEl.parentElement;
        }
        dbg('sync ' + pool + ' rows=' + rows.length + ' slides=' + wrap.children.length
            + ' r0=' + (rows[0] ? (rows[0].innerText || '').replace(/\s+/g, '|').slice(0, 20) : 'NONE')
            + ' r0H=' + (rows[0] ? rows[0].offsetHeight : -1)
            + ' iframeH=' + (dbgFrame ? dbgFrame.offsetHeight : -1)
            + ' bodyH=' + document.body.offsetHeight
            + ' | IN:' + dbgChain.join(' <- ')
            + ' || OUT:' + dbgOuter.join(' <- '));
        // TODO80 手机端：iframe 高度 = 父视口可用高（实测），恢复内页文档滚动架构。
        // v118 曾设 iframe=内容全高，内页永不滚动 → vendor 的 document scroll 监听
        // （fix-top-list 表头吸顶）永不触发 → 竖向滚动时表头整根被带走（用户反馈根因）。
        // v122 曾用 min(内容高, parent.innerHeight-130)：130 是拍脑袋常数，实测 frameTop=0
        // （手机端 stock 页 header 不占位），130 全部变成 iframe 下方余量（用户红框空白根因）。
        // v126 改为实测：avail = parent.innerHeight - frameTop（布局顶偏移，不用常数），
        // iframe 恒等 avail——长内容内页滚动（吸顶生效），短内容内页背景自然延伸到底
        // （html 暗色背景规则已有，画布区自动铺满）。min-height 用 !important 内联清零，
        // 压过注入样式与 zt.css 的 min-height 兜底（高度从此完全由本逻辑接管）。
        try {
            if (dbgFrame && window.innerWidth <= 768) {
                var dbgAvail = 0;
                try {
                    var pwin = window.parent;
                    var pScroll = pwin.pageYOffset || 0;
                    var frameTop = Math.max(0, Math.round(dbgFrame.getBoundingClientRect().top + pScroll));
                    dbgAvail = (pwin.innerHeight || 0) - frameTop;
                } catch (e2) { /* 跨域时兜底 */ }
                if (dbgAvail < 400) dbgAvail = 400;
                dbgFrame.style.setProperty('min-height', '0px', 'important');
                if (Math.abs(dbgFrame.offsetHeight - dbgAvail) > 12) {
                    dbgFrame.style.height = dbgAvail + 'px';
                }
            }
        } catch (e) { /* 忽略 */ }
        // TODO80 手机端：列表横滑状态摘要（3 秒限频）＋触摸事件监听惰性绑定
        swipeDebug();
        // 行 code 一次遍历缓存（避免每 cell 重复 querySelector）
        var codes = [];
        for (var ci = 0; ci < rows.length; ci++) {
            var codeEl = rows[ci].querySelector('.tab-left-code');
            codes.push(normCode(codeEl && codeEl.textContent));
        }
        // 需要接管的列：基线索引 → slide（slide 0 为常驻分时预览列）
        for (var b = 0; b < base.length; b++) {
            var key = RENDER_TAKEOVER_FIELDS[base[b]];
            if (!key) continue;
            var col = wrap.children[b + 1];
            if (!col || !col.children || col.children.length !== rows.length) continue; // 渐进帧跳过
            for (var k = 0; k < col.children.length; k++) {
                var cell = col.children[k];
                if (!cell.querySelector) continue;
                var target = cell.querySelector('.swiper-table-text');
                if (!target) continue;
                var code = codes[k];
                if (!code) continue;
                var row = rowData[code];
                if (!row) continue; // 无缓存数据：保留 vendor 原渲染
                var text;
                if (key === 'reason_type') {
                    // 原因：接口值优先，null/缺失用 LatestZTReason 共用缓存兜底，仍无则 '--'
                    text = reasonText({ code: code, reason_type: row.reason_type }) || '--';
                } else if (key === 'open_num') {
                    // 开板次数：整数直出
                    text = (row.open_num === null || row.open_num === undefined || row.open_num === '') ? '--' : String(row.open_num);
                } else if (key === 'rise_rate' || key === 'turnover_rate') {
                    // 涨速/换手率：百分数值，与 vendor isHasPrcent 格式一致（2 位小数+%）
                    var rv = row[key];
                    if (rv === null || rv === undefined || rv === '') {
                        // 涨速缺失写 '--'（纠正过渡帧残留）；换手率缺失跳过保留 vendor 渲染
                        //（vendor 渲染有值，接管错写 '--' 反而变差——v112 实测）
                        if (key === 'rise_rate') text = '--';
                        else { dbg('takeover miss ' + pool + ' ' + code + ' ' + key); continue; }
                    } else {
                        text = Number(rv).toFixed(2) + '%';
                    }
                } else if (key === 'limit_up_suc_rate') {
                    // 9003 近一年封板率：vendor 特例 ×100 再 2 位+%
                    var sv = row.limit_up_suc_rate;
                    text = (sv === null || sv === undefined || sv === '') ? '--' : (Number(sv) * 100).toFixed(2) + '%';
                } else if (key === 'currency_value' || key === 'turnover') {
                    // 流通市值/成交金额：亿格式自适应（仿 vendor Zt.c）；缺失跳过保留 vendor 渲染
                    var av = row[key];
                    if (av === null || av === undefined || av === '') {
                        dbg('takeover miss ' + pool + ' ' + code + ' ' + key);
                        continue;
                    }
                    text = fmtZtAmount(av);
                } else if (key === 'latest') {
                    // 最新价：数值 2 位小数
                    var lv = row.latest;
                    text = (lv === null || lv === undefined || lv === '') ? '--' : Number(lv).toFixed(2);
                } else {
                    // 时间列：秒级时间戳 → 北京时间 HH:MM:SS；缺失显示 '--'（纠正过渡帧残留）
                    text = fmtZtTime(row[key]) || '--';
                }
                // 幂等覆写：值相同不写（减少无谓 DOM 变更）；错乱残留一帧内被纠正
                if ((target.textContent || '').trim() === text) continue;
                target.textContent = text;
            }
        }
    }

    /** TODO78：池列表清单守卫——渲染后清单若偏离基线（vendor 列设置保存/localStorage 缓存/
     *  服务端配置回拉等路径会在 initSort 之后覆盖清单，导致注入列丢失，如炸板池原因列消失），
     *  重置为基线并强制重拉数据。带 2 秒防抖防渲染循环反复重拉。 */
    var POOL_LIST_GUARD_AT = 0;

    /** TODO78：递归收集全部持有清单的实例（表格数据实例 + 列头 swiper 独立实例——两者
     *  清单不同步时表现为列头与数据错位，如"涨停原因"列头下显示首停时间） */
    function getAllListInstances() {
        var found = [];
        var root = document.querySelector('.stcokList-box');
        var vm = root && root.__vue__;
        if (!vm) return found;
        (function walk(node) {
            if (!node) return;
            if (Array.isArray(node.tabListNameRender)) found.push(node);
            var children = node.$children || [];
            for (var i = 0; i < children.length; i++) walk(children[i]);
        })(vm);
        return found;
    }

    /** TODO78：把实例清单重置为当前池基线（列头实例无 getTableInitData，仅改清单——
     *  Vue 响应式自动重渲列头；数据实例重拉保证 field 与清单一致） */
    function resetListToBase(inst, pool) {
        var base = POOL_BASE_FIELDS[pool];
        if (!base) return false;
        if (!Array.isArray(inst.tabListNameRender) || inst.tabListNameRender.join(',') === base.join(',')) return false;
        try {
            inst.tabListName = base.slice();
            inst.tabListNameRender = base.slice();
        } catch (e) { return false; }
        return true;
    }

    /** TODO78：斩断污染源——劫持实例 getUserList。vendor 每次 getUserList 都会把
     *  localStorage/服务端保存的列配置落地到清单（历史污染版，炸板池在早期版本曾注入
     *  330324 被持久化），initSort 前置重置后仍可能被后续路径再覆盖。此处在其完成后
     *  校验：偏离基线即重置（拉锯时守卫总能赢回一帧）。幂等安装。 */
    function hookUserList(inst) {
        if (!inst || inst.__ztUserListHooked) return;
        if (typeof inst.getUserList !== 'function') return;
        var origGet = inst.getUserList;
        inst.getUserList = function () {
            var p = origGet.apply(this, arguments);
            if (p && typeof p.then === 'function') {
                p.then(function () {
                    // v193 修复：池类型以自建 tab 激活态为唯一真相。原用 inst.nowType，
                    // 切池过渡期该值可能仍是上一池（如炸板池），会把已按连板池基线重置的
                    // 数据实例清单改回炸板池（48 涨速/1968584 换手率），与列头实例错列。
                    var pool = activePoolFromTab();
                    if (!POOL_BASE_FIELDS[pool]) return;
                    // 落地清单偏离基线 → 纠正（field 已按 initSort 重置后的基线组装，响应列序一致）
                    if (Array.isArray(inst.tabListNameRender)
                        && inst.tabListNameRender.join(',') !== POOL_BASE_FIELDS[pool].join(',')) {
                        dbg('hook correct ' + pool + ' polluted=' + inst.tabListNameRender.join(','));
                        inst.tabListName = POOL_BASE_FIELDS[pool].slice();
                        inst.tabListNameRender = POOL_BASE_FIELDS[pool].slice();
                    }
                }, function () { /* 拉取失败忽略 */ });
            }
            return p;
        };
        inst.__ztUserListHooked = true;
    }

    /** TODO78：清除 localStorage 中的池列配置污染缓存（vendor getUserList 优先读本地缓存，
     *  历史污染版清单会直接落地跳过服务端）。启动后一次性执行。 */
    var POOL_LS_CLEANED = false;

    function cleanPoolListCache() {
        if (POOL_LS_CLEANED) return;
        POOL_LS_CLEANED = true;
        try {
            Object.keys(POOL_BASE_FIELDS).forEach(function (k) { localStorage.removeItem(k); });
        } catch (e) { /* 无 localStorage 环境忽略 */ }
    }

    function ensurePoolBaseList() {
        cleanPoolListCache();
        if (Date.now() - POOL_LIST_GUARD_AT < 2000) return; // 防抖
        var pool = activePoolFromTab(); // v170：统一映射，修正冲刺涨停/炸板池的池类型误判
        var base = POOL_BASE_FIELDS[pool];
        if (!base) return;
        // 全部清单实例（数据+列头）：劫持 getUserList（幂等）+ 偏离基线即重置
        // TODO89.3 修复：列头 swiper 实例的 nowType 可能停留在上一池（如从涨停池切到炸板池），
        // 原逻辑用 nowType 过滤会漏掉它 → 列头沿用旧清单、数据用新清单 → 炸板池列数据错位。
        // 改为只按「当前可见」过滤：隐藏 tab 的实例不动，可见的列头/数据实例统一纠偏。
        var targets = getAllListInstances();
        var refetchInst = null;
        for (var i = 0; i < targets.length; i++) {
            var t = targets[i];
            if (!t) continue;
            var el = t.$el;
            var visible = !el || !!(el.offsetWidth || el.offsetHeight
                || (el.getClientRects && el.getClientRects().length));
            if (!visible) continue;
            // v193 修复：切池时列头/数据实例的 nowType 可能停留在上一池。若不同步，
            // getTableInitData 会重拉旧池数据、initSort 按旧池基线重置清单，与已按新池
            // 重置的列头错位（连板池「几天几板」显示涨速、「涨停形态」显示换手率）。
            var typeFixed = false;
            if (typeof t.nowType === 'string' && t.nowType !== pool) {
                t.nowType = pool;
                typeFixed = true;
            }
            hookUserList(t);
            var listFixed = resetListToBase(t, pool);
            if (typeFixed || listFixed) {
                dbg('guard reset ' + pool + ' nowType=' + (t.nowType || '?')
                    + ' cur=' + t.tabListNameRender.join(',') + ' -> base=' + base.join(','));
                if (!refetchInst && typeof t.getTableInitData === 'function') refetchInst = t;
            }
        }
        if (refetchInst) {
            POOL_LIST_GUARD_AT = Date.now();
            try {
                resetPoolLoadLock(refetchInst);
                refetchInst.getTableInitData();
            } catch (e) { /* 重拉失败保持现状 */ }
        }
    }

    /** TODO78：跌停池原因列列头显示"跌停原因"（vendor tabListObj['9001'].value 固定为
     *  "涨停原因"，在跌停池语境有歧义）。MutationObserver 循环内幂等覆写：跌停池激活时把
     *  文本为"涨停原因"的列头改为"跌停原因"，切回其他池改回"涨停原因"（vendor patch 若
     *  恢复原文，下一帧自动再改）。 */
    function ensureReasonHeaderName() {
        var pool = activePoolFromTab(); // v170：跌停池(data-i=6)需映射为 TAB_VALUES[5]，原文案判定失效
        var want = pool === 'lower_limit_pool' ? '跌停原因' : '涨停原因';
        var heads = document.querySelectorAll('.stcokList-box .swiper-table-item');
        Array.prototype.forEach.call(heads, function (el) {
            var cur = (el.textContent || '').trim();
            if (cur === want || (cur !== '涨停原因' && cur !== '跌停原因')) return;
            var textEl = el.querySelector('.swiper-table-text') || el;
            if ((textEl.textContent || '').trim() === want) return;
            textEl.textContent = want;
        });
    }


    /** 涨停强度池 tab 类型值：ZtClassify 与 TODO74 刷新共用（原声明在 ZtClassify 内，
     *  TODO74 修复：外层 triggerDataRefresh 引用闭包内变量会 ReferenceError 且被 try/catch 吞掉，
     *  导致刷新触发后实际不执行任何动作） */
    var TAB_VALUES = ['limit_up_pool', '', 'limit_up', 'continuous_limit_pool', 'open_limit_pool', 'lower_limit_pool'];

    /** v170 / TODO92：自建 tab 栏 data-i（TAB_LABELS 下标）→ 原站池类型值（TAB_VALUES 下标）的唯一映射。
     *  TAB_LABELS 在 idx1/2/3 多插了「昨日热点/涨停分类/涨停追踪」三个自建项，池 tab 必须偏移两位：
     *  idx0→涨停池(limit_up_pool)、idx4→冲刺涨停(limit_up)、idx5→连板池(continuous_limit_pool)、
     *  idx6→炸板池(open_limit_pool)、idx7→跌停池(lower_limit_pool)。
     *  历史 bug：syncPoolRenderedColumns / ensurePoolBaseList / ensureReasonHeaderName 直接用
     *  TAB_VALUES[data-i]（未偏移），冲刺涨停按连板池 13 字段基线接管 8 字段池、炸板池按跌停池
     *  7 字段基线接管 11 字段池，导致列错位/不显示（日志 sync continuous_limit_pool slides=9）。
     *  统一走本函数纠偏，避免各处重复实现映射。 */
    function activePoolFromTab() {
        var activeTab = document.querySelector('.zt-cls-tabs .zt-cls-tab.on');
        var activeIdx = activeTab ? (parseInt(activeTab.getAttribute('data-i'), 10) || 0) : 0;
        // idx1/2/3 为自建项（昨日热点/涨停分类/涨停追踪），无对应原站池类型
        if (activeIdx > 0 && activeIdx <= 3) return '';
        var vIdx = activeIdx > 3 ? activeIdx - 2 : activeIdx;
        return TAB_VALUES[vIdx] || '';
    }

    // ===== TODO74：盘中定时刷新 =====
    // 目标：停留在涨停聚焦页面（涨停强度 / 最强风口 / 连板天梯）且处于当前交易日盘中时，
    // 页面数据（列表、涨停强度卡片等）按一定节奏自动更新。
    // TODO75 策略（三条件同时满足才刷新，最大程度减少不必要请求）：
    //   页面可见 + 涨停聚焦触发数据变化（打板预警变化，后台也检测记录）+ 定时间隔满足。
    //   - 间隔从"数据变化"开始计时（不是从上次刷新固定计时）；有新变化未刷新时不重置计时；
    //   - 页面不可见时不刷新：变化照常记录，切回可见且间隔已满足时补刷 1 次；
    //     若不可见期间无新变化，切回可见也不会刷新；
    //   - 无变化不刷新（TODO74 的固定兜底刷新已按新需求移除）。
    // 刷新间隔由设置弹窗控制（TODO75：筛选按钮旁"设置"入口）：默认开启、0=预警变化实时刷新
    //（沿用页面各自节流）；N 秒=距上次刷新最小 N 秒。

    /** 涨停强度池页默认最小刷新间隔（设置间隔为 0 时沿用；切池重拉无闪烁，可较密） */
    var REFRESH_POOL_GAP = 8000;
    /** 最强风口 / 连板天梯默认最小刷新间隔（需切走再切回重建组件，有闪烁，间隔放大） */
    var REFRESH_OTHER_GAP = 120000;
    /** 信号检查循环周期 */
    var REFRESH_CHECK_MS = 10000;
    /** TODO75 设置存储 key：{refreshEnabled:0|1, intervalSec:数字, warnPollSec:数字,
     *  historyRecent:数字(最近N次日期,0=全部), historyTopN:数字(龙头股前N只)} */
    var REFRESH_SETTINGS_KEY = 'zt_focus_settings_v1';
    /** TODO88.1 / TODO94 龙头股标红参数（可在设置弹窗调整）：
     *  historyRecent=统计最近 N 次题材涨停日期（0=不限制统计全部，默认20）；
     *  historyTopN=取前 N 只高频股票标红（默认7，定义为龙头股） */
    var HISTORY_RECENT_DEFAULT = 20;
    var HISTORY_RECENT_MIN = 0;
    var HISTORY_RECENT_MAX = 999;
    var HISTORY_TOP_N_DEFAULT = 7;
    var HISTORY_TOP_N_MIN = 1;
    var HISTORY_TOP_N_MAX = 20;

    var lastWarnSig = '';
    var lastWarnChangeAt = 0;       // 最近一次数据变化时间（0=尚未检测到变化）
    var lastConsumedChangeAt = 0;   // 最近一次已消费（已触发刷新）的变化时间
    var lastRefreshAt = 0;

    /** 读取设置（每轮循环读取，解析失败/缺省回退：开启 + 30 秒最小间隔 + 预警轮询 5 秒
     *  + 龙头股统计最近20次日期 + 红字前7只） */
    function getRefreshSettings() {
        var def = {
            refreshEnabled: 1, intervalSec: 30, warnPollSec: 5,
            historyRecent: HISTORY_RECENT_DEFAULT, historyTopN: HISTORY_TOP_N_DEFAULT
        };
        try {
            var raw = localStorage.getItem(REFRESH_SETTINGS_KEY);
            if (!raw) return def;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return def;
            var recent = parseInt(parsed.historyRecent, 10);
            var topN = parseInt(parsed.historyTopN, 10);
            return {
                refreshEnabled: parsed.refreshEnabled === 0 ? 0 : 1,
                intervalSec: (parseInt(parsed.intervalSec, 10) || 0),
                // TODO84：打板预警轮询间隔（vendor 固定 5s setInterval 的节流下限），最小 5
                warnPollSec: Math.max(5, parseInt(parsed.warnPollSec, 10) || 5),
                // TODO94：龙头股统计最近 N 次题材涨停日期，0=不限制统计全部，缺省 20
                historyRecent: Math.max(HISTORY_RECENT_MIN,
                    Math.min(HISTORY_RECENT_MAX, isNaN(recent) ? HISTORY_RECENT_DEFAULT : recent)),
                // TODO88.1 / TODO94：龙头股红字数量，1~20，缺省 7
                historyTopN: Math.max(HISTORY_TOP_N_MIN,
                    Math.min(HISTORY_TOP_N_MAX, isNaN(topN) ? HISTORY_TOP_N_DEFAULT : topN))
            };
        } catch (e) { return def; }
    }
    // TODO88.1：涨停追踪位于独立 IIFE，桥接同一份设置读取函数，避免重复解析 localStorage
    window.__ZT_SETTINGS__ = getRefreshSettings;

    /** 北京当前 HH:mm（UTC+8 显式换算） */
    function bjHHmm() {
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        var p = function (n) { return String(n).padStart ? String(n).padStart(2, '0') : ('0' + n).slice(-2); };
        return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
    }

    /** TODO74 刷新窗口：ztDate 为北京今天且北京时间 09:15-15:05（收盘后 5 分钟数据源仍在
     *  补数，需求窗口放宽到 15:05；周末排除）。收盘数据完整落盘后不再刷新。 */
    function inRefreshWindow() {
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        var day = d.getUTCDay();
        if (day === 0 || day === 6) return false;
        var p = function (n) { return String(n).padStart ? String(n).padStart(2, '0') : ('0' + n).slice(-2); };
        var today = '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
        if (String(ztDate || '') !== today) return false;
        var minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
        return minutes >= 9 * 60 + 15 && minutes < 15 * 60 + 5;
    }

    /** 是否允许自动刷新：页面前台可见 + 刷新窗口内（当前交易日盘中至收盘后 5 分钟）。
     *  切到非当前交易日（收盘数据已完整落盘）时不刷新。 */
    function canAutoRefresh() {
        try {
            if (document.visibilityState !== 'visible') return false;
            if (!inRefreshWindow()) return false;
            return true;
        } catch (e) { return false; }
    }

    /** 打板预警数据签名是否变化（vendor 5 秒轮询驱动；后台也持续检测并记录变化时间，
     *  页面切回可见时据此判断是否有待消费的新变化） */
    function checkWarnSignal() {
        var box = document.querySelector('.boardWran-box .board-message');
        var sig = box ? String(box.textContent || '').slice(0, 300) : '';
        if (sig !== lastWarnSig) {
            lastWarnSig = sig;
            lastWarnChangeAt = Date.now();
            return true;
        }
        return false;
    }

    /** 执行一次数据刷新（TODO75 方案 B 简化）：
     *  - 涨停强度页：仅当前选中涨停池 tab 时刷新——直接调 vendor 实例 getTableInitData()
     *    重拉当前池数据（无 tab 切换/无跳页/无闪烁）；非涨停池 tab 不要求实时刷新；
     *  - 最强风口 / 连板天梯页：顶部大 tab 切走再切回强制组件重建重拉
     *    （vendor 路由同路径不导航，必须两跳；切换有闪烁）。 */
    function triggerDataRefresh() {
        var hash = String(location.hash || '');
        if (hash.indexOf('/limtupStrength') >= 0) {
            var targets = findSortTargets();
            for (var i = 0; i < targets.length; i++) {
                if (targets[i] && targets[i].nowType === 'limit_up_pool'
                        && typeof targets[i].getTableInitData === 'function') {
                    resetPoolLoadLock(targets[i]);
                    targets[i].getTableInitData();
                    return;
                }
            }
            return; // 当前不是涨停池 tab（或实例未就绪）：不刷新
        }
        var items = document.querySelectorAll('.tab-bar .tab-item');
        if (!items.length || items.length < 2) return;
        var curIdx = hash.indexOf('/bestTureye') >= 0 ? 1 : (hash.indexOf('/linkBoardLadder') >= 0 ? 2 : 0);
        var other = (curIdx + 1) % items.length;
        if (other === curIdx) return;
        if (items[other] && typeof items[other].click === 'function') items[other].click();
        setTimeout(function () {
            if (items[curIdx] && typeof items[curIdx].click === 'function') items[curIdx].click();
        }, 400);
    }

    /** TODO84：打板预警轮询节流——vendor 组件固定 setInterval(getData("latest"), 5e3)，
     *  把 getData 包装为按设置间隔（warnPollSec≥5）节流的版本：间隔内直接跳过真实请求。
     *  vendor 组件可能被 Vue 重渲染重建，主循环每 10 秒补包一次（幂等标志在组件实例上）。 */
    var lastWarnPollAt = 0;
    function ensureWarnPollThrottle() {
        var box = document.querySelector('.boardWran-box');
        var vm = box && box.__vue__;
        if (!vm || vm.__ztPollThrottled || typeof vm.getData !== 'function') return;
        vm.__ztPollThrottled = true;
        var orig = vm.getData;
        vm.getData = function (type, flag) {
            try {
                var gap = (getRefreshSettings().warnPollSec || 5) * 1000;
                var now = Date.now();
                if (now - lastWarnPollAt < gap - 200) return;   // 间隔未到：跳过本次轮询请求
                lastWarnPollAt = now;
            } catch (e) { /* 设置读取失败不节流，保持原行为 */ }
            return orig.call(this, type, flag);
        };
    }

    /** 主判定：满足三条件（页面可见 + 有未消费的数据变化 + 距上次刷新间隔达标）时消费并刷新。
     *  intervalSec=0 沿用页面各自默认节流；N>0 统一为最小 N 秒。
     *  由 10s 循环与 visibilitychange（切回可见立即补判）共同调用。 */
    function consumeSignalIfDue() {
        var settings = getRefreshSettings();
        if (!settings.refreshEnabled) return;
        if (!canAutoRefresh()) return;
        if (lastWarnChangeAt <= lastConsumedChangeAt) return; // 没有未消费的新变化：不刷新
        var minGap = settings.intervalSec > 0
            ? settings.intervalSec * 1000
            : (String(location.hash || '').indexOf('/limtupStrength') >= 0
                ? REFRESH_POOL_GAP : REFRESH_OTHER_GAP);
        if (lastWarnChangeAt - lastRefreshAt < minGap) return; // 变化开始计时的间隔未满足
        lastConsumedChangeAt = lastWarnChangeAt;
        lastRefreshAt = Date.now();
        triggerDataRefresh();
    }

    // 主循环：后台也持续检测预警变化（记录时间供可见后补判）；可见时按三条件消费刷新。
    // document.__ztDataRefresher 防重入（热更新/重复注入时只挂一个循环）。
    if (!document.__ztDataRefresher) {
        document.__ztDataRefresher = setInterval(function () {
            try {
                ensureWarnPollThrottle();
                checkWarnSignal();
                consumeSignalIfDue();
            } catch (e) { /* 刷新失败不影响主流程 */ }
        }, REFRESH_CHECK_MS);
        // 页面切回可见时立即补判一次（存在未消费变化且间隔已满足 → 补刷 1 次）
        if (typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', function () {
                try {
                    if (document.visibilityState === 'visible') {
                        checkWarnSignal();
                        consumeSignalIfDue();
                    }
                } catch (e) { /* 忽略 */ }
            });
        }
    }

    /** 拦截池接口响应：抓取 code→time_preview(9004)/change_rate + TODO53 全字段行缓存 */
    function capturePoolResponse(xhr) {
        try {
            var url = String(xhr.__ztUrl || '');
            // TODO67：题材分类接口响应缓存（原站不请求，自建面板主动拉取时也走此处）
            if (url.indexOf('board_group_data') >= 0) {
                var pd = JSON.parse(xhr.responseText);
                var parsed = parseBoardGroup(pd);
                if (parsed.groups.length) {
                    // v155：原因分类开启时题材响应只更新 raw，不覆盖当前显示的原因分组
                    boardGroupsRaw = parsed;
                    if (!state.reasonMode) {
                        // TODO89：limit_up_pool 无数据时不能按空池过滤，否则题材全被清空、无法降级展示
                        boardGroups = (!ztCodes || !ztCodes.length) ? parsed : filterBoardGroupsByPool(parsed, ztCodes);
                        boardVersion++;
                    }
                    scheduleZtClassifyRender();
                }
                return;
            }
            if (url.indexOf('/dataapi/limit_up/') < 0) return;
            var d = JSON.parse(xhr.responseText);
            var isZtPool = url.indexOf('/limit_up_pool') >= 0;
            // TODO67：交易日判定只认涨停池响应——其他池（昨日涨停/跌停/炸板等）日期不同，
            // 若共用日期重置会在后续响应到达时清空已加载的分类/涨停池数据（表现为几秒后变空）。
            // 响应 data.date 最可靠，URL date 兜底。
            if (isZtPool) {
                var md = /date=(\d{8})/.exec(url);
                var respDate = (d && d.data && String(d.data.date || '')) || '';
                var newDate = /^\d{8}$/.test(respDate) ? respDate : (md ? md[1] : '');
                if (newDate && newDate !== ztDate) {
                    ztDate = newDate;
                    ztCodes = [];
                    ztVersion++;
                    boardGroups = null;
                    boardVersion++;
                    boardFetchedDate = '';
                    fallbackDate = '';   // TODO89：换日后允许重新加载降级缓存
                    poolPagesKey = '';
                    ztPoolRows = Object.create(null);
                    poolPagesPending = 0;
                    scheduleZtClassifyRender();
                }
            }
            // TODO67：涨停池分页——接口 limit 最大 200；原站默认 15 条/页，
            // 检测到多页时用 limit=200 重新拉取全部数据（通常一次即可拿全），仅每交易日一次。
            if (isZtPool && d && d.data && d.data.page && !/[?&]limit=200/.test(url)
                    && poolPagesKey !== ztDate && typeof nativeFetch === 'function') {
                var pg = d.data.page;
                var oldPages = Number(pg.count) || 1;
                var lm = /[?&]limit=(\d+)/.exec(url);
                var oldLimit = Number(pg.limit || (lm && lm[1])) || 15;
                if (oldPages > 1 || oldLimit < 200) {
                    var newPages = Math.max(1, Math.ceil((oldPages * oldLimit) / 200));
                    poolPagesKey = ztDate;
                    poolPagesPending = newPages;
                    for (var pi = 1; pi <= newPages; pi++) {
                        (function (page) {
                            var pu = url;
                            if (/[?&]page=\d+/.test(pu)) pu = pu.replace(/([?&])page=\d+/, '$1page=' + page);
                            else pu += (pu.indexOf('?') >= 0 ? '&page=' + page : '?page=' + page);
                            if (/[?&]limit=\d+/.test(pu)) pu = pu.replace(/([?&])limit=\d+/, '$1limit=200');
                            else pu += '&limit=200';
                            nativeFetch.call(window, proxify(pu))
                                .then(function (r) { return r.json(); })
                                .then(function (js) {
                                    // 复用同一捕获逻辑回填 rowData/ztCodes（含 limit=200 不再递归）
                                    capturePoolResponse({ __ztUrl: pu, responseText: JSON.stringify(js) });
                                    ZtClassify.savePoolCache();
                                })
                                .catch(function () { poolPagesPending--; /* 单页失败静默 */ });
                        })(pi);
                    }
                }
            }
            // 池接口行数据在 data.info（实测 2026-11-30），兼容 data.list 兜底；
            // block_top 的 data 为板块数组（每个板块含 stock_list），展平后一并缓存
            var list = null;
            if (d && d.data) {
                if (Array.isArray(d.data)) {
                    // TODO55：block_top 板块数组整体缓存，供「汇总」视图渲染（成分股仍展平进 rowData）
                    if (url.indexOf('/block_top') >= 0) {
                        blockTopData = d.data.slice();
                        blockTopVersion++;
                        scheduleBestSummaryRender();
                    }
                    // TODO62：实时异动 change 接口整块缓存，自建预警容器直接消费，不依赖原站 Vue DOM
                    if (url.indexOf('/limit_up/change') >= 0) {
                        mergeWarningData(d.data);
                        scheduleWarningRender();
                    }
                    list = [];
                    for (var b = 0; b < d.data.length; b++) {
                        var sl = d.data[b] && d.data[b].stock_list;
                        if (Array.isArray(sl)) list = list.concat(sl);
                    }
                } else {
                    list = d.data.info || d.data.list || null;
                }
            }
            if (!Array.isArray(list)) return;
            var changed = false;
            var captured = false;
            var ztChanged = false;
            for (var i = 0; i < list.length; i++) {
                var row = list[i];
                var code = normCode(row && row.code);
                if (!code) continue;
                // TODO53：全字段缓存（code→row + 名称索引），供筛选谓词使用
                rowData[code] = row;
                if (row.name) rowNameIndex[String(row.name).trim()] = code;
                // TODO67：涨停池代码顺序表（排除冲刺/连板/炸板/跌停池）+ 全量行缓存源
                // v173：若新到的涨停池行残缺（如目标交易日为未来日的空壳响应），而内存已有
                // 完整行，保留完整行——避免分类页首末停/形态/开板次数/封单额列被清空。
                if (isZtPool) {
                    var oldPoolRow = ztPoolRows[code];
                    if (!isFullPoolRow(row) && isFullPoolRow(oldPoolRow)) {
                        rowData[code] = oldPoolRow;   // rowData 同步保持完整，避免筛选读到残缺行
                    } else {
                        ztPoolRows[code] = row;
                    }
                    if (ztCodes.indexOf(code) < 0) { ztCodes.push(code); ztChanged = true; }
                }
                captured = true;
                if (!Array.isArray(row.time_preview) || row.time_preview.length < 2) continue;
                poolPreview[code] = {
                    p: row.time_preview,
                    c: typeof row.change_rate === 'number' ? row.change_rate : 0
                };
                // 分类面板固定使用涨停池折线，避免同代码股票被炸板/连板池数据覆盖
                if (isZtPool) {
                    ztPoolPreview[code] = poolPreview[code];
                }
                changed = true;
            }
            if (changed) {
                poolDataVersion++;
                syncMiniStrips();
            }
            if (captured) scheduleFilterApply();
            // 只有 limit=200 的补拉响应才消耗 pending；原始 limit=15 响应不能提前把计数清零
            if (isZtPool) {
                if (/[?&]limit=200/.test(url) && poolPagesPending > 0) poolPagesPending--;
                ZtClassify.savePoolCache();
            }
            if (ztChanged) scheduleZtClassifyRender();
        } catch (e) { /* 非池接口或非 JSON 响应，忽略 */ }
    }

    /**
     * 生成缩小版分时 sparkline SVG
     * 数据口径：time_preview 为分钟涨幅%序列（0=昨收 0 轴，末值≈涨停/跌停幅度），
     * 因此直接以 0 为轴上下对称缩放，不需要昨收价换算
     * @param {number[]} preview 分钟涨幅%数组（9004 time_preview）
     * @param {number} change 当日涨跌幅%（取线色）
     */
    function miniPreviewSvg(preview, change) {
        if (!preview || preview.length < 2) return '';
        var max = 0;
        for (var i = 0; i < preview.length; i++) {
            var v = Math.abs(Number(preview[i]) || 0);
            if (v > max) max = v;
        }
        if (!max) max = 1;
        var W = 100, H = 44, half = H / 2 - 4;
        var pts = [];
        for (i = 0; i < preview.length; i++) {
            var x = (i / (preview.length - 1)) * W;
            var y = H / 2 - ((Number(preview[i]) || 0) / max) * half;
            pts.push(x.toFixed(1) + ',' + Math.max(1, Math.min(H - 1, y)).toFixed(1));
        }
        var color = change > 0 ? '#e93030' : change < 0 ? '#090' : '#323232';
        return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">'
            + '<line x1="0" y1="' + H / 2 + '" x2="' + W + '" y2="' + H / 2 + '" stroke="#e0e0e0" stroke-width="1" stroke-dasharray="3,3"/>'
            + '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linejoin="round"/>'
            + '</svg>';
    }

    /** 确保 tab-right 内存在常驻条（header 仅有标题，body 逐行渲染） */
    function ensureStrip(tabRight, isHeader) {
        var strip = tabRight.querySelector('.zt-mini-strip');
        if (!strip) {
            strip = document.createElement('div');
            strip.className = 'zt-mini-strip' + (isHeader ? ' zt-mini-strip-head' : '');
            strip.innerHTML = isHeader ? '<span>分时预览</span>' : '';
            tabRight.appendChild(strip);
        }
        return strip;
    }

    /** 分时预览延迟重绘：行高/容器宽度未就绪时下一帧补偿，避免刷新后停留不绘制 */
    var miniSyncTimer = 0;
    function scheduleMiniSync(delay) {
        if (miniSyncTimer) return;
        miniSyncTimer = setTimeout(function () {
            miniSyncTimer = 0;
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncMiniStrips);
            else syncMiniStrips();
            refreshSwiperLayout();
        }, delay || 0);
    }

    /** 同步常驻条内容：header 标题条 + body 逐行 sparkline（行数/代码/行高变化时重建） */
    function syncMiniStrips() {
        try {
            // 表头条
            var headerRights = document.querySelectorAll(
                '.stcokList-box .select-wrapper-top .tab-box .tab-right');
            Array.prototype.forEach.call(headerRights, function (tabRight) {
                ensureStrip(tabRight, true);
            });

            // 表体条：与 tab-left 行一一对应
            var bodyRights = document.querySelectorAll(
                '.stcokList-box .table-wrapper .tab-item .tab-right');
            var needLayoutSync = false;
            Array.prototype.forEach.call(bodyRights, function (tabRight) {
                var strip = ensureStrip(tabRight, false);
                var tabLeft = tabRight.parentElement && tabRight.parentElement.querySelector('.tab-left');
                var rows = tabLeft ? tabLeft.children : [];
                var sig = [];
                for (var i = 0; i < rows.length; i++) {
                    var codeEl = rows[i].querySelector('.tab-left-code');
                    if (!(rows[i].offsetHeight > 0)) needLayoutSync = true;
                    sig.push(normCode(codeEl && codeEl.textContent) + 'x' + rows[i].offsetHeight);
                }
                var s = sig.join('|') + '#' + poolDataVersion; // 行变化或数据版本变化都重建
                if (s === strip.__ztSig) return; // 行与数据均未变化，跳过重建
                strip.__ztSig = s;
                var html = '';
                for (i = 0; i < rows.length; i++) {
                    var codeEl2 = rows[i].querySelector('.tab-left-code');
                    var data = poolPreview[normCode(codeEl2 && codeEl2.textContent)];
                    html += '<div class="zt-mini-row" style="height:' + rows[i].offsetHeight + 'px">'
                        + miniPreviewSvg(data && data.p, data ? data.c : 0)
                        + '</div>';
                }
                strip.innerHTML = html;
            });
            // 行刚插入尚未完成布局时，下一帧补一次；否则 SVG 高度为 0，只有滚动触发 observer 才会出现
            if (needLayoutSync) scheduleMiniSync(80);
        } catch (e) {
            console.warn('涨停聚焦mini分时条同步失败:', e.message);
        }
    }

    /** 监听表体 swiper transform：滑回 slide 0（完整版分时打开）时 body 加 zt-fenshi-open */
    function watchFenshiOpen() {
        var wrappers = document.querySelectorAll(
            '.stcokList-box .table-wrapper .tab-item .tab-right .swiper-container > .swiper-wrapper');
        Array.prototype.forEach.call(wrappers, function (w) {
            if (w.__ztWatched) return;
            w.__ztWatched = true;
            var update = function () {
                var m = /translate3d\((-?[\d.]+)px/.exec(w.style.transform || '');
                var x = m ? Math.abs(parseFloat(m[1])) : -1;
                // x≈0 = slide 0（完整版分时）在视口内；-1 = transform 尚未写入，按打开处理避免闪条
                document.body.classList.toggle('zt-fenshi-open', x >= 0 && x < 10);
            };
            if (typeof MutationObserver !== 'undefined') {
                new MutationObserver(update).observe(w, { attributes: true, attributeFilter: ['style'] });
            }
            update();
        });
    }

    /** 宽度让位后通知 Swiper 重新测量；update 会残留旧 transform，需显式回到数据列 slide */
    function refreshSwiperLayout() {
        var containers = document.querySelectorAll(
            '.stcokList-box .swiper-container');
        Array.prototype.forEach.call(containers, function (swc) {
            try {
                if (!swc.swiper) return;
                if (typeof swc.swiper.update === 'function') swc.swiper.update();
                // 分时 slide 已隐藏；回到第 0 列即可让表头与行数据共享同一横向起点
                if (swc.swiper.activeIndex !== 0 && typeof swc.swiper.slideTo === 'function') {
                    swc.swiper.slideTo(0, 0, false);
                }
            } catch (e) { /* 实例未就绪时忽略，由 resize 兜底 */ }
        });
    }

    // ===== TODO80 手机端列表横滑诊断（v120）：定位"列表无法左右滑动" =====
    // 探针全集（一次加齐，禁止逐轮补日志）：
    //  ①触摸事件是否到达容器（touchstart/move/cancel——cancel=浏览器手势接管，铁证）
    //  ②swiper 实例状态（isLocked=列宽没溢出锁死 / allowTouchMove=false=实例禁滑）
    //  ③几何（容器宽 vs wrapper scrollWidth vs 各 slide 宽——列宽被压进视口则无事可滑）
    //  ④环境（maxTouchPoints / rem 基准 / 内页 documentElement 横向溢出）
    var SWIPE_DBG_LAST = 0;      // 状态摘要限频（独立于 dbg，避免被 sync 日志吞掉）
    var SWIPE_TOUCH_LAST = 0;    // 触摸事件日志限频
    var SWIPE_TOUCH_BOUND = false; // 触摸监听只绑一次的标记（按容器属性防重绑）

    /** 池列表两个 swiper 容器（表头/表体）＋短标签 */
    function getSwipeContainers() {
        return [
            ['HEAD', document.querySelector('.stcokList-box .select-wrapper-top .tab-box .tab-right .swiper-container')],
            ['BODY', document.querySelector('.stcokList-box .table-wrapper .tab-item .tab-right .swiper-container')]
        ];
    }

    /** 触摸事件监听（passive 只读不拦截）：观察事件是否到达容器、是否被浏览器 cancel；
     *  touchmove 时同步读取 wrapper 内联/计算 transform——内联变=swiper 在动被 CSS 压住，
     *  内联不变=swiper 压根没调 setTranslate */
    function bindSwipeTouchLog(tag, swc) {
        if (!swc || swc.__ztTouchLog) return;
        swc.__ztTouchLog = true;
        ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (evName) {
            swc.addEventListener(evName, function (ev) {
                var now = Date.now();
                if (now - SWIPE_TOUCH_LAST < 500) return; // 触摸日志独立限频 500ms
                SWIPE_TOUCH_LAST = now;
                var t = ev.touches && ev.touches[0];
                var tf = '';
                try {
                    var w = swc.querySelector('.swiper-wrapper');
                    tf = ' inl=' + String(w.style.transform || 'none').slice(0, 28)
                        + ' cmp=' + String(getComputedStyle(w).transform).slice(0, 28);
                } catch (e) { /* 忽略 */ }
                console.log('[ZT-SWIPE] ' + tag + ' ' + ev.type
                    + (t ? ' x=' + Math.round(t.clientX) + ' y=' + Math.round(t.clientY) : '')
                    + ' touches=' + (ev.touches ? ev.touches.length : -1) + tf);
            }, { passive: true });
        });
    }

    /** 手机端滑动状态摘要（sync 循环内 3 秒一次）＋ __ZT_SWIPE_DEBUG__ 全量导出 */
    // 注意：vue-awesome-swiper 不把实例挂到 DOM（el.swiper 不存在），实例状态只能经 Vue
    // 实例树（#app.__vue__ 递归 $children）取组件 data.swiper；同时以 DOM 探针
    // （swiper-container-initialized 类名 / wrapper transform）双通道交叉验证。
    function collectSwipeState() {
        var st = {
            touch: 'mtp=' + (navigator.maxTouchPoints || 0) + ' ots=' + ('ontouchstart' in window),
            rem: (function () { try { return getComputedStyle(document.documentElement).fontSize; } catch (e) { return '?'; } })(),
            docX: 'docSW=' + document.documentElement.scrollWidth + ' docCW=' + document.documentElement.clientWidth,
            docY: 'docSH=' + document.documentElement.scrollHeight + ' iw=' + window.innerWidth,
            vue: '', list: []
        };
        // Vue 实例树探针：根走 .stcokList-box.__vue__（与清单守卫同款、已被手机端验证可达），
        // #app.__vue__ 在此环境取不到（app=0），不再使用
        try {
            var boxEl = document.querySelector('.stcokList-box');
            var root = boxEl && boxEl.__vue__;
            var v = { box: !!boxEl, root: !!root, kids: 0, swInst: 0 };
            var insts = [];
            if (root) {
                (function walk(c) {
                    v.kids++;
                    if (c && c.swiper && c.swiper.el) { v.swInst++; insts.push(c.swiper); }
                    (c.$children || []).forEach(walk);
                })(root);
            }
            st.vue = 'box=' + (v.box ? 1 : 0) + ' root=' + (v.root ? 1 : 0)
                + ' kids=' + v.kids + ' swInst=' + v.swInst;
            // 实例级插桩：一次性拦截 setTranslate + 读取 touchEventsData 内部状态——
            // 直接分辨"swiper 没调用 setTranslate"还是"调了但 transform 被 CSS 压住"
            insts.forEach(function (sw) {
                if (!sw.__ztPatched) {
                    sw.__ztPatched = true;
                    var orig = sw.setTranslate;
                    sw.setTranslate = function (t) {
                        var now = Date.now();
                        if (!sw.__ztLastSet || now - sw.__ztLastSet > 500) {
                            console.log('[ZT-SWIPE] setTranslate(' + Math.round(t) + ')');
                            sw.__ztLastSet = now;
                        }
                        return orig.apply(this, arguments);
                    };
                }
                var td = sw.touchEventsData || {};
                var el = sw.el;
                var wrapEl = el.querySelector('.swiper-wrapper');
                var widths = [];
                if (wrapEl && wrapEl.children) {
                    for (var i = 0; i < wrapEl.children.length && i < 8; i++) {
                        widths.push(wrapEl.children[i].offsetWidth);
                    }
                }
                var p = sw.params || {};
                st.list.push((el.closest && el.closest('.select-wrapper-top')) ? 'HEAD' : 'BODY'
                    + ' lock=' + sw.isLocked + ' atm=' + sw.allowTouchMove + '/' + p.allowTouchMove
                    + ' itd[T=' + td.isTouched + ' M=' + td.isMoved + ' S=' + td.isScrolling
                    + ' sm=' + td.startMoving + '] tr=' + Math.round(sw.translate || 0)
                    + ' T=[' + Math.round(sw.minTranslate()) + ',' + Math.round(sw.maxTranslate()) + ']'
                    + ' ang=' + p.touchAngle + ' thr=' + p.threshold + ' nested=' + p.nested
                    + ' sim=' + p.simulateTouch + ' swH=' + (p.swipeHandler || 'none')
                    + ' cw=' + el.clientWidth + ' wSW=' + (wrapEl ? wrapEl.scrollWidth : -1)
                    + ' slides=[' + widths.join(',') + ']');
            });
        } catch (e) { st.vue += ' ERR:' + e.message; }
        // DOM 兜底探针：容器初始化类名 + transform（Vue 不可达时仍可判断）
        getSwipeContainers().forEach(function (pair) {
            var tag = pair[0], swc = pair[1];
            if (!swc) { st.list.push(tag + ' MISSING'); return; }
            bindSwipeTouchLog(tag, swc);
            var cls = String(swc.className || '');
            st.list.push(tag + ' DOM init=' + (cls.indexOf('swiper-container-initialized') > -1 ? 1 : 0)
                + ' horiz=' + (cls.indexOf('swiper-container-horizontal') > -1 ? 1 : 0));
        });
        // 底部尾部空隙探针：docSH 与 entance-box 底边的差值来源（竖向滚到底的大片空白）。
        // TAIL 已证实 entance-box 顶部有 fix-wrapper(95)/fix-fill(95)/checkbox(54) 占位，
        // 且 wrapper(2852) 与 stcokList(2636) 之间有 ~216px 差值——本层列出各自子元素点名
        try {
            var eb = document.querySelector('.entance-box');
            var lw = document.querySelector('.limtupStrength-wrapper');
            var sb = document.querySelector('.stcokList-box');
            var listKids = function (el, max) {
                var out = [];
                if (el && el.children) {
                    for (var ki = 0; ki < el.children.length && ki < max; ki++) {
                        var kc = el.children[ki];
                        var kcs = getComputedStyle(kc);
                        out.push(kc.tagName + '.' + String(kc.className).split(' ').slice(0, 2).join('.')
                            + ' h=' + kc.offsetHeight + ' ' + kcs.position + '/' + kcs.display);
                    }
                }
                return out.join(' | ');
            };
            var fl = document.querySelector('.fix-listTop');
            st.tail = 'wrapperKids=[' + listKids(lw, 6) + ']'
                + ' || listKids=[' + listKids(sb, 6) + ']'
                + ' || fixListTop=' + (fl ? 'h=' + fl.offsetHeight + ' ' + getComputedStyle(fl).display : 'ABSENT')
                + ' || fixTopPos=' + (function () {
                    var fw = document.querySelector('.fix-wrapper');
                    return fw ? getComputedStyle(fw).position : 'none';
                })();
        } catch (e) { st.tail = 'tail-err'; }
        return st;
    }

    function swipeDebug() {
        if (window.innerWidth > 768) return;
        var now = Date.now();
        if (now - SWIPE_DBG_LAST < 3000) return;
        SWIPE_DBG_LAST = now;
        var st = collectSwipeState();
        // 直接 console.log（独立限频），不与 sync 日志共用 dbg 1 秒限频器——否则永远被 sync 吞掉
        try { console.log('[ZT-DBG] SWIPE ' + st.touch + ' rem=' + st.rem + ' ' + st.docX + ' ' + st.docY
            + ' | ' + st.vue + ' | ' + st.list.join(' || ') + ' | TAIL ' + st.tail); } catch (e) { /* 忽略 */ }
    }

    // 控制台诊断入口（验证用）：随时取全量滑动状态
    window.__ZT_SWIPE_DEBUG__ = collectSwipeState;

    // ===== TODO53 筛选优化 =====
    // ①筛选弹层点击外部自动关闭 ②记住上次tab ③多条件筛选（最后涨停时间段/形态/板数/市值）持久化
    // ④连板天梯按板数浅色背景。全部为旁路定制：不改写原站 Vue 状态，筛选基于拦截到的接口行数据做 DOM 隐藏。

    var FILTERS_KEY = 'zt_focus_filters_v1';
    var LAST_TAB_KEY = 'zt_focus_last_tab';
    var ZT_ROUTES = ['/limtupStrength', '/bestTureye', '/linkBoardLadder'];

    /** 行字段缓存：code(6位) -> 原始行（涨停池/block_top 成分股）；rowNameIndex: 名称 -> code（风口 DOM 无 code，按名映射） */
    var rowData = Object.create(null);
    var rowNameIndex = Object.create(null);

    /** TODO55 最强风口板块级缓存：block_top 的 data 数组（板块含 name/change/limit_up_num/stock_list） */
    var blockTopData = [];
    var blockTopVersion = 0;

    /** TODO62 打板预警接口缓存：change 接口原始行数组（code/name/type/time，秒级时间戳） */
    var warningData = [];
    var warningVersion = 0;

    /** change 接口每次返回增量；追加合并去重，避免整卡被最新一条覆盖 */
    function mergeWarningData(incoming) {
        var seen = Object.create(null);
        function key(r) {
            return [r && r.code, r && r.type, r && r.time, r && r.name].join('|');
        }
        var merged = warningData.slice();
        for (var i = 0; i < warningData.length; i++) seen[key(warningData[i])] = true;
        for (var j = 0; j < incoming.length; j++) {
            var row = incoming[j];
            if (!row) continue;
            var k = key(row);
            if (seen[k]) continue;
            seen[k] = true;
            merged.push(row);
        }
        // 防御性限长：同一交易日实时异动最多保留 120 条，超出丢弃最早的
        if (merged.length > 120) merged = merged.slice(-120);
        warningData = merged;
        warningVersion++;
    }

    // ---------- TODO67 涨停分类数据缓存 ----------
    /** 涨停池行代码（按池接口返回顺序，排除其他池）；池URL切日时清空 */
    var ztCodes = [];
    var ztVersion = 0;
    /** 当前交易日 YYYYMMDD（取自池接口 date 参数；缺失回退北京今天） */
    var ztDate = '';
    /** board_group_data 解析结果 {groups:[{name,num,codes}], byCode:{code:[题材名]}}（已按池过滤，渲染用） */
    var boardGroups = null;
    /** TODO84：接口/缓存原始分组（未按池过滤）；池行变化时用它重过滤，避免重新请求接口 */
    var boardGroupsRaw = null;
    /** boardGroupsRaw 完成池过滤时的 ztVersion（池行变化才需要重过滤） */
    var boardFilteredVersion = -1;
    var boardVersion = 0;
    /** 已按 ztDate 拉取过的分类日期（避免重复请求） */
    var boardFetchedDate = '';
    /** TODO89：limit_up_pool 无数据时的降级缓存（复用 ZtTrack 日级缓存，不再重复拉 JSON） */
    var fallbackCache = null;
    var fallbackDate = '';
    /** 盘中按实时涨停池 reason_type 重建题材的版本号 */
    var intradayGroupVersion = -1;
    /** 已主动拉完涨停池全部分页的交易日（避免重复请求） */
    var poolPagesKey = '';
    /** 当前交易日涨停池全量行（分页汇总 + 本地缓存源） */
    var ztPoolRows = Object.create(null);
    /** 涨停池专属预览数据；其他池响应不允许覆盖，防止分类面板字段/折线被污染 */
    var ztPoolPreview = Object.create(null);
    var poolPagesPending = 0;

    /** 同花顺 rank 接口基址（TODO67：涨停题材分类 + 涨停简图） */
    var THS_RANK_BASE = 'https://ozone.10jqka.com.cn/open/api/draw_lots/v1/rank';

    /** 北京今天 YYYYMMDD（UTC+8 显式换算） */
    function bjToday() {
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        var p = function (n) { return String(n).padStart ? String(n).padStart(2, '0') : ('0' + n).slice(-2); };
        return '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
    }

    /**
     * 判断指定日期是否处于 A 股交易时段（北京时间 09:15-15:00，周末直接排除）。
     * TODO72：盘中不能复用涨停池/题材分类的本地缓存，否则会用昨日数据覆盖实时数据。
     */
    function isTradingSession(date, bjNow) {
        var d = new Date((bjNow ? bjNow.getTime() : Date.now()) + 8 * 3600 * 1000);
        var day = d.getUTCDay();
        if (day === 0 || day === 6) return false;
        var p = function (n) { return String(n).padStart ? String(n).padStart(2, '0') : ('0' + n).slice(-2); };
        var today = '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
        if (String(date || '') !== today) return false;
        var minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
        return minutes >= 9 * 60 + 15 && minutes < 15 * 60;
    }

    /** 涨停题材分类列表 URL（date=YYYYMMDD） */
    function classifyUrl(date) {
        return THS_RANK_BASE + '/board_group_data?date=' + String(date || '').replace(/-/g, '');
    }

    /** 当日涨停完整分类简图 URL（仅生成链接，浏览器新开页展示） */
    function summaryImageUrl(date) {
        return THS_RANK_BASE + '/summary_image?date=' + String(date || '').replace(/-/g, '');
    }

    /**
     * 解析 board_group_data 响应（纯函数，供单测）
     * @returns {{groups:Array, byCode:Object}} groups: [{name,num,codes}]；byCode: 代码→[题材名]
     */
    function parseBoardGroup(resp) {
        var groups = [];
        var byCode = Object.create(null);
        // TODO89：逐股元信息（rise=最新涨幅 / boardName=最高板 / name=接口股票名），
        // limit_up_pool 无数据时用它做降级展示，不改变 groups/byCode 既有结构
        var meta = Object.create(null);
        var list = (resp && resp.status_code === 0 && resp.data && Array.isArray(resp.data.tab_list))
            ? resp.data.tab_list : [];
        for (var i = 0; i < list.length; i++) {
            var tab = list[i] || {};
            var name = String(tab.tab_name || '').trim();
            if (!name) continue;
            var codes = [];
            var boards = Array.isArray(tab.board_list) ? tab.board_list : [];
            for (var j = 0; j < boards.length; j++) {
                var boardName = String((boards[j] && boards[j].board_name) || '').trim();
                var stocks = (boards[j] && Array.isArray(boards[j].tab_data)) ? boards[j].tab_data : [];
                for (var k = 0; k < stocks.length; k++) {
                    var item = stocks[k] || {};
                    var code = normCode(item.stock_code || item.ths_code);
                    if (!code) continue;
                    if (codes.indexOf(code) < 0) codes.push(code);
                    var arr = byCode[code] || (byCode[code] = []);
                    if (arr.indexOf(name) < 0) arr.push(name);
                    if (!meta[code]) {
                        meta[code] = {
                            name: String(item.stock_name || ''), rise: item.rise,
                            boardName: boardName, boardNum: boards[j].board_num
                        };
                    }
                }
            }
            var num = Number(tab.stock_num);
            groups.push({ name: name, num: isFinite(num) && num > 0 ? num : codes.length, codes: codes });
        }
        return { groups: groups, byCode: byCode, meta: meta };
    }

    /**
     * 盘中实时题材分组：直接以当前涨停池行的 reason_type 分组，不读 board_group_data 缓存。
     * 结构保持与 parseBoardGroup 一致，便于左右表复用同一套渲染逻辑。
     */
    function buildGroupsFromPoolRows() {
        var groups = [];
        var byCode = Object.create(null);
        var byName = Object.create(null);
        for (var i = 0; i < ztCodes.length; i++) {
            var code = ztCodes[i];
            var row = ztPoolRows[code] || rowData[code];
            if (!row) continue;
            var reasons = String(reasonText(row) || '').split('+')
                .map(function (s) { return String(s || '').trim(); })
                .filter(function (s) { return !!s; });
            if (!reasons.length) reasons = ['其他'];
            var arr = byCode[code] || (byCode[code] = []);
            for (var j = 0; j < reasons.length; j++) {
                var name = reasons[j];
                var g = byName[name];
                if (!g) {
                    g = byName[name] = { name: name, num: 0, codes: [] };
                    groups.push(g);
                }
                if (g.codes.indexOf(code) < 0) {
                    g.codes.push(code);
                    g.num++;
                }
                if (arr.indexOf(name) < 0) arr.push(name);
            }
        }
        groups.sort(function (a, b) { return b.num - a.num; });
        return { groups: groups, byCode: byCode };
    }

    /**
     * 按题材取右侧表格展示的代码列表（纯函数，供单测）
     * @param {string} theme '__all__'=全部（返回涨停池代码）；否则返回该题材的代码
     */
    function pickCodes(groups, ztCodeList, theme) {
        if (theme === '__all__') {
            if ((ztCodeList || []).length) return ztCodeList.slice();
            // TODO89：limit_up_pool 无数据时「全部」取题材分类代码全集（按题材顺序去重），
            // 供降级展示使用，正常日期行为不变
            var all = [];
            for (var j = 0; j < (groups || []).length; j++) {
                var cs = groups[j].codes || [];
                for (var c = 0; c < cs.length; c++) {
                    if (all.indexOf(cs[c]) < 0) all.push(cs[c]);
                }
            }
            return all;
        }
        for (var i = 0; i < (groups || []).length; i++) {
            if (groups[i].name === theme) return groups[i].codes.slice();
        }
        return [];
    }

    /**
     * TODO84：board_group_data 分组按当前涨停池过滤（纯函数，供单测）。
     * 接口返回的是分类生成日（当日16点前=上一交易日）的涨停股分类；规则：
     * - 分类里的股票仍在当前涨停池 → 分类有效，保留
     * - 分类里的股票已不在当前涨停池 → 忽略（从组中剔除；组空则整组剔除）
     * - 当前池新涨停但不在任何分类 → 不归入任何题材组，仅出现在「全部」
     * @param {{groups:Array,byCode:Object}} parsed parseBoardGroup/buildGroupsFromPoolRows 结果
     * @param {string[]} poolCodes 当前涨停池代码表
     */
    function filterBoardGroupsByPool(parsed, poolCodes) {
        var pool = Object.create(null);
        for (var i = 0; i < (poolCodes || []).length; i++) pool[poolCodes[i]] = 1;
        var groups = [];
        var byCode = Object.create(null);
        for (var j = 0; j < ((parsed && parsed.groups) || []).length; j++) {
            var g = parsed.groups[j];
            var codes = [];
            for (var k = 0; k < (g.codes || []).length; k++) {
                var c = g.codes[k];
                if (pool[c]) {
                    codes.push(c);
                    if (!byCode[c]) byCode[c] = [];
                    if (byCode[c].indexOf(g.name) < 0) byCode[c].push(g.name);
                }
            }
            if (codes.length) groups.push({ name: g.name, num: codes.length, codes: codes });
        }
        return { groups: groups, byCode: byCode };
    }

    /** localStorage 安全读写（隐私模式/独立域下禁用时静默降级） */
    function lsGet(key) {
        try { return window.localStorage.getItem(key) || ''; } catch (e) { return ''; }
    }
    function lsSet(key, val) {
        try { window.localStorage.setItem(key, val); } catch (e) { /* 忽略 */ }
    }

    // ---------- ② 记住上次 tab（路由式：/limtupStrength /bestTureye /linkBoardLadder） ----------
    /** 读取当前 hash 中的已知路由；无则空串 */
    function currentRoute() {
        var h = String(location.hash || '');
        for (var i = 0; i < ZT_ROUTES.length; i++) {
            if (h.indexOf(ZT_ROUTES[i]) >= 0) return ZT_ROUTES[i];
        }
        return '';
    }
    /** 载入时无已知路由且有记忆 → replace 恢复（不留历史）；hashchange 时保存。需在原站路由启动前执行 */
    function initTabMemory() {
        var r = currentRoute();
        if (r) {
            lsSet(LAST_TAB_KEY, r);
        } else {
            var last = lsGet(LAST_TAB_KEY);
            if (ZT_ROUTES.indexOf(last) >= 0 && typeof location.replace === 'function') {
                location.replace(location.pathname + location.search + '#' + last);
            }
        }
        if (typeof window.addEventListener === 'function') {
            window.addEventListener('hashchange', function () {
                var r2 = currentRoute();
                if (r2) lsSet(LAST_TAB_KEY, r2);
                // TODO90：顶层“连板天梯”路由直接切到自建页面（不再展示 vendor 原站天梯）
                if (!window.__ZT_LADDER__) return;
                if (r2 === '/linkBoardLadder') window.__ZT_LADDER__.activateRoute();
                else window.__ZT_LADDER__.deactivateRoute();
            });
        }
        // vendor 路由可能用 history.replaceState 改 hash 且不触发 hashchange，低频轮询兜底
        if (typeof window.setInterval === 'function') {
            window.setInterval(function () {
                if (!window.__ZT_LADDER__) return;
                var r3 = currentRoute();
                if (r3 === '/linkBoardLadder') window.__ZT_LADDER__.activateRoute();
                else window.__ZT_LADDER__.deactivateRoute();
            }, 400);
        }
    }
    initTabMemory();

    // ---------- 多条件筛选 ----------
    function emptyFilters() {
        return { timeStart: '', timeEnd: '', types: [], lbMin: '', lbMax: '', mvMin: '', mvMax: '' };
    }
    var filterPrefs = (function () {
        try {
            var p = JSON.parse(lsGet(FILTERS_KEY) || '{}') || {};
            var base = emptyFilters();
            for (var k in base) {
                if (p[k] !== undefined && p[k] !== null) base[k] = p[k];
            }
            if (!Array.isArray(base.types)) base.types = [];
            return base;
        } catch (e) { return emptyFilters(); }
    })();
    function saveFilterPrefs() { lsSet(FILTERS_KEY, JSON.stringify(filterPrefs)); }

    /** 表单数值：空/非法 → null */
    function numVal(v) {
        if (v === '' || v === null || v === undefined) return null;
        var n = Number(v);
        return isFinite(n) ? n : null;
    }

    /** HH:mm → 分钟数；非法返回 null */
    function hmToMin(s) {
        var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(s || '').trim());
        if (!m) return null;
        var v = (+m[1]) * 60 + (+m[2]);
        return (v >= 0 && v < 1440) ? v : null;
    }

    /** 秒级时间戳 → 北京时间 HH:mm（UTC+8 显式换算，不依赖浏览器时区，与 fupan_realtime.fmtTime 同口径） */
    function tsToHHmm(sec) {
        var n = Number(sec);
        if (!(n > 0)) return '';
        var d = new Date(n * 1000 + 8 * 3600 * 1000);
        return isNaN(d.getTime()) ? '' : d.toISOString().slice(11, 16);
    }

    /** 解码板数：真实数据 high_days 是中文串（"首板"/"3天3板"），数字编码在 high_days_value
     *  （板数=值>>16：65537→首板1板、196611→3天3板3板）；兼容数字型 high_days 与 continue_num。 */
    function decodeLb(row) {
        if (!row) return null;
        var hv = Number(row.high_days_value);
        if (isFinite(hv) && hv > 0) return Math.floor(hv / 65536);
        var hd = Number(row.high_days);
        if (isFinite(hd) && hd > 0) return Math.floor(hd / 65536);
        var cn = Number(row.continue_num);
        return cn > 0 ? cn : null;
    }

    /**
     * 筛选谓词：启用的条件全部满足才返回 true。
     * 行字段缺失 → 该条件忽略（TODO53：接口没返回的就忽略筛选条件）；无数据行 → 保守显示。
     */
    function matchRow(row, p) {
        if (!row) return true;
        var t1 = hmToMin(p.timeStart), t2 = hmToMin(p.timeEnd);
        if (t1 !== null || t2 !== null) {
            var tm = hmToMin(tsToHHmm(row.last_limit_up_time));
            if (tm !== null) {
                if (t1 !== null && tm < t1) return false;
                if (t2 !== null && tm > t2) return false;
            }
        }
        if (Array.isArray(p.types) && p.types.length) {
            var ty = String(row.limit_up_type || '').trim();
            if (ty && p.types.indexOf(ty) < 0) return false;
        }
        var l1 = numVal(p.lbMin), l2 = numVal(p.lbMax);
        if (l1 !== null || l2 !== null) {
            var lb = decodeLb(row);
            if (lb !== null) {
                if (l1 !== null && lb < l1) return false;
                if (l2 !== null && lb > l2) return false;
            }
        }
        var m1 = numVal(p.mvMin), m2 = numVal(p.mvMax);
        if (m1 !== null || m2 !== null) {
            var v = Number(row.currency_value);
            if (isFinite(v) && v > 0) {
                var yi = v >= 1e6 ? v / 1e8 : v; // 元→亿；已为亿口径则原值
                if (m1 !== null && yi < m1) return false;
                if (m2 !== null && yi > m2) return false;
            }
        }
        return true;
    }

    /** 是否有任一启用的筛选条件 */
    function filtersActive() {
        var p = filterPrefs;
        return hmToMin(p.timeStart) !== null || hmToMin(p.timeEnd) !== null
            || (Array.isArray(p.types) && p.types.length > 0)
            || numVal(p.lbMin) !== null || numVal(p.lbMax) !== null
            || numVal(p.mvMin) !== null || numVal(p.mvMax) !== null;
    }

    /** 筛选应用调度（防抖：拦截数据后到与输入变化共用） */
    var filterApplyTimer = 0;
    function scheduleFilterApply() {
        if (filterApplyTimer) return;
        filterApplyTimer = setTimeout(function () {
            filterApplyTimer = 0;
            applyFilters();
        }, 120);
    }

    /**
     * 应用筛选（DOM 隐藏，不改原站数据流）：
     * 涨停强度 = tab-left 行与各列 swiper-table 同索引行一起隐藏；最强风口 = .list-item 按 name 映射隐藏；
     * 连板天梯不筛（无个股表）。
     */
    function applyFilters() {
        try {
            var active = filtersActive();
            // 涨停强度表
            var items = document.querySelectorAll('.stcokList-box .table-wrapper .tab-item');
            Array.prototype.forEach.call(items, function (item) {
                var tabLeft = item.querySelector('.tab-left');
                if (!tabLeft) return;
                var wrap = item.querySelector('.tab-right .swiper-container > .swiper-wrapper');
                var cols = [];
                if (wrap) {
                    // 收集全部 slide 列：除 swiper-table 外还有 swiper-table-big（时间大字列）、
                    // swiper-table-toBig（封板率）、swiper-fenshi（分时预览），行数一致需统一同步隐藏，
                    // 只匹配 swiper-table 会造成左右行错位（2026-12-01 修复）
                    Array.prototype.forEach.call(wrap.children, function (ch) {
                        if (ch.children && ch.children.length) cols.push(ch);
                    });
                }
                var rows = tabLeft.children;
                for (var i = 0; i < rows.length; i++) {
                    var codeEl = rows[i].querySelector('.tab-left-code');
                    var code = normCode(codeEl && codeEl.textContent);
                    var show = !active || matchRow(code ? rowData[code] : null, filterPrefs);
                    var disp = show ? '' : 'none';
                    if (rows[i].style.display !== disp) rows[i].style.display = disp;
                    for (var j = 0; j < cols.length; j++) {
                        var cell = cols[j].children[i];
                        if (cell && cell.style.display !== disp) cell.style.display = disp;
                    }
                }
            });
            // 最强风口成分股（.stock-list 在天梯 chunk 中也存在，需排除 .board-ladder 内的）
            Array.prototype.forEach.call(document.querySelectorAll('.stock-list'), function (listEl) {
                var p = listEl, isLadder = false;
                while (p) {
                    if (p.classList && p.classList.contains('board-ladder')) { isLadder = true; break; }
                    p = p.parentElement;
                }
                if (isLadder) return;
                var shown = 0;
                Array.prototype.forEach.call(listEl.children, function (it) {
                    if (!it.classList || !it.classList.contains('list-item')) return;
                    var nameEl = it.querySelector('span');
                    var name = String((nameEl && nameEl.textContent) || '').trim();
                    var code = rowNameIndex[name];
                    var show = !active || matchRow(code ? rowData[code] : null, filterPrefs);
                    it.style.display = show ? '' : 'none';
                    if (show) shown++;
                });
                listEl.style.display = (active && !shown) ? 'none' : '';
            });
        } catch (e) {
            console.warn('涨停聚焦筛选应用失败:', e.message);
        }
    }

    // ---------- ④ 连板天梯按板数浅色背景（整行拉通） ----------
    /** 读 .ladder-count 文本"N板"，N≥2 时把 data-zt-h 写到整行容器 .ladder-wrapper，
     *  让左侧板数与右侧股票列表共用同一背景色 */
    function applyLadderColors() {
        Array.prototype.forEach.call(document.querySelectorAll('.board-ladder .count-ladder'), function (group) {
            var cnt = group.querySelector('.ladder-count');
            var m = /(\d+)\s*板/.exec(String((cnt && cnt.textContent) || ''));
            var n = m ? Number(m[1]) : 0;
            var row = group.parentElement;
            if (!row || !row.classList.contains('ladder-wrapper')) return;
            if (n >= 2) {
                if (row.getAttribute('data-zt-h') !== String(n)) row.setAttribute('data-zt-h', String(n));
            } else if (row.hasAttribute('data-zt-h')) {
                row.removeAttribute('data-zt-h');
            }
        });
    }

    /**
     * 连板天梯涨停原因开关（默认开启）：
     * - 股票代码来自天梯 Vue 数据 code_list，不靠名称模糊匹配；
     * - 接口 reason_type 优先，空值由 LatestZTReason 共用缓存兜底；
     * - 开关状态持久化，DOM 重建后由 MutationObserver 幂等重放。
     */
    var LADDER_REASON_KEY = 'zt_ladder_reason_v1';
    var LadderReason = (function () {
        // MutationObserver 观察 childList；本模块写 DOM 时必须防重入，否则会形成死循环
        var applying = false;

        /** 读取开关状态；无历史值时默认开启 */
        function enabled() {
            try {
                var v = localStorage.getItem(LADDER_REASON_KEY);
                return v === null || v === '1';
            } catch (e) { return true; }
        }

        /** 保存开关状态并立即重放天梯名称 */
        function setEnabled(on) {
            try { localStorage.setItem(LADDER_REASON_KEY, on ? '1' : '0'); } catch (e) { /* 存储失败仅影响持久化 */ }
            apply();
        }

        /** 幂等注入/更新开关按钮 */
        function ensureToggle(box) {
            var btn = box.querySelector('.zt-ladder-reason-toggle');
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'zt-ladder-reason-toggle';
                btn.addEventListener('click', function () { setEnabled(!enabled()); });
                box.insertBefore(btn, box.firstChild);
            }
            var on = enabled();
            var text = '涨停原因：' + (on ? '开' : '关');
            if (btn.textContent !== text) btn.textContent = text;
            if (on) btn.classList.remove('off');
            else btn.classList.add('off');
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            return btn;
        }

        /** 只保留股票原始名称，避免叠加历史原因后缀（原因已拆成独立 span） */
        function rawName(span) {
            if (!span.dataset.ztRawName) {
                var clone = span.cloneNode(true);
                var reason = clone.querySelector('.zt-ladder-reason');
                if (reason && reason.parentNode) reason.parentNode.removeChild(reason);
                span.dataset.ztRawName = String(clone.textContent || '')
                    .replace(/\s*（(?:[^）]+)）\s*$/, '').trim();
            }
            return span.dataset.ztRawName;
        }

        /**
         * 把原因文本写到天梯股票名后面：名称（原因）。
         * 取不到代码/原因时只显示原始名称，不影响原有展示。
         */
        function apply() {
            if (applying) return;
            applying = true;
            try {
                var box = document.querySelector('.board-ladder');
                if (!box) return;
                ensureToggle(box);
                var vm = box.__vue__;
                var data = vm && vm['$data'];
                var groups = Array.prototype.slice.call(box.querySelectorAll('.ladder-wrapper'));
                var on = enabled();
                groups.forEach(function (group, gi) {
                    var dg = data && data.list && data.list[gi];
                    var items = group.querySelectorAll('.stock-list .item-wrapper > span');
                    Array.prototype.forEach.call(items, function (span, ii) {
                        var name = rawName(span);
                        if (!name) return;
                        var item = dg && dg.code_list && dg.code_list[ii];
                        var code = (item && normCode(item.code)) || rowNameIndex[name] || '';
                        var reason = '';
                        if (code && on) {
                            reason = reasonText({
                                code: code,
                                reason_type: rowData[code] && rowData[code].reason_type
                            });
                        }
                        var reasonEl = span.querySelector('.zt-ladder-reason');
                        if (on && reason) {
                            // 股票名作为文本节点，原因作为独立 span，便于分别设置蓝/灰颜色
                            var nameNode = span.firstChild && span.firstChild.nodeType === 3
                                ? span.firstChild : document.createTextNode('');
                            if (nameNode.parentNode !== span) span.insertBefore(nameNode, span.firstChild);
                            if (nameNode.nodeValue !== name) nameNode.nodeValue = name;
                            if (!reasonEl) {
                                reasonEl = document.createElement('span');
                                reasonEl.className = 'zt-ladder-reason';
                                span.appendChild(reasonEl);
                            }
                            var reasonTextValue = '（' + reason + '）';
                            if (reasonEl.textContent !== reasonTextValue) reasonEl.textContent = reasonTextValue;
                        } else {
                            if (reasonEl && reasonEl.parentNode) reasonEl.parentNode.removeChild(reasonEl);
                            if (span.textContent !== name) span.textContent = name;
                        }
                    });

                });
            } finally {
                applying = false;
            }
        }

        return { enabled: enabled, setEnabled: setEnabled, apply: apply };
    })();

    // 共用原因缓存异步到达后重放一次，保证首屏 HTTP 慢时也能补上原因
    if (typeof LatestZTReason !== 'undefined' && typeof LatestZTReason.ready === 'function') {
        LatestZTReason.ready().then(function () { LadderReason.apply(); });
    }

    // ---------- TODO55 最强风口：详细/汇总子 tab ----------
    /**
     * 最强风口汇总模块：把原站内容整体视为「详细」，旁路新增「汇总」视图。
     * 只在内容容器旁注入 tab 栏与汇总面板，通过容器切换显示，不改写原站 vendor。
     * 数据源为 capturePoolResponse 缓存的 block_top 板块数组。
     */
    var BestWindSummary = (function () {
        var MODE_KEY = 'zt_best_wind_mode';
        var DEDUP_LEVELS_KEY = 'zt_best_dedup_levels';
        var DEDUP_ON_KEY = 'zt_best_dedup_on';
        var state = {
            body: null, panel: null, tabBar: null,
            mode: lsGet(MODE_KEY) === 'summary' ? 'summary' : 'detail',
            sortKey: 'change', sortDesc: true, sig: ''
        };
        /** 概念去重级别缓存：概念名 -> 0-1000；默认 0 不写入 localStorage */
        var dedupLevels = loadDedupLevels();
        /** 概念去重开关，默认开启 */
        var dedupOn = lsGet(DEDUP_ON_KEY) !== '0';
        /** 去重配置变更计数：纳入渲染签名，确保输入/开关后立即重渲染 */
        var dedupVersion = 0;

        /** HTML 转义：概念名/股票名含特殊字符时避免破坏注入结构 */
        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        /** 读取本地缓存的概念去重级别；非法 JSON 静默降级为空对象 */
        function loadDedupLevels() {
            try {
                var o = JSON.parse(lsGet(DEDUP_LEVELS_KEY) || '{}') || {};
                return (o && typeof o === 'object') ? o : {};
            } catch (e) { return {}; }
        }

        /** 取概念去重级别（非法/缺失按默认 0）；上限 1000 */
        function getDedupLevel(name) {
            var v = Number(dedupLevels[String(name || '')]);
            return isFinite(v) && v > 0 ? Math.min(1000, Math.floor(v)) : 0;
        }

        /** 设置概念去重级别并持久化；0 为默认值，直接从缓存删除不存储 */
        function setDedupLevel(name, v) {
            var n = Number(v);
            n = isFinite(n) ? Math.max(0, Math.min(1000, Math.floor(n))) : 0;
            var key = String(name || '');
            if (!key) return 0;
            if (n === 0) delete dedupLevels[key];
            else dedupLevels[key] = n;
            lsSet(DEDUP_LEVELS_KEY, JSON.stringify(dedupLevels));
            dedupVersion++;
            return n;
        }

        /** 开关概念去重并持久化（默认开启，仅关闭值 '0' 写入本地） */
        function setDedupOn(on) {
            dedupOn = !!on;
            lsSet(DEDUP_ON_KEY, dedupOn ? '1' : '0');
            dedupVersion++;
        }

        /**
         * 概念去重：按「级别降序 > 当前列表排序字段（及方向） > 另一数值字段降序 > 名称」确定处理顺序，
         * 低级别概念剔除已在高级别概念出现过的股票（按 code，缺失回退名称）。
         * TODO58：排序字段跟随 state.sortKey/sortDesc，故按涨停数排序时优先按涨停数去重。
         * @param {Array} blocks 原始板块数组
         * @returns {Array} 股票列表已裁剪的新数组，原数组与原始股票对象不改
         */
        function applyDedup(blocks) {
            var list = (blocks || []).slice();
            if (!dedupOn) return list;
            var k = state.sortKey, dir = state.sortDesc ? -1 : 1;
            var alt = k === 'change' ? 'limit_up_num' : 'change';
            var order = list.slice().sort(function (a, b) {
                // 去重级别始终降序：级别越高越先保留股票
                var la = getDedupLevel(a && a.name), lb = getDedupLevel(b && b.name);
                if (la !== lb) return lb - la;
                // 同级别跟随当前列表排序字段与方向（TODO58）
                if (k === 'name') {
                    var nr = String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'zh-CN') * dir;
                    if (nr) return nr;
                } else {
                    var av = Number(a && a[k]) || 0, bv = Number(b && b[k]) || 0;
                    if (av !== bv) return (av - bv) * dir;
                }
                // 兜底：另一数值字段固定降序，再按名称
                var ax = Number(a && a[alt]) || 0, bx = Number(b && b[alt]) || 0;
                if (ax !== bx) return bx - ax;
                return String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'zh-CN');
            });
            var seen = Object.create(null);
            var keptByName = Object.create(null);
            for (var i = 0; i < order.length; i++) {
                var b = order[i] || {};
                var kept = [];
                var stocks = b.stock_list || [];
                for (var j = 0; j < stocks.length; j++) {
                    var s = stocks[j] || {};
                    var key = normCode(s.code) || ('N:' + String(s.name || ''));
                    if (seen[key]) continue;
                    seen[key] = 1;
                    kept.push(s);
                }
                keptByName[String(b.name || '')] = kept;
            }
            return list.map(function (b) {
                var nb = {};
                for (var k in b) nb[k] = b[k];
                nb.stock_list = keptByName[String(b.name || '')] || [];
                return nb;
            });
        }

        /** 股票最终涨停时间（秒级时间戳字符串），无效值排末尾（升序时最后展示） */
        function lastTime(stock) {
            var n = Number(stock && stock.last_limit_up_time);
            return isFinite(n) && n > 0 ? n : Number.MAX_VALUE;
        }

        /** 股票板数备注：>1板用接口 high（如「4天3板」），缺失时回退「N连板」 */
        function boardTag(stock) {
            var lb = decodeLb(stock);
            if (!(lb > 1)) return '';
            var h = String((stock && stock.high) || '').trim();
            if (h && h !== '首板') return '（' + h + '）';
            return '（' + lb + '连板）';
        }

        /**
         * 板块排序：概念名字典序，涨幅/涨停数按数值序。
         * @param {Array} blocks 板块数组
         * @param {string} key 排序字段 name|change|limit_up_num，省略用当前状态
         * @param {boolean} desc 是否降序，省略用当前状态
         */
        function sortBlocks(blocks, key, desc) {
            var k = key || state.sortKey;
            var dir = (desc === undefined ? state.sortDesc : desc) ? -1 : 1;
            return (blocks || []).slice().sort(function (a, b) {
                if (k === 'name') {
                    return String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'zh-CN') * dir;
                }
                var av = Number(a && a[k]) || 0, bv = Number(b && b[k]) || 0;
                return (av - bv) * dir;
            });
        }

        /** 板块涨幅文本：正数带 + 号，保留两位小数 */
        function changeText(v) {
            var n = Number(v) || 0;
            return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
        }

        /** 秒级时间戳 → 北京时间 HH:mm:ss（UTC+8 显式换算，不依赖浏览器时区） */
        function tsToHMS(sec) {
            var n = Number(sec);
            if (!(n > 0)) return '—';
            var d = new Date(n * 1000 + 8 * 3600 * 1000);
            return isNaN(d.getTime()) ? '—' : d.toISOString().slice(11, 19);
        }

        /** 股票 hover tip 文本：涨停原因 + 首次/最终涨停时间 */
        function tipText(s) {
            var reason = reasonText(s);
            return '涨停原因：' + (reason || '—')
                + '\n首次涨停：' + tsToHMS(s && s.first_limit_up_time)
                + '\n最终涨停：' + tsToHMS(s && s.last_limit_up_time);
        }

        /** 表头排序图标：仅当前排序列显示高亮箭头 */
        function sortIcon(key) {
            if (state.sortKey !== key) return '<span class="zt-sort-ico"></span>';
            return '<span class="zt-sort-ico ' + (state.sortDesc ? 'down' : 'up') + ' active"></span>';
        }

        /** 生成汇总列表 HTML：表头 + 每板块一行（概念/涨幅/涨停数/去重优先级/股票列表） */
        function renderHtml() {
            var blocks = sortBlocks(applyDedup(blockTopData));
            var html = '<div class="zt-sum-head">'
                + '<div class="zt-sum-cell zt-sum-name" data-sort="name">概念' + sortIcon('name') + '</div>'
                + '<div class="zt-sum-cell zt-sum-change" data-sort="change">概念涨幅' + sortIcon('change') + '</div>'
                + '<div class="zt-sum-cell zt-sum-num" data-sort="limit_up_num">涨停数' + sortIcon('limit_up_num') + '</div>'
                + '<div class="zt-sum-cell zt-sum-dedup">概念去重<span class="zt-dedup-switch' + (dedupOn ? ' on' : '') + '" data-dedup-switch="1"><i></i></span></div>'
                + '<div class="zt-sum-cell zt-sum-stocks">股票列表</div>'
                + '</div>';
            for (var i = 0; i < blocks.length; i++) {
                var b = blocks[i] || {};
                var stocks = ((b.stock_list || []).slice()).sort(function (x, y) {
                    return lastTime(x) - lastTime(y);
                });
                var names = '';
                for (var j = 0; j < stocks.length; j++) {
                    var s = stocks[j] || {};
                    var tag = boardTag(s);
                    var tip = esc(tipText(s)).replace(/\n/g, '&#10;');
                    names += (j ? '、' : '') + '<span class="zt-sum-stock" data-tip="' + tip + '">' + esc(s.name) + '</span>'
                        + (tag ? '<span class="zt-sum-tag">' + esc(tag) + '</span>' : '');
                }
                if (!names) names = '<span class="zt-sum-none">—</span>';
                var ch = Number(b.change) || 0;
                var bname = String(b.name || '');
                html += '<div class="zt-sum-row">'
                    + '<div class="zt-sum-cell zt-sum-name">' + esc(b.name) + '</div>'
                    + '<div class="zt-sum-cell zt-sum-change ' + (ch > 0 ? 'up' : ch < 0 ? 'down' : '') + '">' + changeText(b.change) + '</div>'
                    + '<div class="zt-sum-cell zt-sum-num">' + (Number(b.limit_up_num) || 0) + '</div>'
                    + '<div class="zt-sum-cell zt-sum-dedup"><input class="zt-dedup-input" type="number" min="0" max="1000" step="1" value="' + getDedupLevel(bname) + '" data-name="' + esc(bname) + '" aria-label="概念去重优先级"></div>'
                    + '<div class="zt-sum-cell zt-sum-stocks">' + names + '</div>'
                    + '</div>';
            }
            if (!blocks.length) html += '<div class="zt-sum-empty">暂无最强风口数据</div>';
            html += '<div class="zt-sum-foot">未标注连板的一律为首板</div>';
            return html;
        }

        /** 从事件目标向上找带指定属性的元素（避免依赖 closest 的旧 WebView 兼容） */
        function closestAttr(target, limit, attr) {
            var t = target;
            while (t && t !== limit && !(t.getAttribute && t.getAttribute(attr))) t = t.parentElement;
            return (t && t !== limit) ? t : null;
        }

        /** 从事件目标向上找带指定 class 的元素 */
        function closestClass(target, cls) {
            var t = target;
            while (t && t !== document) {
                if (t.classList && t.classList.contains(cls)) return t;
                t = t.parentElement;
            }
            return null;
        }

        /** 幂等创建全局 tip 容器（body 常驻，仅切换 display） */
        function ensureTip() {
            var tip = document.getElementById('ztStockTip');
            if (!tip) {
                tip = document.createElement('div');
                tip.id = 'ztStockTip';
                tip.className = 'zt-stock-tip';
                document.body.appendChild(tip);
            }
            return tip;
        }

        /** tip 跟随鼠标：靠右/下越界时翻到反方向 */
        function positionTip(tip, e) {
            var x = e.clientX + 14, y = e.clientY + 14;
            var w = tip.offsetWidth || 0, h = tip.offsetHeight || 0;
            if (x + w > window.innerWidth - 8) x = Math.max(8, e.clientX - w - 14);
            if (y + h > window.innerHeight - 8) y = Math.max(8, e.clientY - h - 14);
            tip.style.left = x + 'px';
            tip.style.top = y + 'px';
        }

        /** 汇总面板内委托股票名称 hover，显示涨停原因与首末涨停时间 */
        function bindTip(panel) {
            var tip = ensureTip();
            panel.addEventListener('mouseover', function (e) {
                var el = closestAttr(e.target, panel, 'data-tip');
                if (!el) { tip.style.display = 'none'; return; }
                tip.textContent = el.getAttribute('data-tip') || '';
                tip.style.display = 'block';
                positionTip(tip, e);
            });
            panel.addEventListener('mouseout', function (e) {
                if (closestAttr(e.target, panel, 'data-tip')) tip.style.display = 'none';
            });
            panel.addEventListener('mousemove', function (e) {
                if (tip.style.display === 'block') positionTip(tip, e);
            });
        }

        /**
         * 汇总模式下点击「查看全部」弹窗里的概念项时，先切回详细 tab。
         * 捕获阶段先于原站处理器执行，保证原站随后滚动定位到概念卡片时内容可见。
         */
        function bindViewAllFallback() {
            document.addEventListener('click', function (e) {
                if (state.mode !== 'summary') return;
                var item = closestClass(e.target, 'list-item-content');
                if (item && closestClass(item, 'hxm-overlay')) {
                    state.mode = 'detail';
                    lsSet(MODE_KEY, state.mode);
                    applyMode();
                }
            }, true);
        }

        /** 幂等注入：仅在最强风口内容容器存在时创建 tab 栏与汇总面板 */
        function ensure() {
            var body = document.querySelector('.body-wrapper');
            if (!body || !body.querySelector('.block-cell-wrapper')) {
                state.body = null; state.tabBar = null; state.panel = null;
                return false;
            }
            var root = body.parentElement;
            if (!root) return false;
            var tabBar = null, panel = null, i;
            for (i = 0; i < root.children.length; i++) {
                if (root.children[i].classList.contains('zt-best-tabs')) tabBar = root.children[i];
                if (root.children[i].classList.contains('zt-best-summary')) panel = root.children[i];
            }
            if (!tabBar) {
                tabBar = document.createElement('div');
                tabBar.className = 'zt-best-tabs';
                tabBar.innerHTML = '<span class="zt-best-tab" data-mode="detail">详细</span>'
                    + '<span class="zt-best-tab" data-mode="summary">汇总</span>';
                root.insertBefore(tabBar, body);
                tabBar.addEventListener('click', function (e) {
                    var t = closestAttr(e.target, tabBar, 'data-mode');
                    if (!t) return;
                    state.mode = t.getAttribute('data-mode');
                    lsSet(MODE_KEY, state.mode);
                    applyMode();
                    if (state.mode === 'summary') render();
                });
            }
            if (!panel) {
                panel = document.createElement('div');
                panel.className = 'zt-best-summary';
                root.insertBefore(panel, body.nextSibling);
                // 路由切走会销毁注入节点，切回后新建的面板为空；失效签名以强制重建内容
                state.sig = '';
                bindTip(panel);
                panel.addEventListener('click', function (e) {
                    // 概念去重开关：切换后持久化并重建汇总
                    var sw = closestAttr(e.target, panel, 'data-dedup-switch');
                    if (sw) {
                        setDedupOn(!dedupOn);
                        state.sig = '';
                        render();
                        return;
                    }
                    var t = closestAttr(e.target, panel, 'data-sort');
                    if (!t) return;
                    var k = t.getAttribute('data-sort');
                    if (state.sortKey === k) state.sortDesc = !state.sortDesc;
                    else { state.sortKey = k; state.sortDesc = k !== 'name'; }
                    state.sig = '';
                    render();
                });
                // 去重级别输入：change（失焦/回车）时写缓存并重建，避免输入过程中频繁重渲染
                panel.addEventListener('change', function (e) {
                    var inp = e.target;
                    if (!inp || !inp.classList || !inp.classList.contains('zt-dedup-input')) return;
                    setDedupLevel(inp.getAttribute('data-name') || '', inp.value);
                    state.sig = '';
                    render();
                });
            }
            state.body = body; state.tabBar = tabBar; state.panel = panel;
            return true;
        }

        /** 应用当前模式：详细=原内容可见，汇总=新面板可见 */
        function applyMode() {
            if (!state.body || !state.panel || !state.tabBar) return;
            var summary = state.mode === 'summary';
            state.body.style.display = summary ? 'none' : '';
            state.panel.style.display = summary ? '' : 'none';
            Array.prototype.forEach.call(state.tabBar.children, function (t) {
                if (t.getAttribute('data-mode') === state.mode) t.classList.add('active');
                else t.classList.remove('active');
            });
        }

        /** 数据版本或排序变化时才重建汇总 DOM，避免 MutationObserver 死循环 */
        function render() {
            if (!state.panel) return;
            var sig = blockTopVersion + '|' + state.sortKey + '|' + state.sortDesc
                + '|' + (dedupOn ? '1' : '0') + '|' + dedupVersion;
            if (sig === state.sig) return;
            state.sig = sig;
            state.panel.innerHTML = renderHtml();
        }

        /** 由 applyUiOverrides 调用：注入 → 渲染 → 切模式 */
        function sync() {
            if (!ensure()) return;
            render();
            applyMode();
        }

        // 全局捕获：汇总模式下点击「查看全部」概念项时先切回详细（只绑定一次）
        bindViewAllFallback();

        return {
            sync: sync, lastTime: lastTime, boardTag: boardTag, sortBlocks: sortBlocks,
            changeText: changeText, tsToHMS: tsToHMS, tipText: tipText,
            getMode: function () { return state.mode; }, setMode: function (m) {
                state.mode = m === 'summary' ? 'summary' : 'detail';
                lsSet(MODE_KEY, state.mode);
                applyMode();
            },
            setSort: function (key, desc) {
                state.sortKey = (key === 'name' || key === 'limit_up_num') ? key : 'change';
                if (desc !== undefined) state.sortDesc = !!desc;
                state.sig = '';
            },
            getSort: function () { return { key: state.sortKey, desc: state.sortDesc }; },
            applyDedup: applyDedup, getDedupLevel: getDedupLevel, setDedupLevel: setDedupLevel,
            setDedupOn: setDedupOn, isDedupOn: function () { return dedupOn; }
        };
    })();

    /** 板块数据到货后延迟触发汇总刷新（与 Vue 渲染错开，避免竞态） */
    function scheduleBestSummaryRender() {
        setTimeout(function () { BestWindSummary.sync(); }, 80);
    }

    // ---------- TODO62 打板预警：接口数据自建容器 ----------
    /**
     * 打板预警容器：直接消费 change 接口缓存，按时间降序渲染，最新一条在左列顶部。
     * 原站 .boardWran-box 仅隐藏（DOM 保留供 Vue 继续刷新），本容器完全自控。
     */
    var WarningBoard = (function () {
        var state = { box: null, rows: 4, sig: '' };

        /** HTML 转义 */
        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        /** 秒级时间戳 → 北京时间 HH:mm:ss（UTC+8 显式换算） */
        function hms(sec) {
            var n = Number(sec);
            if (!(n > 0)) return '--:--:--';
            var d = new Date(n * 1000 + 8 * 3600 * 1000);
            return isNaN(d.getTime()) ? '--:--:--' : d.toISOString().slice(11, 19);
        }

        /** 异动类型文案 */
        function typeText(t) {
            return t === 'FIRST_LIMIT' ? '首次涨停'
                : t === 'LIMIT_BACK' ? '涨停回封'
                    : t === 'LIMIT_FAILED' ? '涨停炸板' : String(t || '异动');
        }

        /** 按接口 time 降序排列，最新一条在最前（左列顶部） */
        function rows() {
            return warningData.slice().sort(function (a, b) {
                return (Number(b && b.time) || 0) - (Number(a && a.time) || 0);
            });
        }

        /** 渲染条目：只展示当前高度可容纳的最新数据，最多 3 列，防止横向无限增长 */
        function renderHtml() {
            var list = rows().slice(0, state.rows * 3);
            var html = '';
            for (var i = 0; i < list.length; i++) {
                var r = list[i];
                var typeCls = r.type === 'FIRST_LIMIT' ? ' zt-warn-first'
                    : r.type === 'LIMIT_BACK' ? ' zt-warn-back'
                        : r.type === 'LIMIT_FAILED' ? ' zt-warn-fail' : '';
                html += '<div class="zt-warn-item' + typeCls + (i >= state.rows ? ' zt-warn-col-sep' : '') + '">'
                    + hms(r.time) + '【' + typeText(r.type) + '】' + esc(r.name) + '</div>';
            }
            if (!list.length) html = '<div class="zt-warn-empty">暂无打板预警</div>';
            return html;
        }

        /** 幂等注入：有接口数据时隐藏原站卡并放置自建容器；无数据则回退原站卡避免双空卡 */
        function ensure() {
            var wrap = document.querySelector('.swiper-card .swiper-wrapper');
            if (!wrap) return false;
            var origin = document.querySelector('.boardWran-box');
            var cells = wrap.querySelectorAll('.cell-wrapper');
            var lastCell = cells.length ? cells[cells.length - 1] : null;
            var box = document.querySelector('.zt-warning-box');
            if (!warningData.length) {
                if (origin) origin.classList.remove('zt-warn-hidden');
                if (box && box.parentNode) box.parentNode.removeChild(box);
                state.box = null;
                return false;
            }
            if (origin) origin.classList.add('zt-warn-hidden');
            if (!box) {
                box = document.createElement('div');
                box.className = 'zt-warning-box';
                // 原站打板预警卡点击跳转「打板预警」页；自建容器需保留同等行为
                box.addEventListener('click', function () {
                    window.open('https://data.10jqka.com.cn/datacenterph/limitup/battledoreWarn.html', '_blank');
                });
                wrap.appendChild(box);
            }
            if (lastCell && box.previousElementSibling !== lastCell) {
                lastCell.parentNode.insertBefore(box, lastCell.nextSibling);
            }
            state.box = box;
            return true;
        }

        /** 按容器高度估算每列条数并渲染（数据版本/列数变化才重建） */
        function render() {
            if (!state.box) return;
            // 上下各留 10px，行高取实际 line-height（默认 14px），避免底部出现空行/大片留白
            var first = state.box.querySelector('.zt-warn-item');
            var rowH = first ? (parseFloat(getComputedStyle(first).lineHeight) || 14) : 14;
            var available = Math.max(rowH, (state.box.clientHeight || 90) - 20);
            state.rows = Math.max(1, Math.floor(available / rowH));
            state.box.style.setProperty('--zt-warn-rows', String(state.rows));
            var sig = warningVersion + '|' + state.rows;
            if (sig === state.sig) return;
            state.sig = sig;
            state.box.innerHTML = renderHtml();
        }

        function sync() {
            if (!ensure()) return;
            render();
        }

        return { sync: sync, rows: rows, hms: hms, typeText: typeText };
    })();

    /** 预警数据到货后延迟刷新（与 Vue 渲染错开） */
    function scheduleWarningRender() {
        setTimeout(function () { WarningBoard.sync(); }, 80);
    }

    // ---------- TODO67 涨停分类：自建容器（左题材分类 + 右涨停池表格） ----------
    /**
     * 设计：在原站 tab 栏首位注入「涨停分类」项；激活时隐藏原表（tab-box/table-wrapper），
     * 显示自建面板——左侧题材分类列表（board_group_data + 全部），右侧模仿涨停池的表格
     * （数据来自 adapter 已拦截的池行 rowData + 分时 sparkline poolPreview）。
     * 点击题材只重渲染右侧表格，不触碰原站 Vue 状态；sortRows/pickCodes 为纯函数供单测。
     */
    var ZtClassify = (function () {
        // 自建 tab 栏标签：涨停池为首位并作为默认页；TODO92 在涨停池后插入「昨日热点」。
        // 连板天梯不放进池内 tab 栏：真正的自建天梯页只由顶部导航 /linkBoardLadder 路由承载，
        // 池内入口会在 MutationObserver 中反复写 DOM 造成重入卡死（用户 2026-12-16 反馈）
        var TAB_LABELS = ['涨停池', '昨日热点', '涨停分类', '涨停追踪', '冲刺涨停', '连板池', '炸板池', '跌停池'];
        // 原站池类型值：直接调用 TabPanel.handleTabClick(value)，避免隐藏 DOM 后模拟点击失效
        // 涨停分类无原站池类型（空串），其余按下标与原站 tabList 对应
        // TODO74：声明提升到适配器外层作用域，供 ZtClassify 与盘中定时刷新 triggerDataRefresh 共用
        var CACHE_TTL = 10 * 60 * 1000;              // 当日缓存有效期 10 分钟
        var state = { tab: null, bar: null, panel: null, header: null, table: null,
            active: false, theme: '__all__', sortKey: 'last', sortDesc: false, sig: '',
            // TODO84：reasonMode=按涨停原因实时分组（TODO69 原行为）；0=默认按 board_group_data
            // 同花顺题材接口分类（用户反馈：没要求改过默认数据源，原因分类降级为可选开关）
            reasonMode: lsGet('zt_cls_reason_mode_v1') === '1' ? 1 : 0,
            // TODO81：用户是否手动点过自建池 tab——挂 state 不挂 bar（bar 会被 Vue 重渲染
            // 反复重建，挂 bar 上必被重置，120ms 默认页逻辑随即把激活面板强制退回涨停池）
            userInteracted: false };
        var poolCacheTriedKey = '';                  // 已尝试恢复缓存的日期

        /** v154 调试日志：仅在开关操作后 3 秒窗口打印，避免常态刷屏。
         *  对照涨停追踪 toggleReasonMode 的链路：change → 数据重建 → render。 */
        var toggleLogUntil = 0;
        function toggleLog(tag, msg) {
            try {
                if (tag === 'CHANGE') toggleLogUntil = Date.now() + 3000;
                if (Date.now() < toggleLogUntil) {
                    console.log('[ZT-CLS-TOGGLE] ' + tag + ' ' + msg);
                }
            } catch (eLog) { /* 忽略日志异常，不影响功能 */ }
        }
        function groupNames() {
            return ((boardGroups && boardGroups.groups) || []).map(function (g) { return g.name; }).join(',');
        }

        /** 从 localStorage 键中发现最近缓存的交易日（刷新后 ztDate 尚未由 XHR 到达时用） */
        function findCachedDate(prefix) {
            try {
                var dates = [];
                for (var i = 0; i < window.localStorage.length; i++) {
                    var k = window.localStorage.key(i);
                    if (k && k.indexOf(prefix) === 0) dates.push(k.slice(prefix.length));
                }
                dates.sort();
                return dates.length ? dates[dates.length - 1] : '';
            } catch (e) { return ''; }
        }

        /**
         * 读取按日期缓存：已收盘的历史日长期复用；当日仅 TTL 内有效
         * @returns {Object|null} 缓存 payload（含 date/at），失效返回 null
         */
        function cacheRead(prefix, date) {
            if (!date) return null;
            try {
                var o = JSON.parse(lsGet(prefix + date) || '{}') || {};
                if (o.date !== date) return null;
                var settled = date < bjToday();      // 指定日为过去且已定型 → 永久复用
                if (!settled && Date.now() - (Number(o.at) || 0) > CACHE_TTL) return null;
                return o;
            } catch (e) { return null; }
        }

        /**
         * TODO69：board_group_data 数据是否已定型，允许写入长期分类缓存。
         * 当天16点前同花顺接口可能仍返回上一交易日数据，因此不落盘。
         */
        function boardCacheSettled(date, bjNow) {
            if (!date) return false;
            // bjNow 若为 Date 对象，需先显式换算成北京时间的 UTC 表示再取年月日/小时
            var d = new Date((bjNow ? bjNow.getTime() : Date.now()) + 8 * 3600 * 1000);
            var p = function (n) { return ('0' + n).slice(-2); };
            var today = '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
            if (date !== today) return date < today;
            return d.getUTCHours() >= 16;
        }

        /** 写入按日期缓存（超限静默失败，不影响主流程） */
        function cacheWrite(prefix, date, data) {
            if (!date) return;
            // TODO69：board_group_data 当日16点前可能是上一交易日数据，禁止写入本地缓存
            if (prefix === 'zt_cls_board_v3_' && !boardCacheSettled(date)) return;
            // TODO72：盘中涨停池是实时数据，禁止把未收盘快照写成本地缓存
            if (prefix === 'zt_cls_pool_' && isTradingSession(date)) return;
            var o = { date: date, at: Date.now() };
            for (var k in data) o[k] = data[k];
            lsSet(prefix + date, JSON.stringify(o));
        }

        /** 从本机缓存恢复涨停池全量行（只恢复已确认全部分页的快照；当日缓存 TTL 内有效）
         *  v173：只恢复"完整涨停池行"（含 first_limit_up_time 字段）。残缺快照（冲刺涨停等
         *  其他池行混入、或半量快照）不得覆盖内存里的完整实时数据，否则分类专有列全空。 */
        function tryRestorePoolCache() {
            // TODO72：交易时段内一律不读本地涨停池缓存，页面数据只来自实时接口
            if (isTradingSession(bjToday())) return false;
            var date = ztDate || findCachedDate('zt_cls_pool_') || bjToday();
            if (!ztDate && date && date <= bjToday()) ztDate = date;  // 让分类请求也命中同一交易日
            if (poolCacheTriedKey === date) return false;
            poolCacheTriedKey = date;
            var c = cacheRead('zt_cls_pool_', date);
            // complete 标记可防止历史版本只缓存到第 1 页就被复用
            if (!c || !c.rows || c.complete !== true || c.v !== 2) return false;
            for (var code in c.rows) {
                // v173：只恢复完整涨停池行。残缺行（其他池混入，缺 first_limit_up_time 等
                // 涨停池专有字段）不得写回 ztPoolRows，避免分类页专有列空白。
                if (!isFullPoolRow(c.rows[code])) continue;
                rowData[code] = c.rows[code];
                ztPoolRows[code] = c.rows[code];
                var pv = c.rows[code].time_preview;
                if (Array.isArray(pv) && pv.length >= 2) {
                    ztPoolPreview[code] = {
                        p: pv,
                        c: typeof c.rows[code].change_rate === 'number' ? c.rows[code].change_rate : 0
                    };
                }
                if (ztCodes.indexOf(code) < 0) ztCodes.push(code);
            }
            ztVersion++;
            poolPagesKey = date;
            return true;
        }

        /** 保存当前交易日涨停池全量行（仅在分页全部到货后调用，避免半量快照） */
        function savePoolCache() {
            if (!ztDate || poolPagesPending > 0) return;
            cacheWrite('zt_cls_pool_', ztDate, { v: 2, rows: ztPoolRows, complete: true });
        }

        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }

        /** 涨幅文本：正数带 + 号两位小数 */
        function changeText(v) {
            var n = Number(v) || 0;
            return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
        }

        /** 字符串排序列（原因/形态） */
        var TEXT_SORT_KEYS = { reason: 'reason_type', type: 'limit_up_type' };

        /** 排序字段取值：change/lb 数值；first/last 时间无效返回 null（恒排末尾）；其余字段数值 */
        function sortVal(row, key) {
            if (!row) return key === 'first' || key === 'last' ? null : -9999;
            if (key === 'change') { var n = Number(row.change_rate); return isFinite(n) ? n : -9999; }
            if (key === 'preview') {
                var pv = row.time_preview;
                var last = (pv && pv.length) ? Number(pv[pv.length - 1]) : NaN;
                return isFinite(last) ? last : -9999;
            }
            if (key === 'lb') return decodeLb(row) || 0;
            if (key === 'first' || key === 'last') return timeVal(row, key);
            var f = TEXT_SORT_KEYS[key] || key;
            var v = Number(row[f]);
            return isFinite(v) ? v : -9999;
        }

        /** 秒级时间戳取值：无效返回 null */
        function timeVal(row, key) {
            if (!row) return null;
            var t = Number(key === 'first' ? row.first_limit_up_time : row.last_limit_up_time);
            return (isFinite(t) && t > 0) ? t : null;
        }

        /**
         * 行排序（纯函数，供单测）：name 中文名典序；change/lb 数值序；
         * first/last 时间序（无效时间恒排末尾，不随升降序翻转）
         * @param {Array} rows 池行数组
         * @param {string} key name|change|lb|first|last
         * @param {boolean} desc 是否降序
         */
        function sortRows(rows, key, desc) {
            var dir = desc ? -1 : 1;
            return (rows || []).slice().sort(function (a, b) {
                if (key === 'name' || TEXT_SORT_KEYS[key]) {
                    var f = TEXT_SORT_KEYS[key] || 'name';
                    return String((a && a[f]) || '').localeCompare(String((b && b[f]) || ''), 'zh-CN') * dir;
                }
                if (key === 'first' || key === 'last') {
                    var av = timeVal(a, key), bv = timeVal(b, key);
                    if (av === null && bv === null) return 0;
                    if (av === null) return 1;
                    if (bv === null) return -1;
                    return (av - bv) * dir;
                }
                return (sortVal(a, key) - sortVal(b, key)) * dir;
            });
        }

        /** 表头排序箭头：上下三角与原站 nav-icon 一致，选中列染红 */
        function sortIcon(key) {
            var active = state.sortKey === key;
            return '<span class="zt-cls-nav"><i class="' + (active && !state.sortDesc ? 'up' : '') + '"></i>'
                + '<i class="' + (active && state.sortDesc ? 'down' : '') + '"></i></span>';
        }

        /** 左侧题材分类列表 HTML：全部 + 各题材（按涨停数降序） */
        function sideHtml() {
            var groups = (boardGroups && boardGroups.groups || []).slice()
                .sort(function (a, b) { return (b.num || 0) - (a.num || 0); });
            // TODO89：空池降级时「全部」数量取题材代码全集，避免左侧显示 0 而右侧列表有数据
            var allCount = ztCodes.length;
            if (!allCount) {
                var seen = Object.create(null);
                for (var ai = 0; ai < groups.length; ai++) {
                    var acs = groups[ai].codes || [];
                    for (var aj = 0; aj < acs.length; aj++) seen[acs[aj]] = 1;
                }
                allCount = Object.keys(seen).length;
            }
            var html = '<div class="zt-cls-side-item' + (state.theme === '__all__' ? ' on' : '')
                + '" data-theme="__all__">全部<span>' + allCount + '</span></div>';
            for (var i = 0; i < groups.length; i++) {
                var g = groups[i];
                html += '<div class="zt-cls-side-item' + (state.theme === g.name ? ' on' : '')
                    + '" data-theme="' + esc(g.name) + '">' + esc(g.name) + '<span>' + (g.num || 0) + '</span></div>';
            }
            if (!groups.length) html += '<div class="zt-cls-none">暂无题材分类<br>（接口失败或当日无数据）</div>';
            return html;
        }

        /** 秒级时间戳 → 北京时间 HH:mm:ss（与原站首末涨停时间列一致） */
        function hms(sec) {
            var n = Number(sec);
            if (!(n > 0)) return '—';
            var d = new Date(n * 1000 + 8 * 3600 * 1000);
            return isNaN(d.getTime()) ? '—' : d.toISOString().slice(11, 19);
        }

        /** 金额/市值格式化：原始元值转万/亿，已是字符串则原样展示 */
        function fmtAmt(v) {
            if (v === null || v === undefined || v === '') return '—';
            var n = Number(v);
            if (!isFinite(n)) return String(v);
            if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿';
            if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(2) + '万';
            return String(Math.round(n * 100) / 100);
        }

        /** 百分比字段（接口已是百分数值） */
        function fmtPct(v) {
            var n = Number(v);
            return (isFinite(n) ? n.toFixed(2) : '—') + '%';
        }

        /** 近一年涨停封板率：接口字段 limit_up_suc_rate，0~1 小数需 ×100 */
        function fmtRate(v) {
            var n = Number(v);
            if (!isFinite(n)) return '—';
            return (n > 0 && n <= 1 ? n * 100 : n).toFixed(2) + '%';
        }

        /** TODO89：从 board_name（如「二板」「3天3板」）取板数，供降级行按板数排序 */
        function boardNumOf(name) {
            var s = String(name || '');
            var m = /(\d+)/.exec(s);
            if (m) return parseInt(m[1], 10);
            var cn = { '首': 1, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
            for (var ch in cn) { if (s.indexOf(ch) >= 0) return cn[ch]; }
            return 0;
        }

        /** TODO89：复用 ZtTrack 的日级缓存（latest_zt_stock.json + latest_zt_reason_type.json），
         *  避免同一份 JSON 重复请求；数据到货后强制重渲染一次分类表格 */
        function ensureFallbackCache() {
            var api = window.__ZT_TRACK__;
            if (!api || typeof api.ensureCache !== 'function') return;
            if (fallbackDate === ztDate && fallbackCache) return;
            fallbackDate = ztDate;
            try {
                api.ensureCache().then(function (d) {
                    fallbackCache = d || { stocks: {}, reasons: {} };
                    state.sig = '';
                    scheduleZtClassifyRender();
                }).catch(function () { /* 降级缓存失败不影响池数据路径 */ });
            } catch (eIgn) { /* 无 fetch 的老环境（如单测桩）直接跳过降级缓存 */ }
        }

        /** TODO89：limit_up_pool 无数据时的降级行——涨幅取 board_group_data.rise、
         *  最高板取 board_name；分时预览/最新价/涨停形态/开板次数留空，其余取缓存。 */
        function fallbackRow(code) {
            var m = (boardGroupsRaw && boardGroupsRaw.meta && boardGroupsRaw.meta[code]) || {};
            var s = (fallbackCache && fallbackCache.stocks && fallbackCache.stocks[code]) || null;
            var reason = (fallbackCache && fallbackCache.reasons && fallbackCache.reasons[code]) || '';
            // 接口自带 board_num 优先（如「人形机器人」这类名称无法从中文推板数）
            var bn = Number(m.boardNum) > 0 ? Number(m.boardNum) : boardNumOf(m.boardName);
            return {
                code: code,
                name: m.name || (s && s[0]) || code,
                reason_type: reason,
                change_rate: m.rise,
                latest: '', '10': '',
                first_limit_up_time: (s && s[3]) || '',
                last_limit_up_time: (s && s[4]) || '',
                limit_up_type: '',
                high_days: m.boardName || '',
                high_days_value: bn > 0 ? (bn * 65536 + 1) : 0,
                turnover: (s && s[7]) || 0,
                order_amount: (s && s[5]) || 0,
                turnover_rate: (s && s[8]) || 0,
                currency_value: (s && s[1]) || 0,
                limit_up_suc_rate: (s && s[6]) || 0
            };
        }

        /** 分类当前行集（题材过滤 + 排序），标题行/列头/表体共用 */
        function clsRows() {
            var codes = pickCodes(boardGroups && boardGroups.groups, ztCodes, state.theme);
            var rows = [];
            // v172 诊断（限频 3 秒）：涨停池专属行缺失统计。缺失会被 fallbackRow 兜底，
            // 表现为涨停池专有列全空——定位"分类→追踪→分类数据不显示"用。
            var nowD = Date.now();
            var miss = 0;
            for (var i = 0; i < codes.length; i++) {
                // v172 修复：分类行只能用涨停池专属 ztPoolRows。原逻辑 `|| rowData[code]`
                // 会退到共享 rowData——切到冲刺涨停/其他池后其响应覆盖同名 code 的行，
                // 涨停池专有字段（首末停/形态/开板次数/封单额）丢失 → 专有列全空；
                // 重进涨停池重新捕获才恢复。缺行一律走降级行，绝不读被污染的共享行。
                var r = ztPoolRows[codes[i]];
                if (!r && codes[i]) { miss++; r = fallbackRow(codes[i]); }
                if (r) rows.push(r);
            }
            if (miss && nowD - CLS_MISS_LOG_AT > 3000) {
                CLS_MISS_LOG_AT = nowD;
                try { console.log('[ZT-CLS] clsRows miss pool rows=' + miss + '/' + codes.length
                    + ' theme=' + state.theme + ' (fallback used, check ztPoolRows capture)'); } catch (eLog) { /* 忽略 */ }
            }
            if (miss) ensureFallbackCache();   // 降级行依赖追踪缓存，确保已加载（一次去重）
            if (state.sortKey) rows = sortRows(rows, state.sortKey, state.sortDesc);
            return rows;
        }

        /** 面板标题行（池名+题材+计数 + 原因分类开关 + 涨停简图） */
        function headWrapHtml(rows) {
            return '<div class="zt-cls-mainhead"><span>涨停池 · ' + esc(
                state.theme === '__all__' ? '全部' : state.theme) + '（' + rows.length + '）</span>'
                // TODO84：分类数据源切换开关（默认关=board_group_data 同花顺题材；开=按涨停原因）
                + '<label class="zt-cls-reason-toggle" title="开启后按涨停原因实时分组（原行为）；'
                + '关闭按同花顺题材分类接口（board_group_data）分组">'
                + '<input type="checkbox" class="zt-cls-reason-ck"' + (state.reasonMode ? ' checked' : '') + '>原因分类</label>'
                + '<a class="zt-cls-img" target="_blank" rel="noopener" title="summary_image：同花顺交易日16点后更新当天数据；16点前可能仍显示上一交易日，15-16点可能404" href="'
                + esc(summaryImageUrl(ztDate || bjToday())) + '">涨停简图↗</a></div>';
        }

        /** 列头行（位于独立 sticky 横滚容器 .zt-cls-head-scroll 内，见 bindClsScrollSync） */
        function headRowHtml() {
            return '<div class="zt-cls-c1" data-sort="name">股票' + sortIcon('name') + '</div>'
                + '<div class="zt-cls-c0" data-sort="preview">分时预览' + sortIcon('preview') + '</div>'
                + '<div class="zt-cls-c2" data-sort="change">涨幅' + sortIcon('change') + '</div>'
                + '<div class="zt-cls-c3" data-sort="reason">涨停原因' + sortIcon('reason') + '</div>'
                + '<div class="zt-cls-c4" data-sort="first">首次涨停' + sortIcon('first') + '</div>'
                + '<div class="zt-cls-c5" data-sort="last">最后涨停' + sortIcon('last') + '</div>'
                + '<div class="zt-cls-c6" data-sort="type">涨停形态' + sortIcon('type') + '</div>'
                + '<div class="zt-cls-c7" data-sort="open_num">开板次数' + sortIcon('open_num') + '</div>'
                + '<div class="zt-cls-c8" data-sort="high_days">最高板' + sortIcon('high_days') + '</div>'
                + '<div class="zt-cls-c9" data-sort="turnover">成交金额' + sortIcon('turnover') + '</div>'
                + '<div class="zt-cls-c10" data-sort="order_amount">封单额' + sortIcon('order_amount') + '</div>'
                + '<div class="zt-cls-c11" data-sort="turnover_rate">换手率' + sortIcon('turnover_rate') + '</div>'
                + '<div class="zt-cls-c12" data-sort="currency_value">流通市值' + sortIcon('currency_value') + '</div>'
                + '<div class="zt-cls-c13" data-sort="limit_up_suc_rate">近一年涨停封板率' + sortIcon('limit_up_suc_rate') + '</div>';
        }

        /** 表体行 */
        function mainHtml(rows) {
            var html = '';
            for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                var ch = Number(r.change_rate) || 0;
                var pv = ztPoolPreview[normCode(r.code)] || poolPreview[normCode(r.code)];
                html += '<div class="zt-cls-row zt-cls-head-wide">'
                    + '<div class="zt-cls-c1"><span class="zt-cls-name">' + esc(r.name) + '</span>'
                    + '<span class="zt-cls-code">' + esc(normCode(r.code)) + '</span></div>'
                    + '<div class="zt-cls-c0">' + miniPreviewSvg(pv && pv.p, pv ? pv.c : 0) + '</div>'
                    + '<div class="zt-cls-c2 ' + (ch > 0 ? 'up' : ch < 0 ? 'down' : '') + '">'
                    + fmtPct(r.change_rate)
                    + '<span class="zt-cls-price">' + esc(r.latest || r['10'] || '—') + '</span></div>'
                    + '<div class="zt-cls-c3">' + esc(reasonText(r) || '—') + '</div>'
                    + '<div class="zt-cls-c4">' + hms(r.first_limit_up_time) + '</div>'
                    + '<div class="zt-cls-c5">' + hms(r.last_limit_up_time) + '</div>'
                    + '<div class="zt-cls-c6">' + esc(r.limit_up_type || '—') + '</div>'
                    + '<div class="zt-cls-c7">' + (r.open_num === undefined ? '—' : esc(r.open_num)) + '</div>'
                    + '<div class="zt-cls-c8">' + esc(r.high_days || '—') + '</div>'
                    + '<div class="zt-cls-c9">' + fmtAmt(r.turnover) + '</div>'
                    + '<div class="zt-cls-c10">' + fmtAmt(r.order_amount) + '</div>'
                    + '<div class="zt-cls-c11">' + fmtPct(r.turnover_rate) + '</div>'
                    + '<div class="zt-cls-c12">' + fmtAmt(r.currency_value) + '</div>'
                    + '<div class="zt-cls-c13">' + fmtRate(r.limit_up_suc_rate) + '</div>'
                    + '</div>';
            }
            if (!rows.length) html += '<div class="zt-cls-none">该题材暂无涨停池数据</div>';
            return html;
        }

        /** 标记自建 tab 栏的选中项 */
        function markTab(i) {
            if (!state.bar) return;
            for (var k = 0; k < state.bar.children.length; k++) {
                state.bar.children[k].classList.toggle('on', k === i);
            }
        }

        /**
         * 切换原站池：优先调用 TabPanel Vue 方法，选中态与表格由 Vue 同步；
         * 模拟点击在原站栏隐藏后可能只改 class 不换表，是选中/数据不一致的根因。
         */
        function switchOriginalTab(idx) {
            if (idx < 0 || !TAB_VALUES[idx]) return;
            // Vue 换表后重建 Swiper，需在多个时机把视图拉回数据列，保持 10px 间隙
            setTimeout(refreshSwiperLayout, 300);
            setTimeout(refreshSwiperLayout, 1000);
            setTimeout(refreshSwiperLayout, 2000);
            setTimeout(refreshSwiperLayout, 3000);
            var wrapper = document.querySelector('.stcokList-box .select-wrapper-top .tab-panel-wrapper');
            var vm = wrapper && wrapper.closest('[data-v-33461d16]');
            vm = vm && vm.__vue__;
            if (vm && typeof vm.handleTabClick === 'function') {
                vm.handleTabClick(TAB_VALUES[idx]);
                // v143 / TODO92：idx 是原站池下标（0..5），自建栏在 idx=1/2/3 插了
                // 「昨日热点/涨停分类/涨停追踪」三个自建项，池 tab 高亮必须偏移两位
                // （v139 加追踪 tab 时漏改：点冲刺涨停高亮到追踪）
                markTab(idx > 0 ? idx + 2 : 0);
                return;
            }
            // 兜底：找不到 TabPanel 组件时退回父组件方法，保证数据切换不中断
            var box = document.querySelector('.stcokList-box');
            vm = box && box.__vue__;
            if (vm && typeof vm.handleTabClick === 'function') {
                vm.handleTabClick(TAB_VALUES[idx]);
                markTab(idx > 0 ? idx + 2 : 0);
            }
        }

        /**
         * 幂等注入自建 tab 栏（独立 DOM，不碰原站 Vue scoped 节点——注入 .tab-item 因缺 data-v-*
         * 不会命中原站样式，导致挤压错乱）。原站 tab 栏整体隐藏，点击其他标签时转发给原站 tab 项。
         */
        function ensureTab() {
            var top = document.querySelector('.stcokList-box .select-wrapper-top');
            if (!top) { state.tab = null; state.bar = null; return false; }
            var origBar = top.querySelector('.tab-panel-wrapper');
            var bar = top.querySelector('.zt-cls-tabs');
            if (!bar) {
                bar = document.createElement('div');
                bar.className = 'zt-cls-tabs';
                // 路由切走会销毁自建 tab/面板；新栏按实例重新走默认页，旧节点引用与签名必须清空。
                // TODO81：state.active 不再重置——同页 Vue 重渲染也会重建 bar，清掉会把激活中的
                // 分类面板退回涨停池（手机端盘中轮询重渲染频繁，用户反馈的"分类还是有问题"根因）
                try { console.log('[ZT-CLS] bar rebuilt active=' + state.active + ' userInt=' + state.userInteracted); } catch (eLog) { /* 忽略 */ }
                bar.__ztRestored = false;
                state.panel = null;
                state.header = null;
                state.table = null;
                state.sig = '';
                var html = '';
                for (var i = 0; i < TAB_LABELS.length; i++) {
                    html += '<div class="zt-cls-tab" data-i="' + i + '">' + TAB_LABELS[i] + '</div>';
                }
                bar.innerHTML = html;
                bar.addEventListener('click', function (e) {
                    var t = e.target;
                    while (t && t !== bar && !(t.getAttribute && t.getAttribute('data-i'))) t = t.parentElement;
                    if (!t || t === bar) return;
                    var idx = Number(t.getAttribute('data-i')) || 0;
                    bar.__ztUserInteracted = true;   // 用户已手动选择，默认页切换不再覆盖
                    state.userInteracted = true;     // TODO81：持久标记（bar 重建不丢）
                    // TODO75：再次点击当前选中池 tab = 手动刷新该池列表
                    //（vendor handleTabClick 对同池调用不重拉数据，这里直接调实例重拉）
                    // TODO82 问题3：分类面板激活期间必须先退出面板——此时原站组件仍停在
                    // 进入分类前的池（nowType 未变），refreshPoolTabIfCurrent 会误判"当前池
                    // =目标池"而直接 return，跳过 deactivate 导致面板不退出、列表不恢复
                    // （用户反馈"点涨停池无反应，点冲刺后再点才有反应"根因）
                    // v143：追踪面板同理（state.active=false 但追踪在接管原表），
                    // 且退出追踪必须调 ZtTrack.hide() 恢复原表——deactivate() 只管分类面板。
                    var trackActive = window.__ZT_TRACK__ && window.__ZT_TRACK__.isActive();
                    var ladderActive = window.__ZT_LADDER__ && window.__ZT_LADDER__.isActive
                        && window.__ZT_LADDER__.isActive();
                    var hotActive = window.__ZT_HOT__ && window.__ZT_HOT__.isActive
                        && window.__ZT_HOT__.isActive();
                    if (ladderActive && window.__ZT_LADDER__.hide) window.__ZT_LADDER__.hide();
                    if (hotActive && idx !== 1 && window.__ZT_HOT__.hide) window.__ZT_HOT__.hide();
                    // TODO92：昨日热点面板（上一交易日 board_group_data 题材涨停股）
                    if (idx === 1) {
                        if (window.__ZT_HOT__ && window.__ZT_HOT__.activate) window.__ZT_HOT__.activate();
                        return;
                    }
                    // idx=2 由 activate() 内部既有互斥逻辑收尾，无需重复 hide
                    if (idx === 2) { activate(); return; }
                    // TODO85：涨停追踪面板（不切池、隐藏原表，与分类面板互斥）
                    if (idx === 3) {
                        deactivate();
                        window.__ZT_TRACK__.toggle();
                        return;
                    }
                    // TAB_LABELS 比 TAB_VALUES 多"热点/分类/追踪"三个自建项（idx1/2/3），
                    // 池 tab 需映射到 TAB_VALUES 真实下标：idx4~7 → idx-2
                    var vIdx = idx > 3 ? idx - 2 : idx;
                    if (idx > 3 && !state.active && !trackActive
                        && refreshPoolTabIfCurrent(TAB_VALUES[vIdx])) return;
                    if (trackActive) window.__ZT_TRACK__.hide();
                    deactivate();
                    switchOriginalTab(vIdx);
                });
                top.insertBefore(bar, origBar || top.firstChild);
            }
            // 原站栏保持隐藏（自建栏承担展示与点击）；Vue 重渲染后再次隐藏
            if (origBar) origBar.style.display = 'none';
            state.bar = bar;
            state.tab = bar.children[0];
            var trackActive = window.__ZT_TRACK__ && window.__ZT_TRACK__.isActive();
            var ladderActive = window.__ZT_LADDER__ && window.__ZT_LADDER__.isActive
                && window.__ZT_LADDER__.isActive();
            var hotActive = window.__ZT_HOT__ && window.__ZT_HOT__.isActive
                && window.__ZT_HOT__.isActive();
            if (!state.active && !trackActive && !ladderActive && !hotActive) {
                // 未激活热点/分类/追踪/天梯时跟随原站选中 tab 高亮
                var sel = origBar ? origBar.querySelector('.tab-item.select') : null;
                var selText = sel ? String(sel.textContent || '').trim() : '涨停池';
                for (var k2 = 0; k2 < bar.children.length; k2++) {
                    bar.children[k2].classList.toggle('on', TAB_LABELS[k2] === selText);
                }
            } else if (hotActive) {
                // TODO92：昨日热点激活时保持高亮（bar 重建后不丢）
                markTab(1);
            } else if (trackActive) {
                // TODO85：追踪激活时保持追踪高亮（bar 重建后不丢）
                markTab(3);
            } else {
                // TODO81：bar 重建后保持分类激活态高亮（面板显示由 sync 守卫维持）
                markTab(2);
            }
            // 每次新建自建 tab 栏默认进入涨停池；不再记忆上次选项，避免选中态与数据不一致
            if (!bar.__ztRestored && origBar && origBar.querySelectorAll('.tab-item').length) {
                bar.__ztRestored = true;
                setTimeout(function () {
                    if (!document.contains(bar) || state.userInteracted || state.active
                        || (window.__ZT_TRACK__ && window.__ZT_TRACK__.isActive())
                        || (window.__ZT_LADDER__ && window.__ZT_LADDER__.isActive())
                        || (window.__ZT_HOT__ && window.__ZT_HOT__.isActive())) return;
                    deactivate();
                    markTab(0);
                    switchOriginalTab(0);
                }, 120);
            }
            return true;
        }

        /** 读取原站涨停池表格当前展示的代码与顺序（保证「全部」与涨停池完全一致） */
        function readDomCodes() {
            var box = document.querySelector('.stcokList-box');
            var out = [];
            if (!box) return out;
            // 原站一个 .tab-left 容器内逐行放 .tab-left-code，需取全部行代码而非首个容器
            var els = box.querySelectorAll('.table-wrapper .tab-left-code');
            for (var i = 0; i < els.length; i++) {
                var code = normCode(els[i].textContent);
                if (code && out.indexOf(code) < 0) out.push(code);
            }
            return out;
        }

        /** 幂等创建面板（插入到 .table-wrapper 之后）；返回 panel 或 null */
        function ensurePanel() {
            var box = document.querySelector('.stcokList-box');
            if (!box) return null;
            // v171：ZtTrack 面板 class 为「zt-cls-panel zt-track-panel」，追踪先创建时
            // 原选择器会误命中它 → 两模块共用同一 DOM 互相覆写（分类 tab 选中却显示追踪菜单）
            var panel = box.querySelector('.zt-cls-panel:not(.zt-track-panel):not(.zt-ladder-panel)');
            if (!panel) {
                panel = document.createElement('div');
                panel.className = 'zt-cls-panel';
                panel.style.display = 'none';
                // TODO82 问题1：列头放入独立 sticky 横滚容器 .zt-cls-head-scroll——
                // 旧结构 head-row 在 .zt-cls-main（overflow-x:auto 滚动容器）内，
                // sticky 相对 main 而非视口吸附（main 自身不滚）→ 列头随页面滚走
                // = 「列表滚动后列头消失（PC/手机都有）」根因，实测 viewportY=-412 证实
                panel.innerHTML = '<div class="zt-cls-side"></div>'
                    + '<div class="zt-cls-main-col">'
                    + '<div class="zt-cls-head-wrap"></div>'
                    + '<div class="zt-cls-head-scroll"><div class="zt-cls-head-row zt-cls-head-wide"></div></div>'
                    + '<div class="zt-cls-main"></div>'
                    + '</div>';
                var tw = box.querySelector('.table-wrapper');
                if (tw && tw.parentNode === box) box.insertBefore(panel, tw.nextSibling);
                else box.appendChild(panel);
                bindPanel(panel);
                bindClsScrollSync(panel);
            }
            return panel;
        }

        /**
         * TODO82 问题1：列头吸顶配套——
         * 1) 列头/表体是两个独立横滚区，双向同步 scrollLeft 保持列对齐；
         * 2) 吸顶 top 动态取 vendor fixed 吸顶层（.fix-wrapper / .select-wrapper-top）
         *    的最大底缘：未滚时仅 fix-wrapper（h=95），滚动后 select-wrapper-top 也转 fixed
         *    （本环境 top=75 h=64），机型/rem 差异靠实测自适应，不硬编码。
         */
        function bindClsScrollSync(panel) {
            var headScroll = panel.querySelector('.zt-cls-head-scroll');
            var main = panel.querySelector('.zt-cls-main');
            if (!headScroll || !main) return;
            var syncing = false;
            headScroll.addEventListener('scroll', function () {
                if (syncing) return; syncing = true;
                main.scrollLeft = headScroll.scrollLeft;
                syncing = false;
            }, { passive: true });
            main.addEventListener('scroll', function () {
                if (syncing) return; syncing = true;
                headScroll.scrollLeft = main.scrollLeft;
                syncing = false;
            }, { passive: true });
            // v141：吸顶 top 动态实测逻辑提取为顶层 watchHeadStickyTop（与 ZtTrack 共用）
            watchHeadStickyTop(headScroll);
        }

        /** 激活：以原站当前行序为「全部」数据 → 隐藏原表 → 显示面板 → 拉分类数据 */
        function activate() {
            if (window.__ZT_TRACK__ && window.__ZT_TRACK__.isActive()) window.__ZT_TRACK__.hide();  // TODO85 互斥
            if (window.__ZT_LADDER__ && window.__ZT_LADDER__.hide) window.__ZT_LADDER__.hide();      // TODO90 互斥
            if (window.__ZT_HOT__ && window.__ZT_HOT__.hide) window.__ZT_HOT__.hide();              // TODO92 互斥
            if (!ensureTab()) return;
            var restored = tryRestorePoolCache();
            // v173 诊断：统计 ztPoolRows 中"残缺行"数量（code 在但缺涨停池专有字段）——
            // 区分「行缺失(miss)」与「行残缺(partial)」两种导致专有列空白的不同根因。
            var missPoolRows = 0;
            var partialRows = 0;
            for (var ci = 0; ci < ztCodes.length; ci++) {
                var crow = ztPoolRows[ztCodes[ci]];
                if (!crow) { missPoolRows++; continue; }
                if (!isFullPoolRow(crow)) partialRows++;
            }
            try { console.log('[ZT-CLS] activate pool rows=' + Object.keys(ztPoolRows).length
                + ' codes=' + ztCodes.length + ' miss=' + missPoolRows + ' partial=' + partialRows
                + ' cacheRestored=' + restored); } catch (eLog) { /* 忽略 */ }
            // 分类数据源只允许来自涨停池接口/缓存；读取当前 DOM 会把连板池/炸板池代码误当涨停池行
            if (!ztCodes.length) {
                var boxVm = document.querySelector('.stcokList-box');
                boxVm = boxVm && boxVm.__vue__;
                if (boxVm && boxVm.nowType !== 'limit_up_pool') switchOriginalTab(0);
            }
            // 分页响应与分类响应到达时间不同，固定延迟强制重建一次，确保全部 37 条最终落地
            setTimeout(function () {
                if (state.active) ZtClassify.forceRender();
            }, 1500);
            // 每次进入分类默认「全部 + 最终涨停时间升序」；该排序也避免 render() 读取当前池 DOM 行序
            state.theme = '__all__';
            state.sortKey = 'last';
            state.sortDesc = false;
            state.active = true;
            try { console.log('[ZT-CLS] activate enter codes=' + ztCodes.length); } catch (eLog) { /* 忽略 */ }
            markTab(2);   // TODO92：热点 tab 插入后，分类高亮由 idx1 后移到 idx2
            var panel = ensurePanel();
            if (!panel) { try { console.log('[ZT-CLS] activate ABORT: ensurePanel=null'); } catch (eLog) { /* 忽略 */ } return; }
            state.panel = panel;
            panel.style.display = 'flex';
            hideOriginal(true);
            try { console.log('[ZT-CLS] activate shown: panel=' + panel.style.display
                + ' headerHid=' + !!(state.header && state.header.style.display === 'none')
                + ' tableHid=' + !!(state.table && state.table.style.display === 'none')); } catch (eLog) { /* 忽略 */ }
            try {
                fetchBoardGroup(false);
            } catch (eCls) {
                try { console.log('[ZT-CLS] activate ERR after show: ' + eCls.message); } catch (eLog) { /* 忽略 */ }
            }
            state.sig = '';   // 路由切走重建后内容为空，强制重建
            try { render(); } catch (eR) {
                try { console.log('[ZT-CLS] render ERR: ' + eR.message); } catch (eLog) { /* 忽略 */ }
            }
        }

        /** 停用：恢复原表显示 + 收起面板（自建栏高亮由调用方 markTab 设置） */
        function deactivate() {
            // 低频事件直接打调用栈前 2 层，定位是谁把激活面板退回的
            try { console.log('[ZT-CLS] deactivate stack=' + String(new Error().stack || '').split('\n').slice(1, 3).join(' <- ')); } catch (eLog) { /* 忽略 */ }
            state.active = false;
            if (state.header) state.header.style.display = '';
            if (state.table) state.table.style.display = '';
            if (state.panel) state.panel.style.display = 'none';
        }

        /** 隐藏原站表头/表体（Vue 重渲染新节点后 sync 会重新隐藏）；show=true 隐藏 */
        function hideOriginal(show) {
            var box = document.querySelector('.stcokList-box');
            if (!box) return;
            state.header = box.querySelector('.select-wrapper-top .tab-box');
            state.table = box.querySelector('.table-wrapper');
            if (state.header) state.header.style.display = show ? 'none' : '';
            if (state.table) state.table.style.display = show ? 'none' : '';
        }

        /** 面板事件委托：题材切换 + 表头排序 */
        function bindPanel(panel) {
            panel.addEventListener('click', function (e) {
                var t = e.target;
                while (t && t !== panel && !(t.getAttribute && t.getAttribute('data-theme'))) t = t.parentElement;
                if (t && t !== panel) {
                    state.theme = t.getAttribute('data-theme') || '__all__';
                    state.sig = '';
                    render();
                    return;
                }
                t = e.target;
                while (t && t !== panel && !(t.getAttribute && t.getAttribute('data-sort'))) t = t.parentElement;
                if (!t || t === panel) return;
                var k = t.getAttribute('data-sort');
                if (state.sortKey === k) state.sortDesc = !state.sortDesc;
                else { state.sortKey = k; state.sortDesc = k !== 'name'; }
                state.sig = '';
                render();
            });
            // TODO84：原因分类开关——headWrapHtml 每次 render 重建，change 事件委托到 panel
            panel.addEventListener('change', function (e) {
                var t = e.target;
                if (!t || !t.classList || !t.classList.contains('zt-cls-reason-ck')) return;
                toggleLog('CHANGE', 'checked=' + t.checked + ' reasonMode(before)=' + state.reasonMode
                    + ' active=' + state.active + ' panelInDoc=' + (state.panel && document.contains(state.panel) ? 1 : 0));
                state.reasonMode = t.checked ? 1 : 0;
                try { lsSet('zt_cls_reason_mode_v1', state.reasonMode ? '1' : ''); } catch (eIgn) { /* 忽略 */ }
                boardFetchedDate = '';   // 允许 fetchBoardGroup 重新拉取/重建
                boardVersion++;
                if (state.reasonMode) {
                    // 原因分组：直接用当前池行（历史日期时池行即该日数据，原因同样正确）
                    boardGroups = buildGroupsFromPoolRows();
                    intradayGroupVersion = ztVersion;  // v152：保留 boardGroupsRaw 供退出时恢复
                    toggleLog('GROUPS', 'reason 分组=' + groupNames() + ' 池代码=' + ztCodes.length
                        + ' 实时行=' + Object.keys(ztPoolRows).length + '/' + Object.keys(rowData).length);
                } else {
                    // 回到同花顺题材：同步恢复已加载分组，后台再刷新（v152）
                    restoreBoardGroups();
                    toggleLog('GROUPS', '题材分组=' + groupNames() + ' boardGroupsRaw=' + (boardGroupsRaw ? 1 : 0));
                }
                syncThemeAfterToggle();  // v153：全部/失效分类改为新分组第一组，列表立即变化
                toggleLog('THEME', 'theme=' + state.theme + ' ztVersion=' + ztVersion + ' boardVersion=' + boardVersion);
                // v154：参考涨停追踪 toggleReasonMode 的 render() 即时重建——不再只靠 80ms 延迟，
                // 同步渲染一次（forceRender 清签名绕过 sig 早退），延时保留兜底 Vue 重渲染覆盖
                ZtClassify.forceRender();
                scheduleZtClassifyRender();
            });
        }

        /** 签名变化才重建面板 DOM（避免 MutationObserver 反复写 DOM） */
        function render() {
            if (!state.panel || !state.active) {
                toggleLog('RENDER-SKIP', 'panel=' + !!state.panel + ' active=' + state.active);
                return;
            }
            // 「全部」只在原站当前就是涨停池时同步 DOM 行序；其他池 DOM 不能污染分类数据源
            if (state.theme === '__all__' && !state.sortKey) {
                var vmNow = document.querySelector('.stcokList-box');
                vmNow = vmNow && vmNow.__vue__;
                if (vmNow && vmNow.nowType === 'limit_up_pool') {
                    var domCodes = readDomCodes();
                    if (domCodes.length && domCodes.join(',') !== ztCodes.join(',')) {
                        ztCodes = domCodes;
                        ztVersion++;
                    }
                }
            }
            // 「原因分类」模式：盘中实时池行增加/变化时重建题材分组，避免使用上一次的旧分类
            if (state.reasonMode && isTradingSession(bjToday()) && intradayGroupVersion !== ztVersion) {
                boardGroups = buildGroupsFromPoolRows();
                boardVersion++;
                intradayGroupVersion = ztVersion;
            }
            // TODO84 同花顺题材模式：池行变化时用原始接口分组重过滤（不重新请求接口）
            // TODO89 修复：池接口无数据时按空池过滤会清空题材分组，导致降级行/列与分组错位，
            // 此时必须保留原始分组（降级展示靠它取代码）
            if (!state.reasonMode && boardGroupsRaw && ztCodes.length && boardFilteredVersion !== ztVersion) {
                boardGroups = filterBoardGroupsByPool(boardGroupsRaw, ztCodes);
                boardFilteredVersion = ztVersion;
                boardVersion++;
            }
            var sig = ztVersion + '|' + boardVersion + '|' + state.theme
                + '|' + state.sortKey + '|' + state.sortDesc + '|' + (ztDate || '');
            toggleLog('RENDER-SIG', 'sig=' + sig + ' old=' + state.sig + ' theme=' + state.theme
                + ' reasonMode=' + state.reasonMode + ' groups=' + groupNames()
                + ' panelInDoc=' + (document.contains(state.panel) ? 1 : 0));
            if (sig === state.sig) return;
            state.sig = sig;
            // TODO82 问题1：列头/标题/表体分容器更新（sticky 容器与 main 独立横滚，见 bindClsScrollSync）
            var clsNow = clsRows();
            state.panel.querySelector('.zt-cls-side').innerHTML = sideHtml();
            state.panel.querySelector('.zt-cls-head-wrap').innerHTML = headWrapHtml(clsNow);
            state.panel.querySelector('.zt-cls-head-scroll .zt-cls-head-row').innerHTML = headRowHtml();
            state.panel.querySelector('.zt-cls-main').innerHTML = mainHtml(clsNow);
            toggleLog('RENDER-DONE', 'rows=' + clsNow.length + ' codes=' + clsNow.map(function (r) { return r.code; }).join(','));
        }

        /**
         * v153：切换数据源后校准选中分类。
         * 「全部」下 pickCodes 永远返回整个涨停池，勾选/取消开关时右侧列表看起来毫无变化；
         * 当前分类在新分组中不存在时也会得到空列表。两种场景都自动选中新分组第一组，
         * 保证列表立即反映新分类（与涨停追踪 toggleReasonMode 行为一致）。
         */
        function syncThemeAfterToggle() {
            var gs = (boardGroups && boardGroups.groups) || [];
            for (var i = 0; i < gs.length; i++) {
                if (gs[i].name === state.theme) return;   // 原分类仍有效，保持不变
            }
            state.theme = gs.length ? gs[0].name : '__all__';
        }

        /**
         * v152：退出「原因分类」时恢复同花顺题材分组。
         * 旧逻辑清空 boardGroupsRaw 且 fetchBoardGroup(true) 强制跳过本地缓存——接口
         * 失败/返回空时 boardGroups 永久为 null，列表空白，必须刷新页面才恢复。
         * 现在保留原始分组：先用内存分组按当前池重过滤同步恢复，再让 fetchBoardGroup(false)
         * 走缓存/网络后台刷新，刷新失败也不会覆盖已恢复的列表。
         */
        function restoreBoardGroups() {
            boardFetchedDate = '';   // 允许重新读缓存/接口
            if (boardGroupsRaw) {
                boardGroups = filterBoardGroupsByPool(boardGroupsRaw, ztCodes);
                boardFilteredVersion = ztVersion;
            }
            fetchBoardGroup(false);
        }

        /**
         * 主动拉取题材分类。
         * TODO84 数据源规则：默认走 board_group_data 同花顺题材接口（当日16点前接口返回
         * 上一交易日数据，按 filterBoardGroupsByPool 规则对当前池过滤后使用）；
         * 开启「原因分类」开关后盘中改用实时涨停池 reason_type 分组（TODO69 原行为）。
         */
        function fetchBoardGroup(force) {
            var today = bjToday();
            var intraday = isTradingSession(today);
            var date = ztDate || (intraday ? today : findCachedDate('zt_cls_board_v3_')) || today;
            if (!ztDate && date && date <= today) ztDate = date;
            // 仅「原因分类」模式盘中按实时池行重建分组；重复调用不能递增版本，否则 observer 死循环
            if (intraday && state.reasonMode) {
                if (!force && boardFetchedDate === today && intradayGroupVersion === ztVersion && boardGroups) return;
                boardGroups = buildGroupsFromPoolRows();
                boardVersion++;
                intradayGroupVersion = ztVersion;
                boardFetchedDate = today;
                scheduleZtClassifyRender();
                return;
            }
            if (!force && boardFetchedDate === date && boardGroups) return;
            // 先读本机缓存：历史已收盘日长期复用；当日 TTL 内复用，避免重复请求
            var cached = force ? null : cacheRead('zt_cls_board_v3_', date);
            if (cached && cached.groups) {
                // TODO89：v3 缓存带 meta（rise/board_name），用于 limit_up_pool 无数据时降级展示
                boardGroupsRaw = { groups: cached.groups, byCode: cached.byCode || Object.create(null), meta: cached.meta || Object.create(null) };
                // v155：原因分类开启时题材结果只能进 raw（供关闭时恢复），
                // 不能覆盖 boardGroups——日志证实盘后 sync() 读缓存会把原因分组打回题材分组
                if (!state.reasonMode) {
                    boardGroups = (!ztCodes || !ztCodes.length) ? boardGroupsRaw : filterBoardGroupsByPool(boardGroupsRaw, ztCodes);
                    boardFilteredVersion = ztVersion;
                    boardVersion++;
                }
                boardFetchedDate = date;
                scheduleZtClassifyRender();
                return;
            }
            boardFetchedDate = date;
            if (typeof nativeFetch !== 'function') return;
            nativeFetch.call(window, proxify(classifyUrl(date)))
                .then(function (r) { return r.json(); })
                .then(function (payload) {
                    var parsed = parseBoardGroup(payload);
                    if (parsed.groups.length) {
                        boardGroupsRaw = parsed;
                        // v155：同缓存分支——原因分类开启时只更新 raw，不覆盖当前显示的原因分组
                        if (!state.reasonMode) {
                            boardGroups = (!ztCodes || !ztCodes.length) ? parsed : filterBoardGroupsByPool(parsed, ztCodes);
                            boardFilteredVersion = ztVersion;
                            boardVersion++;
                        }
                        cacheWrite('zt_cls_board_v3_', date,
                            { groups: parsed.groups, byCode: parsed.byCode, meta: parsed.meta });
                        scheduleZtClassifyRender();
                    }
                })
                .catch(function (e) {
                    // 失败允许下次激活重试（代理偶发抖动）；控制台留痕便于排查
                    boardFetchedDate = '';
                    console.warn('涨停题材分类拉取失败:', e && e.message);
                });
        }

        /** applyUiOverrides 主流程调用：注入 tab；激活态时维持隐藏与渲染 */
        var CLS_SYNC_LAST = 0;
        var CLS_MISS_LOG_AT = 0;   // v172：clsRows 缺涨停池专属行诊断日志限频
        function sync() {
            if (!ensureTab()) return;
            if (!state.active) return;
            // 限频 3 秒打印守卫执行状态（低频，定位面板退回类问题）
            try {
                var nowC = Date.now();
                if (nowC - CLS_SYNC_LAST > 3000) {
                    CLS_SYNC_LAST = nowC;
                    var pNow = state.panel;
                    console.log('[ZT-CLS] sync-guard active=1 inDoc=' + (pNow && document.contains(pNow) ? 1 : 0)
                        + ' disp=' + (pNow ? pNow.style.display : 'null')
                        + ' tableHid=' + (state.table && state.table.style.display === 'none' ? 1 : 0));
                }
            } catch (eLog) { /* 忽略 */ }
            tryRestorePoolCache();
            fetchBoardGroup(false);   // 交易日/缓存变化后再试（内部按日期去重）
            // TODO89：limit_up_pool 无数据但题材分类可用时，加载降级缓存（按交易日仅一次）
            if ((!ztCodes || !ztCodes.length) && boardGroupsRaw && (boardGroupsRaw.groups || []).length) {
                ensureFallbackCache();
            }
            var panel = ensurePanel();
            if (panel) {
                // 路由切回后是新节点，必须重置签名，否则 render() 会误判为已渲染而留下空面板
                if (state.panel !== panel) { state.panel = panel; state.sig = ''; }
                panel.style.display = 'flex';
            }
            hideOriginal(true);
            render();
        }

        // 页面初始化即预热缓存：刷新 URL 后分类面板立即可用，不必等池接口 XHR 到达
        setTimeout(function () { tryRestorePoolCache(); }, 0);

        return {
            sync: sync, activate: activate, deactivate: deactivate, fetchBoardGroup: fetchBoardGroup,
            markTab: markTab,
            savePoolCache: savePoolCache, tryRestorePoolCache: tryRestorePoolCache,
            parseBoardGroup: parseBoardGroup, pickCodes: pickCodes, sortRows: sortRows,
            /** TODO89 降级展示纯函数（供单测）：题材元信息 → 表格行 */
            fallbackRow: fallbackRow, boardNumOf: boardNumOf,
            classifyUrl: classifyUrl, summaryImageUrl: summaryImageUrl,
            boardCacheSettled: boardCacheSettled,
            isTradingSession: isTradingSession,
            buildGroupsFromPoolRows: buildGroupsFromPoolRows,
            /** TODO74：盘中定时刷新复用——按池索引重拉原站池数据（同池重拉也无闪烁） */
            switchOriginalTab: switchOriginalTab,
            isActive: function () { return state.active; },
            theme: function () { return state.theme; },
            /** TODO84：原因分类开关诊断/单测入口 */
            stateReasonMode: function () { return state.reasonMode; },
            /** v154 诊断：读取涨停分类当前状态，控制台 `__ZT_CLS__.diag()` */
            diag: function () {
                return { reasonMode: state.reasonMode, active: state.active, theme: state.theme,
                    groups: groupNames(), ztCodes: ztCodes.length, sig: state.sig,
                    panelInDoc: !!(state.panel && document.contains(state.panel)) };
            },
            setStateReasonMode: function (v) {
                toggleLog('CHANGE', 'via setStateReasonMode v=' + v + ' before=' + state.reasonMode);
                state.reasonMode = v ? 1 : 0;
                try { lsSet('zt_cls_reason_mode_v1', state.reasonMode ? '1' : ''); } catch (eIgn) { /* 忽略 */ }
                boardFetchedDate = '';
                boardVersion++;
                if (state.reasonMode) {
                    boardGroups = buildGroupsFromPoolRows();
                    intradayGroupVersion = ztVersion;
                } else {
                    restoreBoardGroups();
                }
                syncThemeAfterToggle();  // v153：与面板开关一致，切换后自动选中新分组第一组
                scheduleZtClassifyRender();
            },
            /** 数据到货后强制重建，避免渲染签名未变化留下空面板 */
            forceRender: function () { state.sig = ''; render(); },
            /** 再次进入涨停强度时复位到涨停池：隐藏分类面板、清交互标记、切回原站涨停池 */
            resetToDefault: function () {
                deactivate();
                state.active = false;
                if (state.bar) state.bar.__ztUserInteracted = false;
                markTab(0);
                switchOriginalTab(0);
            }
        };
    })();

    /** 分类数据到货后延迟刷新（与 Vue 渲染错开，避免竞态） */
    function scheduleZtClassifyRender() {
        setTimeout(function () { ZtClassify.forceRender(); }, 80);
    }

    /** 父应用再次激活涨停强度时 iframe 不重载，通过消息把自建页复位到默认涨停池 */
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('message', function (e) {
            if (e && e.data && e.data.type === 'dailystock:ztfocus:activate') {
                ZtClassify.resetToDefault();
            }
        });
    }

    // ---------- 筛选条件弹窗（自建独立 DOM：打开/关闭/应用全部自控，不依赖 vendor 弹层内部状态） ----------
    var FILTER_DIALOG_HTML = '<div class="zt-fd-head">筛选条件<span class="zt-fd-x" title="关闭并应用">×</span></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">最后涨停</span>'
        + '<input class="zt-pf-in" data-k="timeStart" placeholder="09:25" maxlength="5">'
        + '<i>~</i>'
        + '<input class="zt-pf-in" data-k="timeEnd" placeholder="14:50" maxlength="5"></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">涨停形态</span>'
        + '<label class="zt-pf-ck"><input type="checkbox" value="换手板">换手板</label>'
        + '<label class="zt-pf-ck"><input type="checkbox" value="一字板">一字板</label>'
        + '<label class="zt-pf-ck"><input type="checkbox" value="T字板">T字板</label>'
        + '<span class="zt-pf-hint">全不选=全部</span></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">板数</span>'
        + '<input class="zt-pf-in zt-pf-num" data-k="lbMin" placeholder="1" inputmode="numeric">'
        + '<i>~</i>'
        + '<input class="zt-pf-in zt-pf-num" data-k="lbMax" placeholder="10" inputmode="numeric"></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">市值(亿)</span>'
        + '<input class="zt-pf-in zt-pf-num" data-k="mvMin" placeholder="20" inputmode="numeric">'
        + '<i>~</i>'
        + '<input class="zt-pf-in zt-pf-num" data-k="mvMax" placeholder="500" inputmode="numeric"></div>'
        + '<div class="zt-fd-foot">'
        + '<button class="zt-fd-apply" type="button">应用筛选</button>'
        + '<button class="zt-fd-clear" type="button">清空条件</button>'
        + '<span class="zt-pf-hint">条件自动记忆</span></div>';

    /** 创建自建筛选弹窗（遮罩+对话框常驻 body，display 切换；绑定交互）；幂等 */
    function ensureFilterDialog() {
        if (document.getElementById('ztFilterMask')) return;
        var mask = document.createElement('div');
        mask.id = 'ztFilterMask';
        mask.className = 'zt-filter-mask';
        mask.style.display = 'none';
        var box = document.createElement('div');
        box.innerHTML = '<div class="zt-filter-dialog">' + FILTER_DIALOG_HTML + '</div>';
        var dialog = box.firstChild;
        mask.appendChild(dialog);
        document.body.appendChild(mask);
        // 读取输入 → prefs
        function collect() {
            Array.prototype.forEach.call(dialog.querySelectorAll('input[data-k]'), function (inp) {
                filterPrefs[inp.getAttribute('data-k')] = String(inp.value || '').trim();
            });
            filterPrefs.types = [];
            Array.prototype.forEach.call(dialog.querySelectorAll('.zt-pf-ck input'), function (c2) {
                if (c2.checked) filterPrefs.types.push(c2.value);
            });
        }
        /** 关闭弹窗：保存条件；apply=true 时应用筛选重渲染列表（关闭即生效） */
        function close(apply) {
            collect();
            saveFilterPrefs();
            mask.style.display = 'none';
            if (apply) applyFilters();
        }
        /** 回填：prefs → 输入框 */
        function fillInputs() {
            Array.prototype.forEach.call(dialog.querySelectorAll('input[data-k]'), function (inp) {
                var k = inp.getAttribute('data-k');
                inp.value = filterPrefs[k] !== undefined && filterPrefs[k] !== null ? filterPrefs[k] : '';
            });
            Array.prototype.forEach.call(dialog.querySelectorAll('.zt-pf-ck input'), function (c2) {
                c2.checked = filterPrefs.types.indexOf(c2.value) >= 0;
            });
        }
        // 应用筛选 = 保存 + 应用 + 关闭；× 与遮罩空白同效（关闭即生效）
        dialog.querySelector('.zt-fd-apply').addEventListener('click', function () { close(true); });
        dialog.querySelector('.zt-fd-x').addEventListener('click', function () { close(true); });
        mask.addEventListener('click', function (e) {
            if (e.target === mask) close(true);
        });
        // 清空条件：复位 + 立即应用（弹窗保持打开，便于继续设置）
        dialog.querySelector('.zt-fd-clear').addEventListener('click', function () {
            var base = emptyFilters();
            for (var k in base) filterPrefs[k] = base[k];
            saveFilterPrefs();
            fillInputs();
            applyFilters();
        });
        // 打开：回填 + 显示
        mask.__ztOpen = function () {
            fillInputs();
            mask.style.display = 'flex';
        };
    }

    /** 在原站筛选触发器（.checkbox-popup）旁注入「条件筛选」入口按钮；幂等（vendor 重渲染后自动补建） */
    function ensureFilterEntry() {
        var anchor = document.querySelector('.stcokList-box .checkbox-box .checkbox-popup')
            || document.querySelector('.checkbox-box .checkbox-popup')
            || document.querySelector('.checkbox-popup');
        if (!anchor || !anchor.parentElement || anchor.parentElement.querySelector('.zt-filter-btn')) return;
        var btn = document.createElement('span');
        btn.className = 'zt-filter-btn';
        btn.textContent = '条件筛选';
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            var mask = document.getElementById('ztFilterMask');
            if (mask && mask.__ztOpen) mask.__ztOpen();
        });
        if (anchor.nextSibling) anchor.parentElement.insertBefore(btn, anchor.nextSibling);
        else anchor.parentElement.appendChild(btn);
    }

    /** 原站分页依赖 document scroll；列表改为内层滚动后需把触底事件转发给原站 Vue */
    function bindOriginalTableScroll() {
        var box = document.querySelector('.stcokList-box');
        if (!box) return;
        var table = null;
        for (var i = 0; i < box.children.length; i++) {
            var child = box.children[i];
            if (child.classList && child.classList.contains('table-wrapper')) {
                table = child;
                break;
            }
        }
        if (!table || table.__ztScrollForwardBound) return;
        table.__ztScrollForwardBound = true;
        table.addEventListener('scroll', function () {
            // 只在接近内层列表底部时转发，避免每次滚动都触发原站翻页
            if (table.scrollHeight - table.scrollTop - table.clientHeight > 80) return;
            if (table.__ztLoadMoreTimer) return;
            table.__ztLoadMoreTimer = setTimeout(function () {
                table.__ztLoadMoreTimer = null;
                var evt;
                if (typeof Event === 'function') evt = new Event('scroll');
                else if (typeof document.createEvent === 'function') {
                    evt = document.createEvent('Event');
                    evt.initEvent('scroll', false, false);
                }
                if (evt) document.dispatchEvent(evt);
            }, 120);
        }, { passive: true });
    }

    // ===== TODO76/77：池列表定制（实例覆盖 initSort，时机精确） =====
    // TODO76：炸板池（open_limit_pool）默认排序 order_field 由 199112（涨幅）改为 330324（最后涨停
    // 时间降序）；服务端列配置曾被旧版注入污染含 330324，需剔除恢复；涨幅列头不显示排序红标。
    // TODO77：新增列——连板池（continuous_limit_pool）加涨停原因(9001)/首次涨停时间(330323)/
    // 最后涨停时间(330324)/开板次数(9002)，默认保持原有几天几板(330329)排序；炸板池加
    // 首次涨停时间(330323)/最后涨停时间(330324)（开板次数 9002 原站已有）。列显示顺序与样式
    // 参考涨停池（时间列为 isBig 大字样式，样式由 vendor tabListObj 定义自动继承）。
    // 实现：实例覆盖 vendor initSort（findSortTargets 定位实例后一次性覆盖，拦住所有调用点）。
    // vendor 调用时序为"拉配置 → tabListName 赋值 → initSort() → 组装请求参数"，覆盖体恰好在
    // 配置赋值之后、请求组装之前执行：列注入/剔除后 field 参数自然干净，列与数据对齐一致；
    // 排序状态改写（请求参数用 nowOrderField/nowOrdeType，表头箭头渲染用 nowSortIndex/sort）。
    // 用户主动点击列头排序走 handleSort，不受覆盖影响（仅 initSort 默认态被改）。

    /** 炸板池默认排序字段：最后涨停时间（last_limit_up_time）；vendor 原默认：涨幅 199112 */
    var OPEN_POOL_SORT_FIELD = '330324';
    /** TODO77 连板池/炸板池注入列已合并进 POOL_BASE_FIELDS 基线常量（TODO78 硬重置方案）。
     *  TODO78 两池列清单期望基线 = 原站默认 field + 注入列。
     *  背景：vendor 会把列清单自动保存到服务端并跨次拉回，且存在串池污染迹象
     *  （连板池清单结构出现在炸板池渲染中）。逐字段剔除无法穷举污染形态，
     *  initSort 覆盖体（配置赋值后、渲染与请求组装前）直接硬重置为基线，对污染完全免疫；
     *  本页列布局由定制全量定义，覆盖服务端自定义列配置可接受。 */
    var POOL_BASE_FIELDS = {
        // 涨停池：原站原生 field 顺序（统一接管后列位置恒定，原因/时间列渲染免疫错位）
        // v165：封单量 133971 → 成交金额 19（用户要求列表显示成交额，封单额 133970 保留）
        limit_up_pool: ['199112', '10', '9001', '330323', '330324', '330325', '9002', '330329', '19', '133970', '1968584', '3475914', '9003'],
        // 炸板池：显示顺序同涨停池（涨幅,最新,原因,首停,末停,开板次数,...）。
        // 注意必须含 '10'（最新列）：zt_ui_override.css 用 nth-child(3) 隐藏"最新"列
        // （最新价已由 appendPriceSubText 改写为涨幅下方小字），若炸板池缺 10 列，
        // 该规则会错位命中"涨停原因"列将其隐藏（v111 诊断日志+截图定位）。
        open_limit_pool: ['199112', '10', '9001', '330323', '330324', '9002', '48', '1968584', '19', '3475914', '9003'],
        // v165：连板池同涨停池，封单量 133971 → 成交金额 19（封单额 133970 保留）
        continuous_limit_pool: ['199112', '10', '9001', '330323', '330324', '9002', '330329', '330325', '19', '133970', '1968584', '3475914', '3541450'],
        // TODO78 扩展：冲刺涨停/跌停池统一处理（原因列顺序同涨停池=插在"最新"列后；
        // 跌停池 330333/330334=首/末跌停时间，vendor 原生即有）
        limit_up: ['199112', '10', '9001', '48', '1968584', '19', '3475914', '9003'],
        lower_limit_pool: ['199112', '10', '9001', '330333', '330334', '1968584', '3475914']
    };

    /** 递归定位持有排序/列状态的实例（vendor 排序逻辑不在 TabPanel 原型链上，沿 $children 树找） */
    function findSortTargets() {
        var found = [];
        var roots = [];
        var box = document.querySelector('.stcokList-box');
        if (box && box.__vue__) roots.push(box.__vue__);
        var wrapper = document.querySelector('.stcokList-box .select-wrapper-top .tab-panel-wrapper');
        var pvm = wrapper && wrapper.closest('[data-v-33461d16]');
        if (pvm && pvm.__vue__ && roots.indexOf(pvm.__vue__) < 0) roots.push(pvm.__vue__);
        var seen = [];
        function walk(obj, depth) {
            if (!obj || depth > 6) return;
            for (var i = 0; i < seen.length; i++) { if (seen[i] === obj) return; }
            seen.push(obj);
            if (typeof obj.initSort === 'function' && typeof obj.nowType === 'string') found.push(obj);
            var kids = obj.$children;
            if (kids && kids.length) {
                for (var k = 0; k < kids.length; k++) walk(kids[k], depth + 1);
            }
        }
        for (var r = 0; r < roots.length; r++) walk(roots[r], 0);
        return found;
    }

    /** TODO78 修复：vendor nowChangeList 初始值为字符串 ""（data 定义 t.nowChangeList=""），
     *  正常用户操作（点大 tab 切换/选日期/勾选筛选）才会把它置为对象 {date,filter,brush,today,
     *  preDate,stat}。本页原站池 tab 栏被隐藏，用户/自动刷新走适配器自建栏 → switchOriginalTab
     *  路径，绕过了上述初始化 → vendor 交易状态轮询 getDateAfterInit 对字符串写 .stat 抛
     *  "Cannot create property 'stat' on string ''" → 刷数据链（getBrushStatInterval/getDate）
     *  中断，切池渲染半途而废（DOM 残留其他池内容、列头点击失效）。这里在实例就绪时把
     *  字符串态 patch 为规范对象（字段参考 vendor changeTopIndex 的初始化结构），幂等。 */
    function patchNowChangeList(t) {
        try {
            if (typeof t.nowChangeList !== 'string') return;
            t.nowChangeList = {
                date: t.nowDate || '',
                today: t.todayDate || '',
                preDate: t.preDate || '',
                filter: '',
                brush: !!t.brush,
                stat: t.myStat || ''
            };
        } catch (e) { /* patch 失败不影响主流程 */ }
    }

    /** 池列表定制入口（幂等）：实例覆盖 initSort。
     *  覆盖体在原逻辑后执行：按池硬重置列清单为期望基线并修正默认排序与表头箭头索引。 */
    function ensureOpenPoolSort() {
        var targets = findSortTargets();
        for (var i = 0; i < targets.length; i++) {
            var t = targets[i];
            if (!t || t.__ztOpenPoolSortWrapped) continue;
            t.__ztOpenPoolSortWrapped = true;
            patchNowChangeList(t);
            var origInitSort = t.initSort;
            t.initSort = function () {
                // 前置：硬重置列清单为期望基线（对服务端配置污染免疫），vendor initSort
                // 基于干净清单设置默认排序与箭头索引
                try {
                    if (Array.isArray(this.tabListName) && this.tabListName.length) {
                        var base = POOL_BASE_FIELDS[this.nowType];
                        if (base) {
                            this.tabListName = base.slice();
                            this.tabListNameRender = base.slice();
                        }
                    }
                } catch (e) { /* 重置失败不影响 vendor 原逻辑 */ }
                var ret = origInitSort.apply(this, arguments);
                // 后置：仅改写定制排序状态（vendor initSort 已按基线设置好默认态）
                try {
                    if (this.nowType === 'open_limit_pool') {
                        // 炸板池默认排序：最后涨停时间降序；红标显示在最后涨停时间列（与涨停池一致）
                        this.sort = 'down';
                        this.nowOrderField = OPEN_POOL_SORT_FIELD;
                        this.nowOrdeType = '0';
                        this.nowSortIndex = this.tabListName.indexOf(OPEN_POOL_SORT_FIELD);
                    } else if (this.nowType === 'continuous_limit_pool') {
                        // 连板池排序保持 vendor 默认（几天几板 330329 降序）；重算箭头索引
                        this.nowSortIndex = this.tabListName.indexOf('330329');
                    }
                } catch (e) { /* 状态修正失败不影响 vendor 原逻辑 */ }
                return ret;
            };
        }
    }

    /** TODO78 修复：vendor 拉数据锁 isLoadFlag（true=空闲）在请求挂起（代理波动无响应）时
     *  永不复位 → 切池/手动刷新/vendor 盘中轮询全部静默短路（第二次切池不渲染、刷新无请求
     *  的根因）。触发拉取前强制复位该锁与 isLoading，保证重拉一定发出。 */
    function resetPoolLoadLock(t) {
        try {
            t.isLoadFlag = true;
            t.isLoading = false;
        } catch (e) { /* 锁字段不存在时忽略 */ }
    }

    /** TODO75：手动刷新当前池——点击当前选中池 tab 时触发（vendor 同池调用不重拉数据）。
     *  @param poolValue 池类型值（TAB_VALUES 之一）；与当前实例 nowType 一致才重拉
     *  @returns 是否命中当前池并已触发重拉 */
    function refreshPoolTabIfCurrent(poolValue) {
        if (!poolValue) return false;
        var targets = findSortTargets();
        for (var i = 0; i < targets.length; i++) {
            var t = targets[i];
            if (t && t.nowType === poolValue && typeof t.getTableInitData === 'function') {
                try {
                    resetPoolLoadLock(t);
                    t.getTableInitData();
                } catch (e) { /* 重拉失败保持现状 */ }
                return true;
            }
        }
        return false;
    }

    // ===== TODO75：涨停聚焦设置弹窗（定时刷新开关 + 间隔秒数） =====
    // 入口在筛选按钮旁；存储 zt_focus_settings_v1 = {refreshEnabled:0|1, intervalSec:数字}。
    // 间隔语义：0=预警数据变化触发实时刷新（沿用页面各自节流）；N 秒=距上次刷新最小 N 秒。

    /** 设置弹窗 HTML（复用筛选弹窗遮罩/对话框样式类） */
    var SETTINGS_DIALOG_HTML = '<div class="zt-fd-head">涨停聚焦设置<span class="zt-fd-x" title="取消">×</span></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">交易时间定时刷新</span>'
        + '<label class="zt-pf-ck"><input type="radio" name="zt-ref-en" value="1">开启</label>'
        + '<label class="zt-pf-ck"><input type="radio" name="zt-ref-en" value="0">关闭</label></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">间隔秒数</span>'
        + '<input class="zt-pf-in zt-pf-num" data-k="intervalSec" type="number" min="0">'
        + '<i>0=预警变化实时刷新；30=最小间隔30秒（默认）</i></div>'
        + '<div class="zt-pf-row"><span class="zt-pf-label">预警轮询间隔</span>'
        + '<input class="zt-pf-in zt-pf-num" data-k="warnPollSec" type="number" min="5">'
        + '<i>秒；原站固定5秒轮询打板预警接口，此处≥5可调大降低请求频率（默认5）</i></div>'
        // TODO94：龙头股标红——题材最近 N 次上榜（0=全部）的前 M 只高频股票标红
        + '<div class="zt-pf-row"><span class="zt-pf-label">龙头股标红</span>'
        + '<i>题材最近</i>'
        + '<input class="zt-pf-in zt-pf-num" data-k="historyRecent" type="number" min="0" max="999">'
        + '<i>次上榜，TOP前</i>'
        + '<input class="zt-pf-in zt-pf-num" data-k="historyTopN" type="number" min="1" max="20">'
        + '<i>股票</i></div>'
        + '<div class="zt-pf-hint">龙头股标红：题材最近N次上榜，TOP前M股票（0=统计全部日期，默认20次/7只；同频次取最早涨停）</div>'
        + '<div class="zt-pf-hint">刷新条件：页面可见 + 预警数据变化 + 间隔满足（从变化开始计时）。'
        + '页面不可见时变化照常记录，切回可见且间隔已满足时补刷1次；不可见期间无新变化则不刷新。</div>'
        + '<div class="zt-fd-foot"><button class="zt-fd-apply zt-set-save">保存</button>'
        + '<button class="zt-fd-clear zt-set-cancel">取消</button></div>';

    /** 创建自建设置弹窗（遮罩+对话框常驻 body，display 切换）；幂等 */
    function ensureSettingsDialog() {
        if (document.getElementById('ztSettingsMask')) return;
        var mask = document.createElement('div');
        mask.id = 'ztSettingsMask';
        mask.className = 'zt-filter-mask';
        mask.style.display = 'none';
        var box = document.createElement('div');
        box.innerHTML = '<div class="zt-filter-dialog">' + SETTINGS_DIALOG_HTML + '</div>';
        var dialog = box.firstChild;
        mask.appendChild(dialog);
        document.body.appendChild(mask);
        /** 回填：设置 → 控件 */
        function fill() {
            var s = getRefreshSettings();
            var radios = dialog.querySelectorAll('input[name="zt-ref-en"]');
            for (var i = 0; i < radios.length; i++) {
                radios[i].checked = Number(radios[i].value) === s.refreshEnabled;
            }
            var inp = dialog.querySelector('input[data-k="intervalSec"]');
            if (inp) inp.value = s.intervalSec;
            var wp = dialog.querySelector('input[data-k="warnPollSec"]');
            if (wp) wp.value = s.warnPollSec;
            var hr = dialog.querySelector('input[data-k="historyRecent"]');
            if (hr) hr.value = s.historyRecent;
            var hn = dialog.querySelector('input[data-k="historyTopN"]');
            if (hn) hn.value = s.historyTopN;
        }
        /** 读取控件 → 存储 */
        function collect() {
            var enabled = 1;
            var radios = dialog.querySelectorAll('input[name="zt-ref-en"]');
            for (var i = 0; i < radios.length; i++) {
                if (radios[i].checked) enabled = Number(radios[i].value) || 0;
            }
            var sec = parseInt((dialog.querySelector('input[data-k="intervalSec"]') || {}).value, 10);
            if (isNaN(sec) || sec < 0) sec = 0;
            var wp = parseInt((dialog.querySelector('input[data-k="warnPollSec"]') || {}).value, 10);
            if (isNaN(wp) || wp < 5) wp = 5;
            var hr = parseInt((dialog.querySelector('input[data-k="historyRecent"]') || {}).value, 10);
            if (isNaN(hr)) hr = HISTORY_RECENT_DEFAULT;
            hr = Math.max(HISTORY_RECENT_MIN, Math.min(HISTORY_RECENT_MAX, hr));
            var hn = parseInt((dialog.querySelector('input[data-k="historyTopN"]') || {}).value, 10);
            if (isNaN(hn)) hn = HISTORY_TOP_N_DEFAULT;
            hn = Math.max(HISTORY_TOP_N_MIN, Math.min(HISTORY_TOP_N_MAX, hn));
            try {
                localStorage.setItem(REFRESH_SETTINGS_KEY,
                    JSON.stringify({
                        refreshEnabled: enabled, intervalSec: sec, warnPollSec: wp,
                        historyRecent: hr, historyTopN: hn
                    }));
            } catch (e) { /* 存储失败保持内存默认 */ }
        }
        function close(save) {
            if (save) collect();
            mask.style.display = 'none';
        }
        dialog.querySelector('.zt-set-save').addEventListener('click', function () { close(true); });
        dialog.querySelector('.zt-set-cancel').addEventListener('click', function () { close(false); });
        dialog.querySelector('.zt-fd-x').addEventListener('click', function () { close(false); });
        mask.addEventListener('click', function (e) {
            if (e.target === mask) close(false);
        });
        mask.__ztOpen = function () { fill(); mask.style.display = 'flex'; };
    }

    /** 在筛选按钮旁注入"设置"齿轮图标按钮；幂等（vendor 重渲染后随筛选按钮一起补建） */
    function ensureSettingsEntry() {
        var anchor = document.querySelector('.zt-filter-btn');
        if (!anchor || !anchor.parentElement) return;
        if (anchor.parentElement.querySelector('.zt-settings-btn')) return;
        var btn = document.createElement('span');
        btn.className = 'zt-settings-btn';
        btn.title = '涨停聚焦设置';
        // TODO76：齿轮图标（Material settings 路径），颜色随 CSS currentColor 匹配暗色背景
        btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">'
            + '<path d="M19.14 12.94c.04-.31.06-.62.06-.94s-.02-.63-.06-.94l2.03-1.58'
            + 'c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.61-.22l-2.39.96'
            + 'c-.5-.38-1.03-.7-1.62-.94l-.36-2.54C14.3 2.18 14.09 2 13.85 2h-3.7'
            + 'c-.24 0-.45.18-.49.42l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96'
            + 'c-.24-.1-.5 0-.61.22L2.76 8.27c-.12.21-.08.47.12.61l2.03 1.58'
            + 'c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58c-.18.14-.23.41-.12.61'
            + 'l1.92 3.32c.12.22.37.29.61.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54'
            + 'c.04.24.25.42.49.42h3.7c.24 0 .45-.18.49-.42l.36-2.54'
            + 'c.59-.24 1.13-.57 1.62-.94l2.39.96c.24.1.5 0 .61-.22l1.92-3.32'
            + 'c.12-.21.08-.47-.12-.61l-2.03-1.58ZM12 15.5c-1.93 0-3.5-1.57-3.5-3.5'
            + 's1.57-3.5 3.5-3.5 3.5 1.57 3.5 3.5-1.57 3.5-3.5 3.5Z"/></svg>';
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            var mask = document.getElementById('ztSettingsMask');
            if (mask && mask.__ztOpen) mask.__ztOpen();
        });
        if (anchor.nextSibling) anchor.parentElement.insertBefore(btn, anchor.nextSibling);
        else anchor.parentElement.appendChild(btn);
    }

    function applyUiOverrides() {
        try {
            // 把内层滚动触底事件转发给原站分页逻辑，保持涨停池等 tab 能继续加载后续页
            bindOriginalTableScroll();

            // 广告banner：整块移除，避免继续发图片请求和保留跳转逻辑入口
            var banner = document.querySelector('.baner-wrapper');
            if (banner && banner.parentNode) banner.parentNode.removeChild(banner);

            // 打板预警：保留原节点及其 .board-message（Vue 持续刷新列表），
            // 去掉自定义标题与包裹层；移到 6 个数据卡最后并撑满剩余空白区域。
            var wrap = document.querySelector('.swiper-card .swiper-wrapper');
            var warn = document.querySelector('.boardWran-box');
            if (wrap && warn) {
                var header = warn.querySelector('.cell-header');
                if (header && header.parentNode) header.parentNode.removeChild(header);
                var body = warn.querySelector('.cell-body');
                var msg = warn.querySelector('.board-message');
                if (body && msg && msg.parentNode !== warn) {
                    warn.insertBefore(msg, body);
                    if (body.parentNode) body.parentNode.removeChild(body);
                }
                // 位置：始终跟在最后一个数据卡后（Vue 重渲染后也能纠正）
                var cells = wrap.querySelectorAll('.cell-wrapper');
                var lastCell = cells.length ? cells[cells.length - 1] : null;
                if (lastCell && lastCell.parentNode && warn.previousElementSibling !== lastCell) {
                    lastCell.parentNode.insertBefore(warn, lastCell.nextSibling);
                }
                // 预警改为多列列表，禁用原站 swiper 的 transform 翻动，避免列表跳变
                if (msg && !msg.__ztWarnListMode) {
                    var swc = msg.querySelector('.swiper-container');
                    if (swc && swc.swiper && swc.swiper.autoplay) {
                        swc.swiper.autoplay.stop();
                    }
                    msg.__ztWarnListMode = true;
                }
                // 多列网格：按卡片高度算每列条数；倒序显示（最新在左列顶部）
                if (msg) {
                    var wrapperEl = msg.querySelector('.swiper-wrapper');
                    if (wrapperEl) {
                        var slides = wrapperEl.querySelectorAll('.swiper-slide');
                        var rowH = slides.length ? (slides[0].offsetHeight || 18) : 18;
                        var rows = Math.max(1, Math.floor((msg.clientHeight || 90) / Math.max(rowH, 1)));
                        wrapperEl.style.setProperty('--zt-warn-rows', String(rows));
                        // 倒序：按消息内 HH:MM:SS 比较，把末尾较新的消息移到最前
                        // （只移动末尾新增项，不整体反转，避免 Vue 追加后顺序错乱）
                        function warnTime(el) {
                            var m = String((el && el.textContent) || '').match(/\d{2}:\d{2}:\d{2}/);
                            return m ? m[0] : '';
                        }
                        var arr = Array.prototype.slice.call(wrapperEl.children);
                        var needSort = false;
                        for (var k = 1; k < arr.length; k++) {
                            var pt = warnTime(arr[k - 1]), ct = warnTime(arr[k]);
                            if (pt && ct && pt < ct) { needSort = true; break; }
                        }
                        function byTimeDesc(a, b) {
                            var ta = warnTime(a), tb = warnTime(b);
                            if (ta && tb) return ta < tb ? 1 : (ta > tb ? -1 : 0);
                            return 0;
                        }
                        if (needSort) {
                            arr.sort(byTimeDesc);
                            for (var n = 0; n < arr.length; n++) wrapperEl.appendChild(arr[n]);
                            // Vue 可能在本次排序后异步把新消息插回末尾，延迟补排一次
                            setTimeout(function () {
                                var arr2 = Array.prototype.slice.call(wrapperEl.children);
                                arr2.sort(byTimeDesc);
                                for (var m = 0; m < arr2.length; m++) wrapperEl.appendChild(arr2[m]);
                            }, 150);
                        }
                        // 列分隔：DOM 已按时间降序，首列（最新）不加，其余列左侧虚线
                        var sortedSlides = wrapperEl.querySelectorAll('.swiper-slide');
                        for (var si = 0; si < sortedSlides.length; si++) {
                            if (si >= rows) sortedSlides[si].classList.add('zt-warn-col-sep');
                            else sortedSlides[si].classList.remove('zt-warn-col-sep');
                        }
                    }
                    // 最新在最左，滚动保持在左端
                    if (msg.scrollLeft > 0) msg.scrollLeft = 0;
                }
            }

            appendPriceSubText();
            // TODO53：常驻缩小版分时预览条（注入/同步）+ 完整版打开态监听
            syncMiniStrips();
            watchFenshiOpen();
            // TODO53：筛选优化（自建条件弹窗 / 行筛选 / 天梯配色）
            ensureFilterEntry();
            ensureFilterDialog();
            // TODO75：设置弹窗入口（定时刷新开关/间隔）——依赖筛选按钮先注入
            ensureSettingsEntry();
            ensureSettingsDialog();
            applyFilters();
            applyLadderColors();
            // TODO71：连板天梯涨停原因开关与股票名称后缀（幂等重放）
            LadderReason.apply();
            // TODO78：炸板池/连板池/涨停池三列（原因/首停/末停）渲染接管（每帧按 rowData 对齐）
            syncPoolRenderedColumns();
            // TODO78：清单守卫（偏离基线即重置+重拉，防注入列被列设置/缓存路径覆盖丢失）
            ensurePoolBaseList();
            // TODO78：跌停池原因列头显示"跌停原因"
            ensureReasonHeaderName();
            // TODO87：自建日期条替换原站日期组件（幂等，隐藏原站组件并同步 nowDate）
            ensureDateBar();
            var _dateBar = document.getElementById(ZT_DATE_BAR_ID);
            if (_dateBar && _dateBar.__ztSync) _dateBar.__ztSync();
            // TODO55：最强风口详细/汇总子 tab（幂等注入 + 数据变化才重渲染）
            BestWindSummary.sync();
            // TODO67：涨停分类自建容器（tab 注入；激活态维持隐藏/渲染，签名变化才写 DOM）
            ZtClassify.sync();
            // TODO90：自建连板天梯面板（仅池内 tab 模式参与 MutationObserver 重建；
            // 顶层 /linkBoardLadder 路由由 hashchange/启动钩子单独接管，避免观察器内反复写 DOM 卡死）
            ZtLadder.sync();
            // TODO92：自建昨日热点面板（上一交易日题材涨停股），签名相同不写 DOM 防 Observer 重入
            ZtYesterdayHot.sync();
            // TODO76：炸板池默认按最后涨停时间降序（initSort 实例覆盖：剔除污染列 + 默认排序 + 无红标）
            ensureOpenPoolSort();
            // TODO62：打板预警自建容器只在接口数据到达时由 scheduleWarningRender 调用，
            // 不放进 MutationObserver 主流程，避免 DOM 写入触发观察器造成页面无响应。
        } catch (e) {
            console.warn('涨停聚焦UI适配失败:', e.message);
        }
    }

    /** ===== TODO87：自建日期条替换原站日期组件 =====
     *  原站 DatePicker 的日历只覆盖最近12个月，更早日期标记「休市」且 handleSelectClick
     *  拒绝点击（休市不可选），patch 月份范围也解决不了休市态。改为自建原生日期条：
     *  隐藏原站 .date-picker，注入 <input type=date> + 上一日/下一日，
     *  选日期后调用原站根 Vue 的 handleSelectDate(YYYYMMDD)（内部更新 nowDate、emit
     *  changeRoute 触发数据刷新），保留原站数据链路，只替换日期输入 UI。
     */
    var ZT_DATE_BAR_ID = 'ztDateBar';
    /** 找原站根 Vue（.date-picker 的父组件，暴露 handleSelectDate） */
    function ztRootVm() {
        var root = document.querySelector('.date-picker');
        var vm = root && root.__vue__;
        var p = vm && vm.$parent;
        return (p && typeof p.handleSelectDate === 'function') ? p : null;
    }
    /** YYYY-MM-DD -> YYYYMMDD / 日期加减天数（跳过周末），返回 YYYY-MM-DD */
    function ztDateShift(dateStr, delta) {
        var d = new Date(dateStr + 'T00:00:00');
        if (isNaN(d.getTime())) return dateStr;
        d.setDate(d.getDate() + delta);
        while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + (delta >= 0 ? 1 : -1));
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
            + '-' + String(d.getDate()).padStart(2, '0');
    }
    /** 注入日期条（幂等）；同步显示值取原站 nowDate，未就绪时用北京时间 */
    function ensureDateBar() {
        var picker = document.querySelector('.date-picker');
        if (!picker) return;
        // 隐藏原站组件（保留 DOM 供取 Vue 实例）
        picker.style.display = 'none';
        if (document.getElementById(ZT_DATE_BAR_ID)) return;
        var bar = document.createElement('div');
        bar.id = ZT_DATE_BAR_ID;
        bar.className = 'zt-date-bar';
        bar.innerHTML = '<button type="button" class="zt-date-prev" title="上一交易日">‹ 上一日</button>'
            + '<input type="date" class="zt-date-input" title="选择任意日期（不受休市表限制）">'
            + '<button type="button" class="zt-date-next" title="下一交易日">下一日 ›</button>';
        picker.parentNode.insertBefore(bar, picker);
        var input = bar.querySelector('.zt-date-input');
        function commit(val) {
            var compact = String(val || '').replace(/-/g, '');
            if (!/^\d{8}$/.test(compact)) return;
            var vm = ztRootVm();
            input.value = compact.slice(0, 4) + '-' + compact.slice(4, 6) + '-' + compact.slice(6);
            if (vm) vm.handleSelectDate(compact);           // 原站刷新链路
            else try { console.warn('[ZT-DBG] TODO87 原站根 Vue 未就绪，日期=' + compact); } catch (eL) { /* 忽略 */ }
            // 自建连板天梯不走原站刷新链路：上一日/下一日/选日期统一通知其按新日期重拉
            if (window.__ZT_LADDER__ && window.__ZT_LADDER__.onDateChange) {
                window.__ZT_LADDER__.onDateChange(compact);
            }
            // TODO92：昨日热点展示所选日期的上一交易日，切日同样需重拉
            if (window.__ZT_HOT__ && window.__ZT_HOT__.onDateChange) {
                window.__ZT_HOT__.onDateChange(compact);
            }
        }
        bar.querySelector('.zt-date-prev').addEventListener('click', function () {
            commit(ztDateShift(input.value || bjToday().slice(0, 4) + '-' + bjToday().slice(4, 6) + '-' + bjToday().slice(6), -1));
        });
        bar.querySelector('.zt-date-next').addEventListener('click', function () {
            commit(ztDateShift(input.value || bjToday().slice(0, 4) + '-' + bjToday().slice(4, 6) + '-' + bjToday().slice(6), 1));
        });
        input.addEventListener('change', function () { commit(input.value); });
        // 原站 nowDate 就绪后同步一次（轮询由 sync 驱动，这里只做值同步）
        bar.__ztSync = function () {
            var vm = ztRootVm();
            var d = vm && vm.nowDate;
            if (d && /^\d{8}$/.test(String(d)) && input.value !== String(d).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')) {
                input.value = String(d).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
            }
        };
        try { console.log('[ZT-DBG] TODO87 自建日期条已注入'); } catch (eL) { /* 忽略 */ }
    }

    /** TODO78 诊断日志（限频 1 秒，避免刷屏）：定位用户环境加载版本/清单状态 */
    var DBG_LAST = 0;

    function dbg(msg) {
        var now = Date.now();
        if (now - DBG_LAST < 1000) return;
        DBG_LAST = now;
        try { console.log('[ZT-DBG] ' + msg); } catch (e) { /* 忽略 */ }
    }

    /**
     * 顶部 tab 路由桥：与父页面（每日股票系统外壳）通过 postMessage 双向同步当前子页 tab。
     * 父 → 子：收到 switch 指令后点击顶部对应 tab；子 → 父：上报当前 sub，由父页更新地址栏。
     * vendor 用 replaceState 改 hash 不触发 hashchange，因此保留 500ms 低频轮询兜底。
     */
    var ZtRouteBridge = (function () {
        var SUB_TABS = ['limtupStrength', 'bestTureye', 'linkBoardLadder'];
        var lastReported = '';
        /** 从 iframe hash 解析当前子 tab，空/未知时回退涨停强度 */
        function currentSub() {
            var h = String(location.hash || '');
            for (var i = 0; i < SUB_TABS.length; i++) {
                if (h.indexOf('/' + SUB_TABS[i]) >= 0) return SUB_TABS[i];
            }
            return 'limtupStrength';
        }
        /** 上报当前子 tab 给父页面（同 tab 不重复上报） */
        function report() {
            if (!window.parent || window.parent === window) return;
            var sub = currentSub();
            if (sub === lastReported) return;
            lastReported = sub;
            try {
                window.parent.postMessage({
                    type: 'dailystock:ztfocus:route', sub: sub, from: 'ztfocus'
                }, '*');
            } catch (e) { /* 跨域环境忽略 */ }
        }
        /** 应用父页面指令：点击顶部 tab，由 vendor 路由接管切页 */
        function applySub(sub) {
            var idx = SUB_TABS.indexOf(sub);
            if (idx < 0) return;
            var items = document.querySelectorAll('.tab-bar .tab-item');
            if (!items.length || !items[idx]) return;
            items[idx].click();
        }
        /** 注册消息监听与路由上报（hashchange + 轮询兜底） */
        function init() {
            window.addEventListener('message', function (e) {
                var d = e.data;
                if (!d || d.type !== 'dailystock:ztfocus:switch' || d.from !== 'main') return;
                applySub(d.sub);
            });
            window.addEventListener('hashchange', function () { setTimeout(report, 0); });
            if (typeof window.setInterval === 'function') window.setInterval(report, 500);
            setTimeout(report, 800);
        }
        return { init: init, applySub: applySub, currentSub: currentSub };
    })();
    window.__ZT_ROUTE_BRIDGE__ = ZtRouteBridge;

    document.addEventListener('DOMContentLoaded', function () {
        // v145：版本号从自身 script src 动态解析（此前写死 v141，v142-v145 漏更误导排查）
        var __selfV = (document.querySelector('script[src*="zt_proxy_adapter"]') || {}).src || '';
        dbg('adapter v' + (__selfV.split('?v=')[1] || '?') + ' loaded, href=' + location.href);
        // TODO80 手机端 iframe 高度兜底：stock 应用手机 flex column 布局下 main-content 无显式
        // 高度，#page-ztfocus 的 height:100% 解析失败 → iframe 退回 HTML 默认 150px（视觉空白）。
        // 直接向同源父文档注入 min-height 兜底样式，不依赖 stock/index.html 的缓存更新。
        try {
            if (window.parent && window.parent !== window) {
                var pdoc = window.parent.document;
                if (!pdoc.getElementById('ztMobileHeightFix')) {
                    var pstyle = pdoc.createElement('style');
                    pstyle.id = 'ztMobileHeightFix';
                    pstyle.textContent =
                        '@media (max-width:768px){'
                        + 'body.embedded .zt-focus-frame{min-height:calc(100vh - 130px)!important;}'
                        // 手机端整页滚动：iframe 高度由适配器按内容精确设置，外壳/stock 页面自然滚动，
                        // 消除固定高度导致的底部大片空白
                        + 'body.embedded:has(#page-ztfocus.active),'
                        // overflow-x:hidden：内页列表横向溢出由列表内部 Swiper 消化，禁止带动外壳整页横滑
                        + 'body.embedded:has(#page-ztfocus.active) .main-content{overflow-y:auto!important;overflow-x:hidden!important;height:auto!important;}'
                        + '}';
                    pdoc.head.appendChild(pstyle);
                }
            }
        } catch (e) { /* 跨域环境下忽略 */ }
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'vendor/zt_ui_override.css?v=120';  // TODO92/93：昨日热点面板 + 题材涨停日期榜最新涨幅（v120 股票名 hover/点击显示涨停原因；v119 日期复选框/过滤0行/去N；v118 弹窗加宽/工具行/单行刷新图标；v117 panel border-box 消除页面级 2px 横溢）
        document.head.appendChild(link);
        applyUiOverrides();
        if (typeof MutationObserver !== 'undefined') {
            var observer = new MutationObserver(function () { applyUiOverrides(); });
            observer.observe(document.documentElement || document, { childList: true, subtree: true });
        }
        // TODO90：启动/刷新时仅做一次顶层路由判定；后续切换由 hashchange 接管，不进入 MutationObserver
        if (currentRoute() === '/linkBoardLadder' && window.__ZT_LADDER__) window.__ZT_LADDER__.activateRoute();
        // 顶层 tab 路由桥：响应父页面切 tab 指令 + 上报当前路由以同步地址栏
        ZtRouteBridge.init();
        // 宽度覆盖（右移让出 mini 分时列 + 列宽调整）应用后通知原站 Swiper 重新计算，
        // 确保右侧列铺满内容区且 transform 不残留过期偏移
        setTimeout(function () {
            refreshSwiperLayout();
            if (typeof Event === 'function') window.dispatchEvent(new Event('resize'));
        }, 600);
    });

    window.__ZT_PROXY_ADAPTER__ = true;
    // 诊断入口（验证用）：池接口捕获的分时预览数据
    window.__ZT_MINI_DEBUG__ = function () { return poolPreview; };
    // 诊断/单测入口（TODO53）：筛选谓词与数据缓存
    window.__ZT_CLS__ = ZtClassify;   // TODO85：涨停追踪互斥调用（deactivate/markTab）
    window.__ZT_FILTER_DEBUG__ = {
        matchRow: matchRow,
        decodeLb: decodeLb,
        tsToHHmm: tsToHHmm,
        getPrefs: function () { return JSON.parse(JSON.stringify(filterPrefs)); },
        filtersActive: filtersActive,
        applyFilters: applyFilters,
        rowData: function () { return rowData; },
        rowNameIndex: function () { return rowNameIndex; },
        injectRows: function (rows) {
            for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                var c = normCode(r && r.code);
                if (!c) continue;
                rowData[c] = r;
                if (r.name) rowNameIndex[String(r.name).trim()] = c;
            }
        },
        // TODO74 盘中定时刷新诊断入口：canAutoRefresh 三条件 + 内部状态（TODO75 增加设置）
        dataRefresher: {
            canAutoRefresh: canAutoRefresh,
            state: function () {
                return {
                    ztDate: ztDate,
                    visibility: document.visibilityState,
                    bjHHmm: bjHHmm(),
                    lastWarnSig: lastWarnSig,
                    warnSigLen: lastWarnSig.length,
                    lastWarnChangeAt: lastWarnChangeAt,
                    lastConsumedChangeAt: lastConsumedChangeAt,
                    lastRefreshAt: lastRefreshAt,
                    pendingChange: lastWarnChangeAt > lastConsumedChangeAt,
                    settings: getRefreshSettings(),
                    loopRunning: !!document.__ztDataRefresher
                };
            },
            trigger: triggerDataRefresh,
            consumeIfDue: consumeSignalIfDue
        },
        // TODO71 连板天梯涨停原因开关诊断/单测入口
        ladderReason: {
            key: LADDER_REASON_KEY,
            enabled: LadderReason.enabled,
            setEnabled: LadderReason.setEnabled,
            apply: LadderReason.apply
        },
        // TODO55 最强风口汇总诊断/单测入口
        bestSummary: {
            blocks: function () { return blockTopData; },
            version: function () { return blockTopVersion; },
            lastTime: BestWindSummary.lastTime,
            boardTag: BestWindSummary.boardTag,
            sortBlocks: BestWindSummary.sortBlocks,
            changeText: BestWindSummary.changeText,
            tsToHMS: BestWindSummary.tsToHMS,
            tipText: BestWindSummary.tipText,
            getMode: BestWindSummary.getMode,
            setMode: BestWindSummary.setMode,
            getSort: BestWindSummary.getSort,
            setSort: BestWindSummary.setSort,
            // TODO56 概念去重诊断/单测入口
            dedup: {
                apply: BestWindSummary.applyDedup,
                getLevel: BestWindSummary.getDedupLevel,
                setLevel: BestWindSummary.setDedupLevel,
                setOn: BestWindSummary.setDedupOn,
                isOn: BestWindSummary.isDedupOn
            },
            injectBlocks: function (blocks) {
                blockTopData = blocks || [];
                blockTopVersion++;
                BestWindSummary.sync();
            }
        },
        // TODO62 打板预警自建容器诊断/单测入口
        warning: {
            rows: WarningBoard.rows,
            hms: WarningBoard.hms,
            typeText: WarningBoard.typeText,
            /** 单测入口：模拟 change 接口增量到达（内部做合并去重） */
            append: mergeWarningData,
            inject: function (list) {
                warningData = list || [];
                warningVersion++;
                WarningBoard.sync();
            }
        },
        // TODO67 涨停分类诊断/单测入口
        classify: {
            parse: ZtClassify.parseBoardGroup,
            pickCodes: ZtClassify.pickCodes,
            sortRows: ZtClassify.sortRows,
            fallbackRow: ZtClassify.fallbackRow,
            boardNumOf: ZtClassify.boardNumOf,
            classifyUrl: ZtClassify.classifyUrl,
            summaryImageUrl: ZtClassify.summaryImageUrl,
            boardCacheSettled: ZtClassify.boardCacheSettled,
            isTradingSession: ZtClassify.isTradingSession,
            buildGroupsFromPoolRows: ZtClassify.buildGroupsFromPoolRows,
            filterBoardGroupsByPool: filterBoardGroupsByPool,
            reasonMode: function () { return ZtClassify.stateReasonMode(); },
            setReasonMode: function (v) { ZtClassify.setStateReasonMode(v); },
            groups: function () { return boardGroups ? boardGroups.groups : []; },
            byCode: function () { return boardGroups ? boardGroups.byCode : null; },
            ztCodes: function () { return ztCodes.slice(); },
            date: function () { return ztDate; },
            isActive: ZtClassify.isActive,
            theme: ZtClassify.theme,
            refresh: function () { ZtClassify.fetchBoardGroup(true); },
            /** 注入测试数据：payload=board_group_data 响应，codes=涨停池代码，date=YYYYMMDD */
            inject: function (payload, codes, date) {
                ztDate = date || '';
                ztCodes = (codes || []).slice();
                ztVersion++;
                boardGroupsRaw = parseBoardGroup(payload || {});
                boardGroups = filterBoardGroupsByPool(boardGroupsRaw, ztCodes);
                boardFilteredVersion = ztVersion;
                boardVersion++;
                boardFetchedDate = ztDate;
                ZtClassify.sync();
            }
        }
    };

    /**
     * TODO90：自建连板天梯页面。
     * 原站天梯面板仅承担六张卡片中的展示，交互和数据结构都不稳定；这里直接用
     * continuous_limit_up 接口自建一个轻量页面：当日天梯 + 可选未晋级股票 + 晋级率。
     * 不改写 vendor：只在自建 tab 激活时隐藏原表并接管内容区。
     */
    var ZtLadder = (function () {
        var FAILED_KEY = 'zt_ladder_failed_v1';
        var state = {
            active: false, routeMode: false, panel: null, header: null, table: null,
            date: '', loading: false, error: '', sig: ''
        };
        var cache = { date: '', prevDate: '', today: [], prev: [] };
        // 日期切换时若上一请求尚未完成，暂存目标日期，待完成后补拉（避免快速切日被 loading 守卫吞掉）
        var pendingDate = '';

        /** 读取/保存复选框状态（涨停原因沿用 TODO71 的 key，避免两套开关语义不一致） */
        function lsRead(key) {
            try { return window.localStorage.getItem(key); } catch (e) { return null; }
        }
        function lsWrite(key, value) {
            try { window.localStorage.setItem(key, value); } catch (e) { /* 存储失败不影响本次展示 */ }
        }
        function reasonOn() {
            var v = lsRead(LADDER_REASON_KEY);
            return v === null || v === '1';
        }
        function failedOn() {
            return lsRead(FAILED_KEY) === '1';
        }
        function setReason(on) {
            lsWrite(LADDER_REASON_KEY, on ? '1' : '0');
            state.sig = '';
            render();
        }
        function setFailed(on) {
            lsWrite(FAILED_KEY, on ? '1' : '0');
            state.sig = '';
            if (on) load(true);
            else render();
        }

        /** 当前交易日：优先取原站根 Vue 的 nowDate，回退适配器捕获日期/北京时间 */
        function currentDate() {
            var vm = ztRootVm();
            var d = vm && vm.nowDate;
            if (d && /^\d{8}$/.test(String(d))) return String(d);
            if (ztDate && /^\d{8}$/.test(String(ztDate))) return String(ztDate);
            return String(bjToday());
        }
        /** 上一交易日（YYYYMMDD）：复用 TODO87 跳周末函数，避免跨日字符串手写 */
        function prevDate(dateStr) {
            var d = String(dateStr || '');
            if (!/^\d{8}$/.test(d)) return '';
            return ztDateShift(d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6), -1).replace(/-/g, '');
        }
        /** 天梯接口 URL：filter 与历史 zt_data.js 保持一致，不请求多余字段 */
        function ladderUrl(dateStr) {
            return 'https://data.10jqka.com.cn/dataapi/limit_up/continuous_limit_up'
                + '?filter=' + encodeURIComponent('HS,GEM2STAR')
                + '&date=' + encodeURIComponent(dateStr) + '&_=' + Date.now();
        }
        /** 直连失败时回退到现有代理，避免自建模梯形页面因 Origin 被拒而一直空白 */
        function ladderProxyUrl(url) {
            var base = String(proxyBase() || PROXY_FALLBACK).replace(/\/+$/, '');
            return base + '/proxy?target=' + encodeURIComponent(url);
        }
        function fetchJsonOnce(url) {
            return window.fetch(url, { credentials: 'omit' }).then(function (resp) {
                if (!resp || resp.ok === false) throw new Error('HTTP ' + (resp && resp.status));
                return resp.json();
            });
        }
        function getJson(url) {
            if (!window.fetch) return Promise.reject(new Error('当前环境不支持 fetch'));
            return fetchJsonOnce(url).catch(function () {
                return fetchJsonOnce(ladderProxyUrl(url));
            });
        }

        /** 接口代码补零：天梯接口可能返回 1~6 位数字，统一成 6 位代码 */
        function ladderCode(value) {
            var m = String(value === undefined || value === null ? '' : value).match(/\d{1,6}/);
            return m ? m[0].padStart(6, '0') : '';
        }

        /**
         * 解析 continuous_limit_up 响应为统一分组。
         * 主流程：校验 status_code → 读取 data 数组 → 代码补零 → 按 height 倒序。
         */
        function parseLadderResponse(resp) {
            var raw = Array.isArray(resp) ? resp
                : (resp && resp.status_code === 0 && Array.isArray(resp.data) ? resp.data : []);
            var groups = [];
            for (var i = 0; i < raw.length; i++) {
                var g = raw[i] || {};
                var height = Number(g.height) || 0;
                var list = [];
                var codes = Array.isArray(g.code_list) ? g.code_list : [];
                for (var j = 0; j < codes.length; j++) {
                    var s = codes[j] || {};
                    var code = ladderCode(s.code || s.stock_code || s.ths_code);
                    if (!code) continue;
                    list.push({
                        code: code,
                        name: String(s.name || s.stock_name || ''),
                        reasonType: String(s.reason_type || s.reason || ''),
                        continueNum: Number(s.continue_num) || 0
                    });
                }
                if (height > 0 && list.length) {
                    groups.push({ height: height, number: Number(g.number) || list.length, stocks: list });
                }
            }
            return groups.sort(function (a, b) { return b.height - a.height; });
        }

        /**
         * 从中文板名兜底解析板数（board_num 缺失时用）：一板/首板=1，二板=2 … 十板=10。
         * 主流程：先匹配首板/一板 → 再匹配中文数字+板 → 查表返回。
         */
        function boardHeightFromName(name) {
            var s = String(name || '');
            if (/首板|一板/.test(s)) return 1;
            var m = s.match(/([二三四五六七八九十]+)板/);
            if (!m) return 0;
            var map = { '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
            return map[m[1]] || 0;
        }

        /**
         * 解析 board_group_data 为连板天梯分组（含首板），仅勾选「未晋级股票」时请求。
         * continuous_limit_up 不返回首板，昨日完整板数必须用题材分类接口；
         * 主流程：遍历 tab_list→board_list→tab_data → 按股票代码去重取最高板 → 按板数分组倒序。
         */
        function parseBoardGroupLadder(resp) {
            var tabs = (resp && resp.status_code === 0 && resp.data && Array.isArray(resp.data.tab_list))
                ? resp.data.tab_list : [];
            var byCode = Object.create(null);
            for (var i = 0; i < tabs.length; i++) {
                var tab = tabs[i] || {};
                var boards = Array.isArray(tab.board_list) ? tab.board_list : [];
                for (var j = 0; j < boards.length; j++) {
                    var board = boards[j] || {};
                    var height = Number(board.board_num) || boardHeightFromName(board.board_name);
                    if (!height) continue;
                    var stocks = Array.isArray(board.tab_data) ? board.tab_data : [];
                    for (var k = 0; k < stocks.length; k++) {
                        var s = stocks[k] || {};
                        var code = ladderCode(s.stock_code || s.ths_code);
                        if (!code) continue;
                        var old = byCode[code];
                        if (!old || height > old.height) {
                            byCode[code] = {
                                code: code, name: String(s.stock_name || ''),
                                reasonType: '', continueNum: height, height: height
                            };
                        }
                    }
                }
            }
            var groups = [];
            var byHeight = Object.create(null);
            for (var code in byCode) {
                if (!Object.prototype.hasOwnProperty.call(byCode, code)) continue;
                var st = byCode[code];
                var g = byHeight[st.height];
                if (!g) {
                    g = byHeight[st.height] = { height: st.height, number: 0, stocks: [] };
                    groups.push(g);
                }
                g.stocks.push({ code: st.code, name: st.name, reasonType: st.reasonType, continueNum: st.continueNum });
                g.number++;
            }
            return groups.sort(function (a, b) { return b.height - a.height; });
        }

        /**
         * 构造天梯行：今日分组 + 昨日低一板未晋级股票。
         * 口径：昨日 N 板对应今日 N+1 板行（如昨日 2 板 → 今日 3 板行、昨日首板 → 今日 2 板行）；
         * 晋级=昨日 N 板股票今日达到 N+1 板及以上，晋级率=晋级数/昨日 N 板总数。
         * 主流程：建立今日代码→板数索引 → 遍历昨日分组并入对应 N+1 行 → 标记未晋级 → 按板数倒序。
         */
        function buildRows(todayGroups, prevGroups, showFailed) {
            var rows = [];
            var todayHeight = {};
            var byHeight = {};
            var i, j;
            for (i = 0; i < (todayGroups || []).length; i++) {
                var g = todayGroups[i];
                var stocks = [];
                for (j = 0; j < g.stocks.length; j++) {
                    var st = Object.assign({}, g.stocks[j], { failed: false });
                    stocks.push(st);
                    todayHeight[st.code] = g.height;
                }
                var row = { height: g.height, stocks: stocks, rate: null, prevTotal: 0, promoted: 0 };
                rows.push(row);
                byHeight[g.height] = row;
            }
            if (showFailed) {
                for (i = 0; i < (prevGroups || []).length; i++) {
                    var pg = prevGroups[i];
                    var targetH = pg.height + 1;
                    var target = byHeight[targetH];
                    if (!target) {
                        target = { height: targetH, stocks: [], rate: null, prevTotal: 0, promoted: 0 };
                        rows.push(target);
                        byHeight[targetH] = target;
                    }
                    target.prevTotal += pg.stocks.length;
                    for (j = 0; j < pg.stocks.length; j++) {
                        var pst = pg.stocks[j];
                        var nowH = Number(todayHeight[pst.code]) || 0;
                        if (nowH >= targetH) {
                            target.promoted++;
                            continue;
                        }
                        var existed = null;
                        for (var k = 0; k < target.stocks.length; k++) {
                            if (target.stocks[k].code === pst.code) { existed = target.stocks[k]; break; }
                        }
                        if (existed) {
                            existed.failed = true;
                        } else {
                            target.stocks.push(Object.assign({}, pst, { failed: true }));
                        }
                    }
                    target.rate = target.prevTotal
                        ? Math.round(target.promoted * 100 / target.prevTotal) + '%' : '0%';
                }
            }
            return rows.sort(function (a, b) { return b.height - a.height; });
        }

        /** 文本转义：接口名称/原因直接进 innerHTML，必须防止尖括号破坏结构 */
        function esc(value) {
            return String(value === undefined || value === null ? '' : value)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');
        }
        /** 原因文本：接口字段优先，缺失时由共用 LatestZTReason 缓存兜底 */
        function stockReason(stock) {
            return reasonText({ code: stock.code, reason_type: stock.reasonType });
        }

        /** 幂等创建面板（独立 class，避免被分类/追踪模块误命中） */
        function ensurePanel() {
            var box = document.querySelector('.stcokList-box');
            if (!box && state.routeMode) box = document.getElementById('app') || document.body;  // 顶层 /linkBoardLadder 路由无池列表容器
            if (!box) return null;
            var panel = box.querySelector('.zt-ladder-panel');
            if (!panel) {
                panel = document.createElement('div');
                panel.className = 'zt-cls-panel zt-ladder-panel' + (state.routeMode ? ' zt-ladder-route-panel' : '');
                panel.style.display = 'none';
                panel.innerHTML = '<div class="zt-ladder-toolbar">'
                    + '<label class="zt-ladder-check"><input type="checkbox" data-zt-ladder-reason>涨停原因</label>'
                    + '<label class="zt-ladder-check"><input type="checkbox" data-zt-ladder-failed>未晋级股票</label>'
                    + '<span class="zt-ladder-meta"></span></div>'
                    + '<div class="zt-ladder-body"></div>';
                panel.addEventListener('change', function (e) {
                    var t = e.target;
                    if (!t || !t.getAttribute) return;
                    if (t.getAttribute('data-zt-ladder-reason') !== null) setReason(!!t.checked);
                    if (t.getAttribute('data-zt-ladder-failed') !== null) setFailed(!!t.checked);
                });
                var anchor = box.querySelector('.zt-track-panel')
                    || box.querySelector('.zt-cls-panel:not(.zt-ladder-panel)')
                    || box.querySelector('.table-wrapper');
                if (anchor && anchor.parentNode === box) box.insertBefore(panel, anchor.nextSibling);
                else box.appendChild(panel);
            }
            return panel;
        }

        /** 隐藏/恢复原站表头与表体（与分类/追踪面板同口径） */
        function hideOriginal(show) {
            var box = document.querySelector('.stcokList-box');
            if (!box) return;
            state.header = box.querySelector('.select-wrapper-top .tab-box');
            state.table = box.querySelector('.table-wrapper');
            if (state.header) state.header.style.display = show ? 'none' : '';
            if (state.table) state.table.style.display = show ? 'none' : '';
        }

        /** 顶层连板天梯路由：隐藏 vendor 原站天梯内容，并给 body 打标记供 CSS 接管 */
        function hideRouteOriginal(show) {
            if (document.body && document.body.classList) {
                document.body.classList.toggle('zt-ladder-route-active', show);
            }
            var ladder = document.querySelector('.board-ladder');
            if (ladder) ladder.style.display = show ? 'none' : '';
        }

        /**
         * 拉取天梯数据：今日始终走 continuous_limit_up；
         * 仅勾选「未晋级股票」时额外用 board_group_data 拉上一交易日完整板数（含首板），
         * 不复用天梯接口取昨日连板数（该接口不返回首板）。
         */
        /**
         * 拉取指定交易日天梯数据；dateOverride 用于日期条切日（不依赖 currentDate 的异步更新时机）。
         * 主流程：解析日期 → 命中缓存直接渲染 → loading 中暂存日期 → 请求 → 完成后补拉暂存日期。
         */
        function load(force, dateOverride) {
            var date = dateOverride || currentDate();
            var pDate = failedOn() ? prevDate(date) : '';
            if (!force && cache.date === date && cache.today.length
                && (!failedOn() || cache.prevDate === pDate)) {
                render();
                return Promise.resolve(true);
            }
            if (state.loading) {
                if (dateOverride) pendingDate = dateOverride;
                return Promise.resolve(false);
            }
            state.loading = true;
            state.error = '';
            state.date = date;
            render();
            var tasks = [getJson(ladderUrl(date))];
            if (pDate) tasks.push(getJson(classifyUrl(pDate)));
            return Promise.all(tasks).then(function (results) {
                cache.date = date;
                cache.prevDate = pDate;
                cache.today = parseLadderResponse(results[0]);
                cache.prev = pDate ? parseBoardGroupLadder(results[1]) : [];
                state.loading = false;
                finishPendingDate();
                render();
                return true;
            }).catch(function (e) {
                state.loading = false;
                state.error = e && e.message ? e.message : String(e);
                finishPendingDate();
                render();
                return false;
            });
        }

        /** 切日期间暂存的目标日期在本次请求结束后补拉，避免快速切日丢请求 */
        function finishPendingDate() {
            if (!pendingDate || pendingDate === state.date) { pendingDate = ''; return; }
            var next = pendingDate;
            pendingDate = '';
            load(true, next);
        }

        /**
         * 日期切换入口（自建日期条上一日/下一日/选日期统一调用）。
         * 自建天梯不接原站刷新链路，需按新日期主动重拉。
         * @param {string} dateStr YYYYMMDD
         */
        function onDateChange(dateStr) {
            var d = String(dateStr || '');
            if (!state.active || !/^\d{8}$/.test(d)) return;
            if (d === state.date && !state.error) return;
            if (state.loading) { pendingDate = d; return; }
            load(true, d);
        }

        /** 轮询兜底：原站 nowDate 被外部改变时也触发重拉（vendor 切日不发标准事件） */
        function watchDateChange() {
            if (typeof window.setInterval !== 'function') return;
            var last = currentDate();
            window.setInterval(function () {
                var d = currentDate();
                if (!d) return;
                if (!state.active) { last = d; return; }
                if (d === last) return;
                last = d;
                onDateChange(d);
            }, 400);
        }
        watchDateChange();

        /** 渲染自建天梯：签名不变时跳过 DOM 写入，避免 MutationObserver 无限重放 */
        function render() {
            if (!state.active || !state.panel) return;
            var panel = state.panel;
            var reasonCb = panel.querySelector('[data-zt-ladder-reason]');
            var failedCb = panel.querySelector('[data-zt-ladder-failed]');
            var meta = panel.querySelector('.zt-ladder-meta');
            var body = panel.querySelector('.zt-ladder-body');
            if (!reasonCb || !failedCb || !meta || !body) return;
            reasonCb.checked = reasonOn();
            failedCb.checked = failedOn();
            meta.textContent = '日期 ' + state.date
                + (failedOn() ? ' · 对比上一交易日 ' + cache.prevDate : '')
                + ' · 今日 ' + cache.today.length + ' 组';
            var rows = buildRows(cache.today, failedOn() ? cache.prev : [], failedOn());
            var sig = JSON.stringify([state.date, reasonOn(), failedOn(), state.error, rows]);
            if (sig === state.sig) return;
            state.sig = sig;
            if (state.error) {
                body.innerHTML = '<div class="zt-ladder-empty">连板天梯加载失败：' + esc(state.error) + '</div>';
                return;
            }
            if (!cache.today.length) {
                body.innerHTML = '<div class="zt-ladder-empty">'
                    + (state.loading ? '连板天梯加载中…' : '当前交易日暂无连板天梯数据') + '</div>';
                return;
            }
            var html = '';
            for (var i = 0; i < rows.length; i++) {
                var row = rows[i];
                var rateHtml = row.rate === null ? ''
                    : '<span class="zt-ladder-rate">晋级率 ' + esc(row.rate)
                        + '<i>' + esc(row.promoted) + '/' + esc(row.prevTotal) + '</i></span>';
                html += '<div class="zt-ladder-row" data-zt-h="' + row.height + '">'
                    + '<div class="zt-ladder-count"><b>' + row.height + '板</b>' + rateHtml + '</div>'
                    + '<div class="zt-ladder-stocks">';
                for (var j = 0; j < row.stocks.length; j++) {
                    var s = row.stocks[j];
                    var reason = reasonOn() ? stockReason(s) : '';
                    html += '<span class="zt-ladder-stock' + (s.failed ? ' is-failed' : '') + '" title="'
                        + esc(s.code) + '">' + esc(s.name || s.code)
                        + (reason ? '<em class="zt-ladder-reason-text">（' + esc(reason) + '）</em>' : '')
                        + (s.failed ? '<i class="zt-ladder-failed-tag">未晋级</i>' : '')
                        + '</span>';
                }
                html += '</div></div>';
            }
            body.innerHTML = html;
        }

        /**
         * 激活自建天梯（兼容入口，正常路径由顶部 /linkBoardLadder 的 activateRoute() 承载）。
         * 池内 tab 栏已移除连板天梯，此处不再维护池内高亮。
         */
        function activate() {
            if (window.__ZT_CLS__ && window.__ZT_CLS__.deactivate) window.__ZT_CLS__.deactivate();
            if (window.__ZT_TRACK__ && window.__ZT_TRACK__.hide) window.__ZT_TRACK__.hide();
            if (window.__ZT_HOT__ && window.__ZT_HOT__.hide) window.__ZT_HOT__.hide();  // TODO92 互斥
            state.active = true;
            state.panel = ensurePanel();
            if (!state.panel) return;
            state.panel.hidden = false;
            state.panel.style.display = 'block';
            hideOriginal(true);
            state.sig = '';
            load(false);
        }
        function hide() {
            if (state.routeMode) { deactivateRoute(); return; }
            state.active = false;
            if (state.panel) { state.panel.hidden = true; state.panel.style.display = 'none'; }
            hideOriginal(false);
        }

        /** 顶层路由 /linkBoardLadder：接管 vendor 连板天梯页，显示自建页面 */
        function activateRoute() {
            if (state.active && state.routeMode) return;
            if (window.__ZT_CLS__ && window.__ZT_CLS__.deactivate) window.__ZT_CLS__.deactivate();
            if (window.__ZT_TRACK__ && window.__ZT_TRACK__.hide) window.__ZT_TRACK__.hide();
            if (window.__ZT_HOT__ && window.__ZT_HOT__.hide) window.__ZT_HOT__.hide();  // TODO92 互斥
            state.routeMode = true;
            state.active = true;
            state.panel = ensurePanel();
            if (!state.panel) return;
            if (state.panel.classList) state.panel.classList.add('zt-ladder-route-panel');
            state.panel.hidden = false;
            state.panel.style.display = 'block';
            hideOriginal(false);
            hideRouteOriginal(true);
            state.sig = '';
            load(false);
        }

        /** 离开 /linkBoardLadder：真正隐藏自建页并恢复 vendor 天梯。
         *  CSS 的 display:block!important 会让内联 display:none 失效，必须同时置 hidden 属性。 */
        function deactivateRoute() {
            if (!state.routeMode) return;
            state.routeMode = false;
            state.active = false;
            hideRouteOriginal(false);
            if (state.panel) {
                state.panel.hidden = true;
                state.panel.style.display = 'none';
                if (state.panel.classList) state.panel.classList.remove('zt-ladder-route-panel');
            }
            state.panel = null;
        }

        /** MutationObserver 重建后维持激活态（路由切走面板会销毁，需重新创建） */
        function sync() {
            if (!state.active || state.routeMode) return;  // 顶层路由不在 MutationObserver 内重建，避免卡死
            if (!state.panel || !document.contains(state.panel)) {
                state.panel = ensurePanel();
                state.sig = '';
            }
            if (state.panel) { state.panel.hidden = false; state.panel.style.display = 'block'; }
            if (state.routeMode) hideRouteOriginal(true);
            else hideOriginal(true);
            render();
        }

        return {
            activate: activate, hide: hide, sync: sync,
            activateRoute: activateRoute, deactivateRoute: deactivateRoute,
            isActive: function () { return state.active; },
            setReason: setReason, setFailed: setFailed, onDateChange: onDateChange,
            parseLadderResponse: parseLadderResponse, parseBoardGroupLadder: parseBoardGroupLadder,
            boardHeightFromName: boardHeightFromName, buildRows: buildRows,
            prevDate: prevDate, ladderUrl: ladderUrl, getJson: getJson,
            diag: function () {
                return { active: state.active, date: state.date, loading: state.loading,
                    reason: reasonOn(), failed: failedOn(),
                    today: cache.today.length, prev: cache.prev.length };
            }
        };
    })();
    window.__ZT_LADDER__ = ZtLadder;
    window.__ZT_LADDER_DEBUG__ = {
        parseLadderResponse: ZtLadder.parseLadderResponse,
        parseBoardGroupLadder: ZtLadder.parseBoardGroupLadder,
        boardHeightFromName: ZtLadder.boardHeightFromName,
        buildRows: ZtLadder.buildRows,
        prevDate: ZtLadder.prevDate,
        ladderUrl: ZtLadder.ladderUrl,
        diag: ZtLadder.diag
    };

    /**
     * TODO92：自建「昨日热点」面板。
     * 展示当前所选日期的上一交易日 board_group_data 涨停股票；接口 tab_data[].rise
     * 即「当前日期最新涨幅」（可为负），因此请求上一日数据即可同时拿到名单与最新涨幅。
     * PC 题材按列 + 板数行头，移动端题材块堆叠；支持按连板高度/涨停家数排序、
     * 最新涨幅与涨停原因复选，并按设置面板间隔在页面可见时定时重拉。
     */
    var HOT_SORT_KEY = 'zt_hot_sort_v1';
    var HOT_RISE_KEY = 'zt_hot_rise_v1';
    var HOT_REASON_KEY = 'zt_hot_reason_v1';

    /** 从题材板名兜底取板数（board_num 缺失时），一板/首板=1 */
    function hotBoardNum(board) {
        var n = Number(board && board.board_num);
        if (isFinite(n) && n > 0) return n;
        var name = String((board && board.board_name) || '');
        if (/首板|一板/.test(name)) return 1;
        var m = name.match(/([二三四五六七八九十]+)板/);
        if (!m) return 0;
        var map = { '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
        return map[m[1]] || 0;
    }

    /**
     * 解析上一交易日 board_group_data 为题材→股票分组（纯函数，保留接口题材/股票顺序）。
     * 主流程：校验 tab_list → 遍历题材 → 遍历 board_list/tab_data → 按代码去重（首现为准）→ 收集。
     */
    function parseHotBoardGroup(resp) {
        var list = (resp && resp.status_code === 0 && resp.data && Array.isArray(resp.data.tab_list))
            ? resp.data.tab_list : [];
        var themes = [];
        for (var i = 0; i < list.length; i++) {
            var tab = list[i] || {};
            var name = String(tab.tab_name || '').trim();
            if (!name) continue;
            var stocks = [];
            var seen = Object.create(null);
            var boards = Array.isArray(tab.board_list) ? tab.board_list : [];
            for (var j = 0; j < boards.length; j++) {
                var board = boards[j] || {};
                var bn = hotBoardNum(board);
                var items = Array.isArray(board.tab_data) ? board.tab_data : [];
                for (var k = 0; k < items.length; k++) {
                    var item = items[k] || {};
                    var code = normCode(item.stock_code || item.ths_code);
                    if (!code || seen[code]) continue;
                    seen[code] = 1;
                    stocks.push({
                        code: code, name: String(item.stock_name || ''),
                        rise: item.rise, boardNum: bn
                    });
                }
            }
            if (!stocks.length) continue;
            themes.push({ name: name, num: stocks.length, stocks: stocks });
        }
        return themes;
    }

    /** 题材内最高板数（排序用） */
    function hotMaxBoard(theme) {
        var m = 0;
        var stocks = (theme && theme.stocks) || [];
        for (var i = 0; i < stocks.length; i++) {
            if (stocks[i].boardNum > m) m = stocks[i].boardNum;
        }
        return m;
    }

    /**
     * 题材排序（纯函数）：height=按最高板数降序（默认），count=按涨停家数降序；
     * 同分按接口原始顺序（稳定排序）。
     */
    function sortHotThemes(themes, mode) {
        var arr = [];
        for (var i = 0; i < (themes || []).length; i++) arr.push({ t: themes[i], i: i });
        arr.sort(function (a, b) {
            var d = mode === 'count'
                ? (b.t.stocks.length - a.t.stocks.length)
                : (hotMaxBoard(b.t) - hotMaxBoard(a.t));
            return d || (a.i - b.i);
        });
        var out = [];
        for (var j = 0; j < arr.length; j++) out.push(arr[j].t);
        return out;
    }

    var ZtYesterdayHot = (function () {
        var state = {
            active: false, panel: null, header: null, table: null,
            date: '', dateOverride: '', themes: [], loading: false,
            error: '', sig: '', loadedAt: 0, lastFetchAt: 0,
            sortMode: 'height', riseOn: true, reasonOn: true
        };

        /** 读取 localStorage 开关（缺省：高度排序 + 涨幅开 + 原因开） */
        function lsGet(key, def) {
            try {
                var v = localStorage.getItem(key);
                return v === null ? def : v;
            } catch (e) { return def; }
        }
        function lsSet(key, value) {
            try { localStorage.setItem(key, value); } catch (e) { /* 存储失败不影响展示 */ }
        }
        state.sortMode = lsGet(HOT_SORT_KEY, 'height') === 'count' ? 'count' : 'height';
        state.riseOn = lsGet(HOT_RISE_KEY, '1') !== '0';
        state.reasonOn = lsGet(HOT_REASON_KEY, '1') !== '0';

        /** 当前所选交易日（与原站日期条一致）：优先根 Vue nowDate → ztDate → 北京今天 */
        function currentDate() {
            var vm = ztRootVm();
            var d = vm && vm.nowDate;
            if (d && /^\d{8}$/.test(String(d))) return String(d);
            if (ztDate && /^\d{8}$/.test(String(ztDate))) return String(ztDate);
            return String(bjToday());
        }

        /** HTML 转义，避免接口文本破坏自建 DOM */
        function hotEsc(value) {
            return String(value === undefined || value === null ? '' : value)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        }
        /** 板数展示：1=首板，其余=N板 */
        function boardLabel(n) {
            var v = Number(n) || 0;
            return v <= 1 ? '首板' : (v + '板');
        }
        /** 更新时间点格式化（HH:MM:SS 北京时间）：无记录时显示 - */
        function hotTimeText(ts) {
            var n = Number(ts);
            if (!isFinite(n) || n <= 0) return '-';
            var d = new Date(n);
            function pad(x) { return x < 10 ? '0' + x : String(x); }
            return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
        }
        /** 最新涨幅格式化：保留符号与两位小数，负值时带 minus 类 */
        function riseText(v) {
            var n = Number(v);
            if (!isFinite(n)) return { text: '', cls: '' };
            return {
                text: (n > 0 ? '+' : '') + n.toFixed(2) + '%',
                cls: n > 0 ? 'up' : (n < 0 ? 'down' : 'flat')
            };
        }

        /** 幂等创建面板：独立 class（不带 zt-cls-panel，避免被分类/追踪选择器误命中） */
        function ensurePanel() {
            var box = document.querySelector('.stcokList-box');
            if (!box) return null;
            var panel = box.querySelector('.zt-hot-panel');
            if (!panel) {
                panel = document.createElement('div');
                panel.className = 'zt-hot-panel';
                panel.hidden = true;
                panel.style.display = 'none';
                panel.innerHTML = '<div class="zt-hot-toolbar">'
                    + '<select class="zt-hot-sort" title="题材排序方式">'
                    + '<option value="height">按连板高度排序</option>'
                    + '<option value="count">按涨停家数排序</option>'
                    + '</select>'
                    + '<label class="zt-hot-check"><input type="checkbox" data-zt-hot-rise>最新涨幅</label>'
                    + '<label class="zt-hot-check"><input type="checkbox" data-zt-hot-reason>涨停原因</label>'
                    + '<button type="button" class="zt-hot-refresh" title="立即刷新昨日热点接口（不受定时刷新间隔限制）">刷新</button>'
                    + '<span class="zt-hot-meta"></span></div>'
                    + '<div class="zt-hot-body">'
                    + '<div class="zt-hot-head-scroll"></div>'
                    + '<div class="zt-hot-scroll"></div>'
                    + '<div class="zt-hot-mobile"></div>'
                    + '</div>';
                var tw = box.querySelector('.table-wrapper');
                if (tw && tw.parentNode === box) box.insertBefore(panel, tw.nextSibling);
                else box.appendChild(panel);
                panel.addEventListener('change', function (e) {
                    var t = e.target;
                    if (!t || !t.getAttribute) return;
                    if (t.classList && t.classList.contains('zt-hot-sort')) {
                        setSort(t.value);
                    } else if (t.getAttribute('data-zt-hot-rise') !== null) {
                        setRise(!!t.checked);
                    } else if (t.getAttribute('data-zt-hot-reason') !== null) {
                        setReason(!!t.checked);
                    }
                });
                // 刷新按钮：强制重拉上一交易日接口，绕过 startAutoRefresh 的间隔/窗口限制
                panel.addEventListener('click', function (e) {
                    var t = e.target;
                    if (!t || !t.classList || !t.classList.contains('zt-hot-refresh')) return;
                    load(true);
                });
                bindHotScrollSync(panel);
            }
            return panel;
        }

        /**
         * 昨日热点列头吸顶配套：表头行(.zt-hot-head-scroll)与表体(.zt-hot-scroll)是两个
         * 独立横滚区，双向同步 scrollLeft 保持题材列对齐；吸顶 top 复用 watchHeadStickyTop
         * 实测 fixed 层底缘动态写入，避开 vendor 吸顶层遮挡（同涨停分类/追踪）。
         */
        function bindHotScrollSync(panel) {
            var headScroll = panel.querySelector('.zt-hot-head-scroll');
            var main = panel.querySelector('.zt-hot-scroll');
            if (!headScroll || !main) return;
            var syncing = false;
            headScroll.addEventListener('scroll', function () {
                if (syncing) return; syncing = true;
                main.scrollLeft = headScroll.scrollLeft;
                syncing = false;
            }, { passive: true });
            main.addEventListener('scroll', function () {
                if (syncing) return; syncing = true;
                headScroll.scrollLeft = main.scrollLeft;
                syncing = false;
            }, { passive: true });
            watchHeadStickyTop(headScroll);
        }

        /** 隐藏原站表头/表体，面板接管内容区；show=true 隐藏 */
        function hideOriginal(show) {
            var box = document.querySelector('.stcokList-box');
            if (!box) return;
            state.header = box.querySelector('.select-wrapper-top .tab-box');
            state.table = box.querySelector('.table-wrapper');
            if (state.header) state.header.style.display = show ? 'none' : '';
            if (state.table) state.table.style.display = show ? 'none' : '';
        }

        /** 拉取上一交易日 board_group_data（直连失败回退代理，复用天梯的 getJson） */
        function load(force) {
            var cur = state.dateOverride || currentDate();
            var prev = ZtLadder.prevDate(cur);
            if (!prev) return Promise.resolve(false);
            if (!force && state.date === prev && state.loadedAt) { render(); return Promise.resolve(true); }
            state.date = prev;
            state.loading = true;
            state.error = '';
            state.sig = '';
            render();
            if (typeof ZtLadder.getJson !== 'function') {
                state.loading = false;
                state.error = '请求函数未就绪';
                render();
                return Promise.resolve(false);
            }
            return ZtLadder.getJson(classifyUrl(prev) + '&_=' + Date.now()).then(function (resp) {
                state.themes = parseHotBoardGroup(resp);
                state.loading = false;
                state.loadedAt = Date.now();
                state.lastFetchAt = Date.now();
                state.sig = '';
                render();
                return true;
            }).catch(function (e) {
                state.loading = false;
                state.error = e && e.message ? e.message : String(e);
                state.sig = '';
                render();
                return false;
            });
        }

        /**
         * TODO93：按指定涨停日期拉取 board_group_data，返回 code→rise 最新涨幅映射。
         * 与昨日热点共用 classifyUrl / parseHotBoardGroup，保证接口与涨幅口径完全一致；
         * 供题材涨停日期榜（ZtTrack）刷新各行股票最新涨幅。
         */
        function fetchRiseMap(date) {
            if (typeof ZtLadder.getJson !== 'function') return Promise.resolve(null);
            return ZtLadder.getJson(classifyUrl(date) + '&_=' + Date.now()).then(function (resp) {
                var themes = parseHotBoardGroup(resp);
                var map = Object.create(null);
                for (var i = 0; i < themes.length; i++) {
                    var stocks = themes[i].stocks || [];
                    for (var j = 0; j < stocks.length; j++) {
                        var s = stocks[j];
                        var n = Number(s.rise);
                        if (s.code && isFinite(n)) map[s.code] = n;
                    }
                }
                return map;
            });
        }

        /**
         * 渲染面板：PC 题材按列 + 板数行头 / 移动端题材块；签名不变跳过 DOM 写入防 Observer 重入。
         * 主流程：排序题材 → 汇总板数集合 → 生成表头/汇总行/板数行 → 生成移动端块 → 写入。
         */
        function render() {
            if (!state.active || !state.panel) return;
            var panel = state.panel;
            var sortSel = panel.querySelector('.zt-hot-sort');
            var riseCb = panel.querySelector('[data-zt-hot-rise]');
            var reasonCb = panel.querySelector('[data-zt-hot-reason]');
            var meta = panel.querySelector('.zt-hot-meta');
            var headScroll = panel.querySelector('.zt-hot-head-scroll');
            var pc = panel.querySelector('.zt-hot-scroll');
            var mb = panel.querySelector('.zt-hot-mobile');
            if (!sortSel || !riseCb || !reasonCb || !meta || !headScroll || !pc || !mb) return;
            sortSel.value = state.sortMode;
            riseCb.checked = state.riseOn;
            reasonCb.checked = state.reasonOn;

            var themes = sortHotThemes(state.themes, state.sortMode);
            // lastFetchAt 纳入签名：强制刷新/定时重拉后即使题材数据未变，也需刷新尾部更新时间
            var sig = JSON.stringify([state.date, state.sortMode, state.riseOn, state.reasonOn,
                state.loading, state.error, state.lastFetchAt, themes]);
            if (sig === state.sig) return;
            state.sig = sig;

            var total = 0;
            for (var ti = 0; ti < themes.length; ti++) total += themes[ti].stocks.length;
            meta.textContent = '上一交易日 ' + (state.date || '-') + ' · 涨停 ' + total + ' 只'
                + (state.loading ? ' · 加载中…' : ' · 更新 ' + hotTimeText(state.lastFetchAt));

            if (state.error) {
                headScroll.innerHTML = '';
                pc.innerHTML = '<div class="zt-hot-empty">昨日热点加载失败：' + hotEsc(state.error) + '</div>';
                mb.innerHTML = pc.innerHTML;
                return;
            }
            if (!themes.length) {
                headScroll.innerHTML = '';
                var empty = state.loading ? '昨日热点加载中…' : '暂无昨日热点数据';
                pc.innerHTML = '<div class="zt-hot-empty">' + empty + '</div>';
                mb.innerHTML = pc.innerHTML;
                return;
            }

            /** 股票名颜色：涨幅 >6% 标红、<-6% 标绿，其余默认蓝 */
            function nameClass(riseVal) {
                var n = Number(riseVal);
                if (isFinite(n) && n > 6) return ' hot-name-up';
                if (isFinite(n) && n < -6) return ' hot-name-down';
                return '';
            }
            /** 单只股票行：PC 不带板数标签（由板数行头表达），移动端带标签；
             *  股票名与涨幅间插入 &nbsp; 固定一个空格间距；涨停原因文本超长时 CSS 省略号，
             *  title 提供 hover 完整内容，点击由 CSS :focus 展开 */
            function stockHtml(s, withBoard) {
                var rise = riseText(s.rise);
                var riseHtml = state.riseOn && rise.text
                    ? '<em class="zt-hot-rise ' + rise.cls + '">&nbsp;' + hotEsc(rise.text) + '</em>' : '';
                var reason = state.reasonOn ? reasonText({ code: s.code }) : '';
                var reasonHtml = state.reasonOn
                    ? '<span class="zt-hot-reason" title="' + hotEsc(reason) + '" tabindex="0">'
                        + hotEsc(reason) + '</span>' : '';
                var tag = withBoard ? '<i class="zt-hot-board">' + boardLabel(s.boardNum) + '</i>' : '';
                return '<div class="zt-hot-stock">' + tag
                    + '<b class="hot-name' + nameClass(s.rise) + '">' + hotEsc(s.name) + '</b>'
                    + riseHtml + reasonHtml + '</div>';
            }

            // PC：表头 + 汇总行 + 板数行
            var boardMap = Object.create(null);
            for (var a = 0; a < themes.length; a++) {
                var ss = themes[a].stocks;
                for (var b = 0; b < ss.length; b++) {
                    var bn = ss[b].boardNum || 0;
                    if (bn > 0) boardMap[bn] = 1;
                }
            }
            var boardNums = Object.keys(boardMap).map(Number).sort(function (x, y) { return y - x; });

            // 表头单独写入 sticky 容器，表体保留板数行；两者横滚由 bindHotScrollSync 同步
            var headHtml = '<div class="zt-hot-row zt-hot-head"><div class="zt-hot-cell zt-hot-label">题材概念</div>';
            for (var c = 0; c < themes.length; c++) {
                headHtml += '<div class="zt-hot-cell zt-hot-theme-head"><b>' + hotEsc(themes[c].name)
                    + '</b><span>' + themes[c].stocks.length + '</span></div>';
            }
            headHtml += '</div>';
            headScroll.innerHTML = headHtml;
            // 汇总统计仅保留列头的涨停数，不再单独占三行（用户 2026-12-16 反馈）
            var h = '';
            for (var d = 0; d < boardNums.length; d++) {
                var num = boardNums[d];
                var row = '<div class="zt-hot-row"><div class="zt-hot-cell zt-hot-label">'
                    + boardLabel(num) + '</div>';
                for (var e = 0; e < themes.length; e++) {
                    var cell = '';
                    var list = themes[e].stocks;
                    for (var f = 0; f < list.length; f++) {
                        if ((list[f].boardNum || 0) === num) cell += stockHtml(list[f], false);
                    }
                    row += '<div class="zt-hot-cell">' + cell + '</div>';
                }
                h += row + '</div>';
            }
            // 题材 ≤10 时列可收缩均分撑满表格（不出现横向滚动条）；>10 时保留 2.8rem 最小列宽，
            // 单元格溢出 100% 宽的行容器触发横向滚动（行本身不再按 min-content 撑开，避免首板行错位）。
            // 仅值变化时才写 style，避免 MutationObserver 观察到无谓的样式变更。
            // 变量挂 panel（表头与表体的共同祖先），保证 sticky 表头与板数行列宽一致
            var cellMin = themes.length <= 10 ? '0' : '2.8rem';
            if (panel.style.getPropertyValue('--zt-hot-cell-min') !== cellMin) {
                panel.style.setProperty('--zt-hot-cell-min', cellMin);
            }
            pc.innerHTML = h;

            // 移动端：题材块（左侧题材名+家数），右侧按板数分组——同板数三列网格可换行、
            // 不同板数各占一行区域，板数标签只在行首显示一次（股票本身不再带板数标签）。
            var m = '';
            for (var g = 0; g < themes.length; g++) {
                var th = themes[g];
                var boardMapM = Object.create(null);
                var boardOrder = [];
                for (var k = 0; k < th.stocks.length; k++) {
                    var bnM = th.stocks[k].boardNum || 0;
                    if (!boardMapM[bnM]) { boardMapM[bnM] = []; boardOrder.push(bnM); }
                    boardMapM[bnM].push(th.stocks[k]);
                }
                // 板数降序（板数越高越靠前），与 PC 表格一致
                boardOrder.sort(function (x, y) { return y - x; });
                m += '<div class="zt-hot-theme-block"><div class="zt-hot-theme-label"><b>'
                    + hotEsc(th.name) + '</b><span>共 ' + th.stocks.length + ' 只</span></div>'
                    + '<div class="zt-hot-theme-stocks">';
                for (var q = 0; q < boardOrder.length; q++) {
                    var bnRow = boardOrder[q];
                    var grp = boardMapM[bnRow];
                    m += '<div class="zt-hot-board-group"><div class="zt-hot-board-label">'
                        + boardLabel(bnRow) + '</div><div class="zt-hot-board-stocks">';
                    for (var w = 0; w < grp.length; w++) m += stockHtml(grp[w], false);
                    m += '</div></div>';
                }
                m += '</div></div>';
            }
            mb.innerHTML = m;
        }

        function setSort(mode) {
            state.sortMode = mode === 'count' ? 'count' : 'height';
            lsSet(HOT_SORT_KEY, state.sortMode);
            state.sig = '';
            render();
        }
        function setRise(on) {
            state.riseOn = !!on;
            lsSet(HOT_RISE_KEY, state.riseOn ? '1' : '0');
            state.sig = '';
            render();
        }
        function setReason(on) {
            state.reasonOn = !!on;
            lsSet(HOT_REASON_KEY, state.reasonOn ? '1' : '0');
            state.sig = '';
            render();
        }

        /** 激活：互斥其他自建面板 → 显示 → 按上一交易日拉数据 */
        function activate() {
            if (window.__ZT_CLS__ && window.__ZT_CLS__.deactivate) window.__ZT_CLS__.deactivate();
            if (window.__ZT_TRACK__ && window.__ZT_TRACK__.hide) window.__ZT_TRACK__.hide();
            if (window.__ZT_LADDER__ && window.__ZT_LADDER__.hide) window.__ZT_LADDER__.hide();
            state.active = true;
            state.panel = ensurePanel();
            if (!state.panel) return;
            state.panel.hidden = false;
            state.panel.style.display = 'block';
            hideOriginal(true);
            if (window.__ZT_CLS__ && window.__ZT_CLS__.markTab) window.__ZT_CLS__.markTab(1);
            state.sig = '';
            load(false);
        }
        function hide() {
            state.active = false;
            if (state.panel) { state.panel.hidden = true; state.panel.style.display = 'none'; }
            hideOriginal(false);
        }

        /** MutationObserver 重建后维持激活态（签名相同不写 DOM，避免重入卡死） */
        function sync() {
            if (!state.active) return;
            if (!state.panel || !document.contains(state.panel)) {
                state.panel = ensurePanel();
                state.sig = '';
            }
            if (state.panel) { state.panel.hidden = false; state.panel.style.display = 'block'; }
            hideOriginal(true);
            render();
        }

        /** 日期条切日：按新日期的上一交易日重拉 */
        function onDateChange(dateStr) {
            var d = String(dateStr || '');
            if (!/^\d{8}$/.test(d)) return;
            state.dateOverride = d;
            if (state.active) load(true);
        }

        /**
         * 定时重拉：复用涨停聚焦既有刷新窗口判定，仅「面板激活 + 页面可见 + 交易时段内
         * （当日盘中 09:15-15:05）+ 刷新开启 + 间隔满足」时才请求。
         * 已收盘（当日数据完整）或未开盘（非交易日/非交易时段）时不再重复请求接口。
         */
        function startAutoRefresh() {
            if (typeof window.setInterval !== 'function') return;
            window.setInterval(function () {
                if (!state.active || document.visibilityState !== 'visible') return;
                if (!inRefreshWindow()) return;
                var settings = getRefreshSettings();
                if (!settings || !settings.refreshEnabled) return;
                var sec = settings.intervalSec > 0 ? settings.intervalSec : 30;
                if (Date.now() - state.lastFetchAt < sec * 1000) return;
                load(true);
            }, REFRESH_CHECK_MS);
        }
        startAutoRefresh();

        return {
            activate: activate, hide: hide, sync: sync, load: load, fetchRiseMap: fetchRiseMap,
            isActive: function () { return state.active; },
            onDateChange: onDateChange, setSort: setSort, setRise: setRise, setReason: setReason,
            parseHotBoardGroup: parseHotBoardGroup, sortHotThemes: sortHotThemes,
            hotBoardNum: hotBoardNum, hotMaxBoard: hotMaxBoard, hotTimeText: hotTimeText,
            riseText: riseText,
            diag: function () {
                return { active: state.active, date: state.date, loading: state.loading,
                    themes: state.themes.length, sort: state.sortMode,
                    rise: state.riseOn, reason: state.reasonOn };
            }
        };
    })();
    window.__ZT_HOT__ = ZtYesterdayHot;
    window.__ZT_HOT_DEBUG__ = {
        parseHotBoardGroup: ZtYesterdayHot.parseHotBoardGroup,
        sortHotThemes: ZtYesterdayHot.sortHotThemes,
        hotBoardNum: ZtYesterdayHot.hotBoardNum,
        hotMaxBoard: ZtYesterdayHot.hotMaxBoard,
        hotTimeText: ZtYesterdayHot.hotTimeText,
        diag: ZtYesterdayHot.diag
    };

})();

/** ===== 列头 sticky top 动态适配（v141 提取共享，ZtClassify/ZtTrack 共用）=====
 *  背景：.zt-cls-head-scroll 的 sticky top 硬编码 95px，但 vendor fixed 吸顶层高度
 *  随机型/滚动状态变化（95/104/139px 都出现过）——top 偏小时列头吸在 fixed 层下方
 *  被盖住，用户看到"滚动后列头消失"（涨停追踪手机版复现，同分类 v130 案例）。
 *  修复=运行时实测 fixed 层（.fix-wrapper / .select-wrapper-top）最大底缘动态写入，
 *  scroll 节流重测。 */
function watchHeadStickyTop(headScroll) {
    if (!headScroll) return;
    var lastTop = -1;
    function updateTop() {
        var maxBottom = 0;
        var cands = document.querySelectorAll('.fix-wrapper, .stcokList-box .select-wrapper-top');
        for (var i = 0; i < cands.length; i++) {
            var cs = getComputedStyle(cands[i]);
            if (cs.position !== 'fixed') continue;
            var b = cands[i].getBoundingClientRect();
            if (b.height > 5 && b.bottom > maxBottom && b.bottom < 320) maxBottom = b.bottom;
        }
        var top = Math.round(maxBottom);
        if (top !== lastTop) {
            lastTop = top;
            headScroll.style.top = top + 'px';
            // v144：侧栏 sticky top / 左右两列限高与列头共用同一实测值
            // （CSS var 挂在根元素，分类/追踪两个面板同步生效）
            document.documentElement.style.setProperty('--zt-sticky-top', top + 'px');
        }
    }
    updateTop();
    var topTimer = 0;
    document.addEventListener('scroll', function () {
        if (topTimer) return;
        topTimer = setTimeout(function () { topTimer = 0; updateTop(); }, 200);
    }, { passive: true });
}

/** ===== TODO85 涨停追踪（ZtTrack）=====
 *  数据：/stock/data/fupan/latest_zt_stock.json（scripts/gen_latest_zt_stock.py 生成/增量维护）
 *        名称/流通市值/近1年涨停日期列表/最近首末涨停时间/最近封单额/封板率
 *  原因：LatestZTReason（latest_zt_reason_type.json），reason 为空的股票不显示
 *  交互：池 tab 栏「涨停追踪」按钮 → 面板复用 zt-cls-* 样式（左分类右列表）；
 *        PC 左侧分类列带搜索框+搜索建议，移动端同涨停分类（chips 横滑）；
 *        无「全部」分类；>50 条页内分页；默认最近涨停日期降序、同日按首次涨停时间升序 */
var ZtTrack = (function () {
    /** 数据基址：GitHub Pages 项目页部署在 https://yinxuming.github.io/dailystock/ 下，
     *  根绝对路径 /stock/... 会被解析到 https://yinxuming.github.io/stock/（旧仓库根）→ 404。
     *  线上域名补 /dailystock 前缀，本地调试（其他域名）保持根路径不变 */
    var DATA_BASE = (location.hostname === 'yinxuming.github.io' ? '/dailystock' : '') + '/stock/data/fupan/';
    var DATA_URL = DATA_BASE + 'latest_zt_stock.json';
    var REASON_URL = DATA_BASE + 'latest_zt_reason_type.json';
    var SECTOR_URL = DATA_BASE + 'latest_sector_zt_stock.json';  // TODO86
    var PAGE_SIZE = 50;
    var CACHE_PREFIX = 'zt_track_cache_v1_';  // TODO86：日级 localStorage 缓存前缀（三份缓存共用）
    /** HTML 转义（ZtTrack 闭包私有，与其他模块 esc 同实现） */
    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    /** 北京时间当天 YYYYMMDD（localStorage 日级缓存键，与 latest_zt_reason.js 同口径） */
    function bjToday() {
        var d = new Date(Date.now() + 8 * 3600 * 1000);
        return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0')
            + String(d.getUTCDate()).padStart(2, '0');
    }
    /** 读日级缓存：命中当日则返回值，否则 null（失败静默降级为远端拉取） */
    function readDayCache(name) {
        try {
            var raw = localStorage.getItem(CACHE_PREFIX + name);
            if (!raw) return null;
            var data = JSON.parse(raw);
            if (data && data.date === bjToday()) return data.value;
        } catch (e) { /* 缓存损坏忽略 */ }
        return null;
    }
    /** 写日级缓存（当日有效，隔日自动失效） */
    function writeDayCache(name, value) {
        try {
            localStorage.setItem(CACHE_PREFIX + name,
                JSON.stringify({ date: bjToday(), value: value }));
        } catch (e) { /* 存储超限忽略，不影响功能 */ }
    }
    /** 通用缓存加载：当日 localStorage 命中直接返回；否则一次远端拉取写入共享缓存。
     *  TODO86 要求：三份缓存每日只拉一次，刷新页面不重复请求。 */
    function loadCached(name, url) {
        var local = readDayCache(name);
        if (local) return Promise.resolve(local);
        return fetch(url, { cache: 'no-cache' })
            .then(function (r) {
                if (!r.ok) { console.warn('[ZT-TRACK] ' + name + ' HTTP ' + r.status); return null; }
                return r.json();
            })
            .then(function (value) {
                if (value !== null && value !== undefined) writeDayCache(name, value);
                return value;
            })
            .catch(function (e) {
                console.warn('[ZT-TRACK] ' + name + ' fetch FAIL:', e && e.message);
                return null;
            });
    }
    var loaded = false, loading = false, stocks = null, dataDate = '';
    var active = false, panel = null, prevTabIdx = 0;
    var groups = [], curGroup = '', sortKey = 'date', sortDesc = true, page = 1;
    /** 涨停原因映射 {code: reason}：zt_focus 是独立 iframe，stock 层的 LatestZTReason
     *  不可见（T2 验证 sideItems=0 根因），自建加载同路径缓存 json */
    var reasonMap = null;
    var sectorMap = null;  // TODO86：题材缓存 {t: {题材名: {d,n,c}}}
    var SECTOR_MODE_KEY = 'zt_track_sector_mode_v1';
    // TODO86：原因分类默认关闭；用户显式开启后持久化到 localStorage
    var reasonMode = (function () {
        try { return localStorage.getItem(SECTOR_MODE_KEY) === '1'; } catch (e) { return false; }
    })();

    function loadReasons() {
        if (reasonMap) return Promise.resolve(reasonMap);
        return loadCached('reason', REASON_URL).then(function (m) {
            reasonMap = m || {};
            console.log('[ZT-TRACK] reasonMap=' + Object.keys(reasonMap).length);
            return reasonMap;
        });
    }
    /** TODO86：加载题材缓存（日级缓存共用，避免重复拉取）
     *  v152：拉取失败保持 sectorMap=null（空对象为真值会锁死重试），允许切换开关时重拉 */
    function loadSectors() {
        if (sectorMap) return Promise.resolve(sectorMap);
        return loadCached('sector', SECTOR_URL).then(function (m) {
            sectorMap = m || null;
            return sectorMap;
        });
    }
    function reasonOf(code) {
        var v = reasonMap ? reasonMap[code] : null;
        return (v === null || v === undefined) ? '' : String(v).trim();
    }

    /** 加载股票缓存 json（TODO86：走日级 localStorage 缓存，每日只拉一次） */
    function loadData() {
        if (loaded) return Promise.resolve(true);
        if (loading) return Promise.resolve(false);
        loading = true;
        return loadCached('stock', DATA_URL).then(function (payload) {
            loading = false;
            if (!payload) return false;
            stocks = payload.s || {};
            dataDate = String(payload.date || '');
            loaded = true;
            console.log('[ZT-TRACK] stock loaded=' + Object.keys(stocks).length + ' date=' + dataDate);
            return true;
        });
    }

    /** yyyymmdd 数字 → YYYY-MM-DD（title 提示用完整日期） */
    function fmtDate(n) {
        var s = String(n || '');
        return s.length === 8 ? (s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8)) : (s || '--');
    }
    /** 行视图模型：最近日期/时间格式化 + 次数计算 + hover 提示日期列表 */
    function toView(code, arr) {
        var dates = arr[2] || [];
        var d0 = dates.length ? dates[0] : 0;
        var s10 = String(d0);
        var cutoff = d0 - 10;                      // 近10个自然日（yyyymmdd 数值差近似）
        var dates10 = [];
        var datesAll = [];
        for (var i = 0; i < dates.length; i++) {
            datesAll.push(fmtDate(dates[i]));
            if (dates[i] >= cutoff) dates10.push(fmtDate(dates[i]));
        }
        return {
            code: code, name: arr[0] || '--', cm: arr[1] || 0,
            reason: reasonOf(code),
            d0: d0, d0Text: d0 ? (s10.slice(4, 6) + '-' + s10.slice(6, 8)) : '--',
            d0Full: fmtDate(d0), dates10Text: dates10.join('\n'), datesAllText: datesAll.join('\n'),
            ft: arr[3] || '', lt: arr[4] || '',
            // TODO89：列表显示 HH:MM:SS，hover title / 点击 tip 显示完整日期时间
            ftFull: fmtTimeFull(arr[3]), ltFull: fmtTimeFull(arr[4]),
            oa: arr[5] || 0, c10: dates10.length, c1y: dates.length, sr: arr[6] || 0,
            turnover: arr[7] || 0, turnoverRate: arr[8] || 0   // v165：成交金额(亿)/换手率(%)
        };
    }

    /** 时间显示：缓存 first/last_limit_up_time 为完整秒级时间戳（本地时区）。
     *  TODO89 按用户要求列表恢复 HH:MM:SS；日期改由 hover title / 点击 tip 展示，
     *  排序仍直接使用原始时间戳（见 trackDateTime），显示与排序互不干扰。
     *  兼容历史 "HHMMSS" 压缩格式。 */
    function fmtTime(t) {
        t = String(t || '');
        if (/^\d{10}$/.test(t)) {
            var d = new Date(parseInt(t, 10) * 1000);
            var p = function (x) { return (x < 10 ? '0' : '') + x; };
            return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
        }
        if (/^\d{6}$/.test(t)) return t.slice(0, 2) + ':' + t.slice(2, 4) + ':' + t.slice(4, 6);
        return '--';
    }
    /** TODO89：完整时间（YYYY-MM-DD HH:MM:SS），用于 hover/点击提示；本地时区 */
    function fmtTimeFull(t) {
        t = String(t || '');
        if (!/^\d{10}$/.test(t)) return fmtTime(t);
        var d = new Date(parseInt(t, 10) * 1000);
        var p = function (x) { return (x < 10 ? '0' : '') + x; };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' '
            + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    /** 按涨停原因分组：与涨停分类 buildGroupsFromPoolRows 同款逻辑——按"+"拆分
     *  （一股可属多组）、空原因归「其他」、组按股票数降序；无原因股票跳过 */
    function buildGroups() {
        var map = Object.create(null);
        groups = [];
        var byName = Object.create(null);
        for (var code in stocks) {
            var reason = reasonOf(code);
            if (!reason) continue;
            var reasons = reason.split('+').map(function (s) { return String(s || '').trim(); })
                .filter(function (s) { return !!s; });
            if (!reasons.length) reasons = ['其他'];
            for (var j = 0; j < reasons.length; j++) {
                var name = reasons[j];
                var g = byName[name];
                if (!g) { g = byName[name] = { name: name, codes: [] }; groups.push(g); }
                if (g.codes.indexOf(code) < 0) g.codes.push(code);
            }
        }
        groups.sort(function (a, b) { return b.codes.length - a.codes.length; });   // 同分类：按股票数降序
        for (var k = 0; k < groups.length; k++) map[groups[k].name] = groups[k].codes;
        return map;
    }
    /** TODO86：按题材缓存分组——题材顺序直接用缓存顺序（最新日期在前），
     *  股票列表用缓存累积的 codes，仅保留 stock 缓存里存在的代码 */
    function buildSectorGroups() {
        var map = Object.create(null);
        groups = [];
        var t = (sectorMap && sectorMap.t) || {};
        for (var name in t) {
            if (!Object.prototype.hasOwnProperty.call(t, name)) continue;
            var entry = t[name];
            var codes = [];
            var src = (entry && entry.c) || [];
            for (var i = 0; i < src.length; i++) {
                if (stocks[src[i]] && codes.indexOf(src[i]) < 0) codes.push(src[i]);
            }
            if (!codes.length) continue;
            // v164：h=题材涨停日期榜 [[YYYYMMDD, [股票代码,...]], ...]（降序），
            // 第二项为当日接口原样代码列表，涨停数=列表长度；最新日期/列表取 h[0]
            var hist = (entry && entry.h) || [];
            var latest = hist[0] || [];
            var latestCodes = Array.isArray(latest[1]) ? latest[1] : [];
            groups.push({ name: name, codes: codes,
                date: latest[0] || (entry && entry.d) || 0,
                num: latestCodes.length || codes.length,
                history: hist });
            map[name] = codes;
        }
        return map;
    }
    /** 涨停时间排序键：缓存 ft/lt 原始值就是完整秒级时间戳（如 1764500000），
     *  直接按时间戳数值排序即「日期+时间」顺序；无效值返回 Infinity 恒排末尾。
     *  展示侧 fmtTime() 才把它格式化成 HH:MM:SS（不带日期）。 */
    function trackDateTime(v, key) {
        var t = Number(v && v[key]);
        return (isFinite(t) && t > 0) ? t : Infinity;
    }
    var TRACK_SORTERS = {
        date: function (a, b) { return a.d0 - b.d0; },
        ft: function (a, b) { return trackDateTime(a, 'ft') - trackDateTime(b, 'ft'); },  // 首次涨停：原始秒级时间戳
        lt: function (a, b) { return trackDateTime(a, 'lt') - trackDateTime(b, 'lt'); },  // 最后涨停：原始秒级时间戳
        cm: function (a, b) { return a.cm - b.cm; },
        oa: function (a, b) { return a.oa - b.oa; },
        turnover: function (a, b) { return a.turnover - b.turnover; },        // v165 成交金额(亿)
        turnoverRate: function (a, b) { return a.turnoverRate - b.turnoverRate; },  // v165 换手率(%)
        c10: function (a, b) { return a.c10 - b.c10; },
        c1y: function (a, b) { return a.c1y - b.c1y; },
        sr: function (a, b) { return a.sr - b.sr; },
        name: function (a, b) { return a.name.localeCompare(b.name, 'zh'); },
        reason: function (a, b) { return String(a.reason).localeCompare(String(b.reason), 'zh'); }
    };
    function sortRows(rows) {
        var cmp = TRACK_SORTERS[sortKey] || TRACK_SORTERS.date;
        var sign = sortDesc ? -1 : 1;
        var timeSort = (sortKey === 'ft' || sortKey === 'lt');
        return rows.slice().sort(function (a, b) {
            // 无效时间恒排末尾，不随降序翻转（与涨停分类 timeVal 同规则）
            if (timeSort) {
                var ta = trackDateTime(a, sortKey), tb = trackDateTime(b, sortKey);
                if (ta === Infinity && tb !== Infinity) return 1;
                if (tb === Infinity && ta !== Infinity) return -1;
            }
            var d = cmp(a, b) * sign;
            if (d) return d;
            return a.ft < b.ft ? -1 : (a.ft > b.ft ? 1 : 0);   // 同日按首次涨停时间升序
        });
    }

    /** 排序箭头：与涨停分类 sortIcon 同款结构（复刻原站上下三角，zt-cls-nav 样式复用）。
     *  CSS 约定：first-child=上三角（.up 红）、last-child=下三角（.down 红）；
     *  此前把 up/down 统一加在 last-child 上，升序时给下三角加 up 不生效且上三角恒灰，
     *  导致箭头错乱——改为按方向分别给对应的三角上色。 */
    function sortIcon(k) {
        var active = (sortKey === k);
        return '<span class="zt-cls-nav"><i class="' + (active && !sortDesc ? 'up' : '') + '"></i>'
            + '<i class="' + (active && sortDesc ? 'down' : '') + '"></i></span>';
    }
    function headCell(sort, text) {
        return '<div data-sort="' + sort + '">' + text + sortIcon(sort) + '</div>';
    }
    function headCells() {
        return headCell('name', '股票') + headCell('cm', '流通市值') + headCell('reason', '涨停原因')
            + headCell('date', '最近涨停') + headCell('ft', '首次涨停') + headCell('lt', '最后涨停')
            + headCell('oa', '封单额') + headCell('turnover', '成交额') + headCell('turnoverRate', '换手率')
            + headCell('c10', '近10日涨停次数') + headCell('c1y', '近1年涨停次数')
            + headCell('sr', '封板率');
    }
    function rowHtml(v) {
        // 行复用 .zt-cls-row 样式（高度/边框/字号与分类完全一致），仅网格列模板用 track 专属
        return '<div class="zt-cls-row zt-track-grid">'
            + '<div class="zt-cls-c1"><span class="zt-cls-name">' + esc(v.name) + '</span>'
            + '<span class="zt-cls-code">' + v.code + '</span></div>'
            + '<div>' + (v.cm > 0 ? v.cm.toFixed(2) : '--') + '</div>'
            + '<div class="zt-track-reason">' + esc(v.reason) + '</div>'
            // TODO89：最近涨停/首次/最后涨停三列 hover 显示完整日期时间（title），
            // 同时挂 data-tip 支持移动端点击弹提示；列表本身只显示 MM-DD / HH:MM:SS
            + '<div class="zt-track-tip-cell" title="' + esc(v.d0Full) + '" data-tip="最近涨停：' + esc(v.d0Full) + '">'
            + v.d0Text + '</div>'
            + '<div class="zt-track-tip-cell" title="' + esc(v.ftFull) + '" data-tip="首次涨停：' + esc(v.ftFull) + '">'
            + fmtTime(v.ft) + '</div>'
            + '<div class="zt-track-tip-cell" title="' + esc(v.ltFull) + '" data-tip="最后涨停：' + esc(v.ltFull) + '">'
            + fmtTime(v.lt) + '</div>'
            + '<div>' + (v.oa > 0 ? v.oa.toFixed(2) : '--') + '</div>'
            // v165：封单额后新增成交额(亿)与换手率(%)
            + '<div>' + (v.turnover > 0 ? v.turnover.toFixed(2) : '--') + '</div>'
            + '<div>' + (v.turnoverRate > 0 ? v.turnoverRate.toFixed(2) + '%' : '--') + '</div>'
            + '<div title="近10日涨停日期：\n' + esc(v.dates10Text) + '">' + v.c10 + '</div>'
            + '<div title="近1年涨停日期：\n' + esc(v.datesAllText) + '">' + v.c1y + '</div>'
            + '<div>' + (v.sr > 0 ? v.sr.toFixed(1) + '%' : '--') + '</div>'
            + '</div>';
    }

    /** ===== TODO88：题材涨停日期榜弹窗（复用设置弹窗遮罩/对话框样式） ===== */
    var HIST_RISE_KEY = 'zt_history_rise_v1';      // TODO93 最新涨幅复选框（默认不勾选）
    var HIST_RISE_AUTO_KEY = 'zt_history_rise_auto_v1';  // TODO93 自动刷新复选框（默认不勾选）
    var HIST_RISE_CHECK_DEFAULT = 3;               // 勾选自动刷新时默认选中的前 N 个日期
    var HIST_RISE_CHECK_MS = 10000;               // 自动刷新判定周期（同 REFRESH_CHECK_MS）
    var histSortKey = 'date';      // date=日期 / num=涨停数
    var histSortDesc = true;       // 默认按日期降序
    var histGroupName = '';        // 弹窗当前展示的题材名
    // TODO93 最新涨幅状态（localStorage 持久化；riseData[YYYYMMDD] = {code: rise}）
    var histRiseOn = false;
    var histRiseAuto = false;
    var histRiseData = Object.create(null);
    var histRiseTs = 0;            // 最近一次涨幅刷新时间戳（HH:MM:SS 显示）
    var histRiseAutoAt = 0;        // 最近一次自动刷新触发时间（按设置间隔节流）
    var histRiseBusy = Object.create(null);  // 单日期在途请求去重
    // TODO93 选中日期列表（date->true，参与自动刷新）；按题材重置，用户可手动改选
    var histCheckedDates = Object.create(null);
    var histCheckedGroup = '';
    var histCheckedCustom = false; // 用户手动改选过复选框后不再自动重置为前 3
    try {
        histRiseOn = localStorage.getItem(HIST_RISE_KEY) === '1';
        histRiseAuto = localStorage.getItem(HIST_RISE_AUTO_KEY) === '1';
    } catch (eIgn) { /* 存储不可用则用默认值 */ }

    /** 弹窗 DOM 幂等创建；表头点击排序、遮罩/× 关闭、最新涨幅工具行与单行刷新委托 */
    function ensureHistoryDialog() {
        if (document.getElementById('ztHistoryMask')) return;
        var mask = document.createElement('div');
        mask.id = 'ztHistoryMask';
        mask.className = 'zt-filter-mask';
        mask.style.display = 'none';
        var box = document.createElement('div');
        box.innerHTML = '<div class="zt-filter-dialog zt-history-dialog">'
            + '<div class="zt-fd-head"><span class="zt-history-title">题材涨停日期榜</span>'
            + '<span class="zt-fd-x" title="关闭">×</span></div>'
            + '<div class="zt-history-toolbar">'
            + '<label class="zt-history-check"><input type="checkbox" data-hrise>最新涨幅</label>'
            + '<span class="zt-hrise-controls">'
            + '<label class="zt-history-check"><input type="checkbox" data-hrise-auto>自动刷新</label>'
            + '<span class="zt-hrise-meta"></span></span></div>'
            + '<div class="zt-history-head">'
            + '<div class="zt-history-sel-head"><input type="checkbox" data-hcheck-all title="全选/取消选中日期"></div>'
            + '<div data-hsort="date">涨停日期</div><div data-hsort="num">涨停股票数</div>'
            + '<div class="zt-history-names">股票列表</div></div>'
            + '<div class="zt-history-body"></div>'
            + '<div class="zt-fd-foot"><button class="zt-fd-clear zt-history-close">关闭</button></div>'
            + '</div>';
        mask.appendChild(box.firstChild);
        document.body.appendChild(mask);
        // 回填复选框状态
        var riseCb = mask.querySelector('[data-hrise]');
        var autoCb = mask.querySelector('[data-hrise-auto]');
        if (riseCb) riseCb.checked = histRiseOn;
        if (autoCb) autoCb.checked = histRiseAuto;
        syncHistoryToolbar(mask);
        mask.querySelector('.zt-history-close').addEventListener('click', function () { mask.style.display = 'none'; });
        mask.querySelector('.zt-fd-x').addEventListener('click', function () { mask.style.display = 'none'; });
        mask.addEventListener('click', function (e) { if (e.target === mask) mask.style.display = 'none'; });
        mask.querySelector('.zt-history-head').addEventListener('click', function (e) {
            var th = e.target.closest && e.target.closest('[data-hsort]');
            if (!th) return;
            var k = th.getAttribute('data-hsort');
            if (histSortKey === k) histSortDesc = !histSortDesc;
            else { histSortKey = k; histSortDesc = true; }
            renderHistoryDialog();
            if (histRiseOn) refreshHistoryCheckedDates(true);
        });
        // 工具行：最新涨幅 / 自动刷新复选框变更
        mask.addEventListener('change', function (e) {
            var t = e.target;
            if (!t || !t.getAttribute) return;
            if (t.getAttribute('data-hrise') !== null) {
                histRiseOn = !!t.checked;
                try { localStorage.setItem(HIST_RISE_KEY, histRiseOn ? '1' : '0'); } catch (eIgn) {}
                syncHistoryToolbar(mask);
                if (histRiseOn) ensureDefaultCheckedDates();
                renderHistoryDialog();
                if (histRiseOn) refreshHistoryCheckedDates(true);
            } else if (t.getAttribute('data-hrise-auto') !== null) {
                histRiseAuto = !!t.checked;
                try { localStorage.setItem(HIST_RISE_AUTO_KEY, histRiseAuto ? '1' : '0'); } catch (eIgn) {}
                histRiseAutoAt = 0;  // 勾选后立即允许一次刷新判定
                if (histRiseAuto && histRiseOn) {
                    ensureDefaultCheckedDates();
                    renderHistoryDialog();
                    refreshHistoryCheckedDates(true);
                }
            } else if (t.getAttribute('data-hcheck-all') !== null) {
                var rows = historySortedRows();
                histCheckedDates = Object.create(null);
                if (t.checked) {
                    for (var ai = 0; ai < rows.length; ai++) histCheckedDates[String(rows[ai][0])] = true;
                }
                histCheckedCustom = true;
                renderHistoryDialog();
                if (t.checked && histRiseOn) refreshHistoryCheckedDates(true);
            } else if (t.getAttribute('data-hcheck') !== null) {
                var d = String(t.getAttribute('data-hcheck'));
                if (t.checked) histCheckedDates[d] = true;
                else delete histCheckedDates[d];
                histCheckedCustom = true;
                if (t.checked && histRiseOn) refreshHistoryDateRise(d);
            }
        });
        // 单行刷新图标：点击仅重拉该涨停日期的最新涨幅
        mask.addEventListener('click', function (e) {
            var btn = e.target.closest && e.target.closest('.zt-history-rise-refresh');
            if (!btn) return;
            e.stopPropagation();
            refreshHistoryDateRise(btn.getAttribute('data-hrise-date'));
        });
        // v200：点击股票名弹涨停原因提示（hover 由 title 原生提示；复用 showTrackTip 支持移动端点击）
        mask.addEventListener('click', function (e) {
            var nm = e.target.closest && e.target.closest('.zt-history-name');
            if (!nm || !nm.getAttribute('data-tip')) return;
            showTrackTip(nm.getAttribute('data-tip'), e.clientX || 0, e.clientY || 0);
        });
        mask.__ztOpen = function (groupName) {
            if (histGroupName !== groupName) {  // 切换题材时重置选中日期列表
                histCheckedDates = Object.create(null);
                histCheckedCustom = false;
                histCheckedGroup = groupName;
            }
            histGroupName = groupName;
            if (histRiseOn) ensureDefaultCheckedDates();
            syncHistoryToolbar(mask);
            renderHistoryDialog();
            mask.style.display = 'flex';
            if (histRiseOn) refreshHistoryCheckedDates(true);
        };
        startHistoryRiseAutoRefresh();
    }
    /** 同步工具行显隐与更新时间显示 */
    function syncHistoryToolbar(mask) {
        var controls = mask.querySelector('.zt-hrise-controls');
        var meta = mask.querySelector('.zt-hrise-meta');
        var selHead = mask.querySelector('.zt-history-sel-head');
        if (controls) controls.style.display = histRiseOn ? '' : 'none';
        if (selHead) {
            selHead.style.display = histRiseOn ? '' : 'none';
            var rows = historySortedRows();
            var all = mask.querySelector('[data-hcheck-all]');
            if (all) all.checked = rows.length > 0 && rows.every(function (r) { return !!histCheckedDates[String(r[0])]; });
        }
        // v198：rise-on 必须挂在 .zt-history-dialog 上——CSS 选择器为 .zt-history-dialog.rise-on，
        // 此前误加到 mask(.zt-filter-mask) 导致从未匹配，4 列网格不生效、股票列表被挤到下一行竖排。
        var dialog = mask.querySelector('.zt-history-dialog');
        if (dialog && dialog.classList && dialog.classList.toggle) dialog.classList.toggle('rise-on', histRiseOn);
        if (meta) {
            var hot = window.__ZT_HOT__;
            meta.textContent = histRiseTs && hot
                ? '· 涨幅更新 ' + hot.hotTimeText(histRiseTs) : '';
        }
    }
    /** 取当前题材日期榜行（过滤涨停股票数为 0 的天数：不显示、也不发起涨幅查询），
     *  按当前排序口径排序，供渲染与批量刷新共用。 */
    function historySortedRows() {
        var group = null;
        for (var i = 0; i < groups.length; i++) {
            if (groups[i].name === histGroupName) { group = groups[i]; break; }
        }
        var raw = (group && group.history) || [];
        var rows = [];
        for (var r = 0; r < raw.length; r++) {
            var codes = Array.isArray(raw[r] && raw[r][1]) ? raw[r][1] : [];
            if (codes.length > 0) rows.push(raw[r]);  // 涨停股票数=0 的行直接剔除
        }
        rows.sort(function (a, b) {
            var av = histSortKey === 'num' ? (Array.isArray(a[1]) ? a[1].length : 0) : Number(a[0]);
            var bv = histSortKey === 'num' ? (Array.isArray(b[1]) ? b[1].length : 0) : Number(b[0]);
            var d = av - bv;
            return histSortDesc ? -d : d;
        });
        return rows;
    }
    /** 默认勾选前 3 个日期（仅当用户未手动改选且当前无选中时），用于自动刷新起点 */
    function ensureDefaultCheckedDates() {
        if (histCheckedCustom || Object.keys(histCheckedDates).length) return;
        var rows = historySortedRows();
        var n = Math.min(HIST_RISE_CHECK_DEFAULT, rows.length);
        for (var i = 0; i < n; i++) histCheckedDates[String(rows[i][0])] = true;
    }
    /** 拉取单个涨停日期的最新涨幅映射（复用昨日热点 fetchRiseMap），完成后重渲染弹窗 */
    function refreshHistoryDateRise(date) {
        var hot = window.__ZT_HOT__;
        if (!hot || typeof hot.fetchRiseMap !== 'function' || !date || histRiseBusy[date]) return;
        histRiseBusy[date] = true;
        hot.fetchRiseMap(date).then(function (map) {
            delete histRiseBusy[date];
            if (map) { histRiseData[date] = map; histRiseTs = Date.now(); }
            renderHistoryDialog();
        }).catch(function () {
            delete histRiseBusy[date];
        });
    }
    /** 对用户选中日期列表批量拉取最新涨幅（只查非 0 行日期，force=true 忽略已有缓存） */
    function refreshHistoryCheckedDates(force) {
        var hot = window.__ZT_HOT__;
        if (!hot || typeof hot.fetchRiseMap !== 'function') return;
        var rows = historySortedRows();
        var valid = Object.create(null);
        for (var i = 0; i < rows.length; i++) valid[String(rows[i][0])] = true;
        var dates = Object.keys(histCheckedDates);
        for (var j = 0; j < dates.length; j++) {
            var date = dates[j];
            if (!histCheckedDates[date] || !valid[date]) continue;  // 非当前显示日期（含 0 行）不查询
            if (!force && histRiseData[date]) continue;
            refreshHistoryDateRise(date);
        }
    }
    /** TODO93 自动刷新：弹窗打开 + 页面可见 + 交易窗口内（复用 inRefreshWindow，
     *  北京工作日 09:15-15:05）+ 勾选最新涨幅/自动刷新 + 达到设置间隔时才定时重拉选中日期；
     *  收盘后或非交易时间仅保留打开/勾选时的 1 次初始请求，不再持续拉取无用数据。 */
    function startHistoryRiseAutoRefresh() {
        if (typeof window.setInterval !== 'function') return;
        window.setInterval(function () {
            if (!histRiseOn || !histRiseAuto) return;
            var mask = document.getElementById('ztHistoryMask');
            if (!mask || mask.style.display === 'none' || document.visibilityState !== 'visible') return;
            if (!inRefreshWindow()) return;  // 收盘后/非交易时间停止定时请求
            var settings = window.__ZT_SETTINGS__ ? window.__ZT_SETTINGS__() : null;
            if (!settings || !settings.refreshEnabled) return;
            var sec = settings.intervalSec > 0 ? settings.intervalSec : 30;
            if (Date.now() - histRiseAutoAt < sec * 1000) return;
            histRiseAutoAt = Date.now();
            refreshHistoryCheckedDates(true);
        }, HIST_RISE_CHECK_MS);
    }
    /** 代码列表转股票名称（顿号分隔）：查 latest_zt_stock.json 的 stocks[code][0]，
     *  缓存未收录该代码时回退显示代码本身，保证每日列表始终可读。 */
    function historyNames(codes) {
        var arr = Array.isArray(codes) ? codes : [];
        var names = [];
        for (var i = 0; i < arr.length; i++) {
            var code = String(arr[i] || '');
            var rec = (stocks || {})[code];
            names.push(rec && rec[0] ? String(rec[0]) : code);
        }
        return names.join('、');
    }
    /** TODO88.1 / TODO94：按题材最近 N 次涨停日期统计股票出现次数，取前 M 高频股票标红（龙头股）。
     *  historyRecent=统计最近 N 次日期（0=统计全部，默认20）；historyTopN=取前 M 只（默认7）。
     *  股票列表按涨停时间顺序排列（越靠前涨停越早），同频次时取最早涨停的股票优先：
     *  以「首次涨停序」(日期升序 + 当日列表下标) 作为 tie-break 键，越小越早涨停。 */
    function historyHotCodes(history) {
        // 独立 IIFE 无法访问顶层常量，默认值与 getRefreshSettings 保持一致（最近20次 / 前7只）
        var topN = 7, recent = 20;
        try {
            var getter = window.__ZT_SETTINGS__;
            if (getter) {
                var s = getter() || {};
                topN = parseInt(s.historyTopN, 10);
                recent = parseInt(s.historyRecent, 10);
            }
        } catch (eIgn) { /* 桥接不可用时回退默认 */ }
        if (isNaN(topN)) topN = 7;
        if (isNaN(recent)) recent = 20;
        topN = Math.max(1, Math.min(20, topN));
        recent = Math.max(0, Math.min(999, recent));
        var all = Array.isArray(history) ? history : [];
        // 取最近 recent 次日期（history 降序，最新在前）；recent=0 表示不限制统计全部
        var rows = recent > 0 ? all.slice(0, recent) : all;
        var counter = Object.create(null), firstKey = Object.create(null);
        // 计算每只股票的最早涨停序：日期越小越早，同日列表下标越小越早（涨停时间顺序）
        for (var i = 0; i < rows.length; i++) {
            var date = Number(rows[i] && rows[i][0]) || 0;
            var codes = Array.isArray(rows[i] && rows[i][1]) ? rows[i][1] : [];
            for (var j = 0; j < codes.length; j++) {
                var code = String(codes[j] || '');
                if (!code) continue;
                counter[code] = (counter[code] || 0) + 1;
                var key = date * 1000 + j;
                if (!(code in firstKey) || key < firstKey[code]) firstKey[code] = key;
            }
        }
        var ranked = Object.keys(counter);
        ranked.sort(function (a, b) {
            var d = counter[b] - counter[a];
            return d ? d : firstKey[a] - firstKey[b];
        });
        var hot = Object.create(null);
        for (var k = 0; k < Math.min(topN, ranked.length); k++) hot[ranked[k]] = 1;
        return hot;
    }
    /** 股票列表 HTML：高频股票名红色显示，其余正常；顿号分隔且保持接口原顺序。
     *  TODO93：riseMap 存在时（勾选最新涨幅），每只股票名后附最新涨幅（同昨日热点 riseText/样式）。
     *  v200：每只股票名挂 title（hover 原生提示）+ data-tip（点击弹层），显示该股涨停原因，
     *  复用 ZtTrack.reasonOf（latest_zt_reason_type.json），与昨日热点/追踪的原因口径一致。 */
    function historyNamesHtml(codes, hot, riseMap) {
        var arr = Array.isArray(codes) ? codes : [];
        var hotApi = window.__ZT_HOT__;
        var parts = [];
        for (var i = 0; i < arr.length; i++) {
            var code = String(arr[i] || '');
            var rec = (stocks || {})[code];
            var name = esc(rec && rec[0] ? String(rec[0]) : code);
            var reason = reasonOf(code);
            var tipAttr = reason ? ' title="涨停原因：' + esc(reason) + '" data-tip="涨停原因：' + esc(reason) + '"' : '';
            var label = hot && hot[code]
                ? '<span class="zt-history-hot zt-history-name"' + tipAttr + '>' + name + '</span>'
                : '<span class="zt-history-name"' + tipAttr + '>' + name + '</span>';
            if (riseMap && hotApi && typeof hotApi.riseText === 'function') {
                var rt = hotApi.riseText(riseMap[code]);
                if (rt.text) label += '<em class="zt-hot-rise ' + rt.cls + '">&nbsp;' + rt.text + '</em>';
            }
            parts.push(label);
        }
        return parts.join('、');
    }
    /** 按当前排序渲染日期榜行（h: [[YYYYMMDD, [code,...]], ...]）：
     *  涨停股票数列=列表长度，股票列表列=按代码查名称后顿号分隔。 */
    function renderHistoryDialog() {
        var mask = document.getElementById('ztHistoryMask');
        if (!mask) return;
        var group = null;
        for (var i = 0; i < groups.length; i++) {
            if (groups[i].name === histGroupName) { group = groups[i]; break; }
        }
        mask.querySelector('.zt-history-title').textContent = '题材涨停日期榜 · ' + histGroupName;
        var head = mask.querySelectorAll('[data-hsort]');
        for (var j = 0; j < head.length; j++) {
            var k = head[j].getAttribute('data-hsort');
            head[j].className = (k === histSortKey) ? (histSortDesc ? 'on down' : 'on up') : '';
        }
        var rows = historySortedRows();
        // TODO88.1：高频股票按原始列表顺序统计（不受弹窗排序影响）
        var hotCodes = historyHotCodes((group && group.history) || []);
        syncHistoryToolbar(mask);
        mask.querySelector('.zt-history-body').innerHTML = rows.length
            ? rows.map(function (r) {
                var date = String(r[0]);
                var codes = Array.isArray(r[1]) ? r[1] : [];
                // TODO93：勾选最新涨幅时，日期列前加选中复选框、末尾加单行刷新图标；股票名后附当日最新涨幅
                var selCell = histRiseOn
                    ? '<div class="zt-history-sel"><input type="checkbox" data-hcheck="' + esc(date) + '"'
                      + (histCheckedDates[date] ? ' checked' : '') + ' title="选中该日期参与自动刷新"></div>'
                    : '';
                var dateCell = esc(date)
                    + (histRiseOn
                        ? '<button type="button" class="zt-history-rise-refresh"'
                          + ' data-hrise-date="' + esc(date) + '" title="刷新该日期最新涨幅">⟳</button>'
                        : '');
                return '<div class="zt-history-row">' + selCell + '<div>' + dateCell + '</div>'
                    + '<div>' + codes.length + '</div>'
                    + '<div class="zt-history-names" title="' + esc(historyNames(codes)) + '">'
                    + historyNamesHtml(codes, hotCodes, histRiseOn ? histRiseData[date] : null) + '</div></div>';
            }).join('')
            : '<div class="zt-history-empty">该题材暂无涨停日期数据（需重新全量生成题材缓存）</div>';
    }

    function sideHtml() {
        var html = '<div class="zt-track-search-wrap">'
            + '<input class="zt-track-search" placeholder="搜索涨停原因">'
            + '<div class="zt-track-sugg"></div></div>';
        for (var i = 0; i < groups.length; i++) {
            var g = groups[i];
            html += '<div class="zt-cls-side-item' + (g.name === curGroup ? ' on' : '') + '"'
                + ' data-theme="' + esc(g.name) + '" title="' + esc(g.name) + '">'
                + esc(g.name) + '(' + g.codes.length + ')</div>';
        }
        // v147：回顶按钮移到 panel 级（见 ensurePanel），不再放 side 内——
        // side 内 sticky bottom 在长列表(5861项)下位置飘忽且被截图判定"没实现"；
        // panel 级 absolute 钉在侧栏右上角，稳定可见、不随分类列表滚动
        return html;
    }

    function render() {
        // v171：两个面板 DOM 独立后，追踪的非激活异步回调（toggle 加载完成、原因分类切换）
        // 仍可能抵达 render；不加激活态守卫会覆写已切回的分类面板（用户反馈菜单串台根因之一）
        if (!active || !panel || panel.style.display === 'none') return;
        // Vue 盘中轮询会重渲染原站节点（display 恢复）——render 是数据加载后的收口点，
        // 幂等重藏一次原站表头/表体，避免追踪面板上方再浮出一条原站列头
        if (active) hideOriginal(true);
        var map = buildGroupsMap();
        // TODO85 兜底：curGroup 可能在 groups 尚空时被置为 ''（show() 先 render 的竞态），
        // groups 填充后必须重新校准，否则 map[''] 恒空=面板永远 0 行
        if (!curGroup || !map[curGroup]) curGroup = groups.length ? groups[0].name : '';
        // TODO85 顺序：side 必须在 buildGroupsMap 之后渲染（sideHtml 依赖 groups，
        // 先渲染会拿到旧空数组=sideItems=0 而 rows 正常）
        var side = panel.querySelector('.zt-cls-side');
        side.innerHTML = sideHtml();
        // v147：按钮在 panel 级（不随 side 重建），按当前 scrollTop 复位显示态
        var backtop = panel.querySelector('.zt-track-backtop');
        if (backtop) backtop.classList.toggle('show', side.scrollTop > 200);
        var codes = map[curGroup] || [];
        var rows = [];
        for (var i = 0; i < codes.length; i++) {
            if (stocks[codes[i]]) rows.push(toView(codes[i], stocks[codes[i]]));
        }
        rows = sortRows(rows);
        var pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        if (page > pages) page = pages;
        var slice = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        var body = '';
        for (var i = 0; i < slice.length; i++) body += rowHtml(slice[i]);
        if (!slice.length) body = '<div class="zt-track-empty">该分类暂无数据</div>';
        panel.querySelector('.zt-cls-head-wrap').innerHTML =
            '<div class="zt-cls-mainhead"><span>涨停追踪 · ' + esc(curGroup) + '（' + rows.length + '）<em class="zt-track-date">数据: '
            + esc(dataDate || '--') + '</em></span>'
            // TODO88：题材涨停日期榜入口，放在「原因分类」开关左侧（标题行）
            + (!reasonMode ? '<button type="button" class="zt-track-history-btn" '
                + 'title="查看当前题材的涨停日期及涨停股票数">题材涨停日期榜</button>' : '')
            // TODO86：原因分类开关（默认关闭=按题材；与涨停分类同款 CSS，位置在标题行）
            + '<label class="zt-cls-reason-toggle" title="开启后按涨停原因分类；关闭后按题材分类（latest_sector_zt_stock.json）">'
            + '<input type="checkbox" class="zt-cls-reason-ck"' + (reasonMode ? ' checked' : '') + '>原因分类</label></div>';
        panel.querySelector('.zt-cls-head-scroll .zt-cls-head-row').innerHTML = headCells();
        panel.querySelector('.zt-cls-main').innerHTML = body + pagerHtml(pages);
        try { console.log('[ZT-TRACK-TOGGLE] RENDER groups=' + groups.map(function (g) { return g.name; }).join(',')
            + ' curGroup=' + curGroup + ' rows=' + rows.length); } catch (eL) { /* 忽略 */ }
    }
    var groupsMap = null;
    function buildGroupsMap() {
        // TODO86：开启原因分类走 buildGroups（涨停原因），关闭走 buildSectorGroups（题材缓存）
        if (!groupsMap) groupsMap = reasonMode ? buildGroups() : buildSectorGroups();
        return groupsMap;
    }
    /** TODO86：切换原因分类开关——重置分组缓存，保持当前分类名（不存在则取第一组） */
    function toggleReasonMode(on) {
        try { console.log('[ZT-TRACK-TOGGLE] CHANGE on=' + on + ' reasonMode(before)=' + reasonMode
            + ' active=' + active + ' sectorMap=' + (sectorMap ? 1 : 0) + ' stocks=' + (stocks ? Object.keys(stocks).length : 0)); } catch (eL) { /* 忽略 */ }
        if (reasonMode === on) return;
        reasonMode = on;
        try { localStorage.setItem(SECTOR_MODE_KEY, on ? '1' : '0'); } catch (e) { /* 忽略 */ }
        groupsMap = null;
        page = 1;
        curGroup = '';
        try { console.log('[ZT-TRACK-TOGGLE] RESET groupsMap=null curGroup=""'); } catch (eL) { /* 忽略 */ }
        // v152：题材缓存加载失败（sectorMap=null）时切换回题材要重试，不能拿空分组渲染
        var ready = on || sectorMap ? Promise.resolve() : loadSectors();
        ready.then(function () { render(); });
    }

    function pagerHtml(pages) {
        if (pages <= 1) return '';
        return '<div class="zt-track-pager"><button data-p="prev"' + (page <= 1 ? ' disabled' : '')
            + '>上一页</button><span>第 ' + page + ' / ' + pages + ' 页</span>'
            + '<button data-p="next"' + (page >= pages ? ' disabled' : '') + '>下一页</button></div>';
    }

    /** 面板滚动同步（列头/表体独立横滚区，与 ZtClassify 同款逻辑） */
    function bindScrollSync(p) {
        var headScroll = p.querySelector('.zt-cls-head-scroll');
        var main = p.querySelector('.zt-cls-main');
        if (!headScroll || !main) return;
        var syncing = false;
        headScroll.addEventListener('scroll', function () {
            if (syncing) return; syncing = true; main.scrollLeft = headScroll.scrollLeft; syncing = false;
        }, { passive: true });
        main.addEventListener('scroll', function () {
            if (syncing) return; syncing = true; headScroll.scrollLeft = main.scrollLeft; syncing = false;
        }, { passive: true });
        // v141：吸顶 top 动态实测（此前漏加，手机版滚动后列头被 vendor fixed 层盖住=消失）
        watchHeadStickyTop(headScroll);
    }

    /** TODO89：移动端点击单元格显示完整时间提示（复用汇总面板的 .zt-stock-tip 样式） */
    function ensureTrackTip() {
        var tip = document.getElementById('ztTrackTip');
        if (!tip) {
            tip = document.createElement('div');
            tip.id = 'ztTrackTip';
            tip.className = 'zt-stock-tip';
            document.body.appendChild(tip);
        }
        if (!document.__ztTrackTipBound) {
            document.__ztTrackTipBound = true;
            document.addEventListener('click', function (e) {
                var box = document.getElementById('ztTrackTip');
                if (box && !(e.target && e.target.closest
                    && e.target.closest('.zt-track-tip-cell, .zt-history-name'))) {
                    box.style.display = 'none';
                }
            });
        }
        return tip;
    }

    /** TODO89：提示框跟随点击位置，靠近右/下边界时翻边，3 秒自动收起 */
    function showTrackTip(text, x, y) {
        var tip = ensureTrackTip();
        tip.textContent = text || '';
        tip.style.display = 'block';
        var w = tip.offsetWidth || 0, h = tip.offsetHeight || 0;
        var left = x + 14, top = y + 14;
        if (left + w > window.innerWidth - 8) left = Math.max(8, x - w - 14);
        if (top + h > window.innerHeight - 8) top = Math.max(8, y - h - 14);
        tip.style.left = left + 'px';
        tip.style.top = top + 'px';
        if (tip.__ztTimer) clearTimeout(tip.__ztTimer);
        tip.__ztTimer = setTimeout(function () { tip.style.display = 'none'; }, 3000);
    }

    function bindPanel(p) {
        ensureHistoryDialog();  // TODO88：题材涨停日期榜弹窗（幂等）
        // TODO86：原因分类开关 change 委托（标题行随 render 重建，故委托到 panel）
        p.addEventListener('change', function (e) {
            var ck = e.target && e.target.closest && e.target.closest('.zt-cls-reason-ck');
            if (ck && p.contains(ck)) toggleReasonMode(!!ck.checked);
        });
        // 分类点击 / 列头排序 / 分页 / 搜索建议（panel 级事件委托，渲染重建不丢）
        p.addEventListener('click', function (e) {
            // TODO89：最近涨停/首停/末停三列点击弹完整时间（移动端无法 hover title）
            var tipCell = e.target.closest && e.target.closest('.zt-track-tip-cell');
            if (tipCell && p.contains(tipCell)) {
                showTrackTip(tipCell.getAttribute('data-tip') || '', e.clientX || 0, e.clientY || 0);
                return;
            }
            var t = e.target.closest('.zt-track-backtop');
            if (t && p.contains(t)) {
                var sideWrap = p.querySelector('.zt-cls-side');
                if (sideWrap) sideWrap.scrollTop = 0;   // 一键回分类列表顶部
                return;
            }
            // TODO88：题材涨停日期榜入口（sideHtml 每次 render 重建，事件委托到 panel）
            t = e.target.closest('.zt-track-history-btn');
            if (t && p.contains(t)) {
                var mask = document.getElementById('ztHistoryMask');
                if (mask && mask.__ztOpen) mask.__ztOpen(curGroup);
                return;
            }
            t = e.target;
            while (t && t !== p && !(t.getAttribute && t.getAttribute('data-theme'))) t = t.parentElement;
            if (t && t !== p) {
                curGroup = t.getAttribute('data-theme'); page = 1; render();
                // v144：只滚动左侧分类容器到选中项——scrollIntoView 会连带滚动页面，
                // 把位于面板顶部的右侧列表顶出视口（用户反馈"点深处分类右侧空白"
                // +"在右侧滚轮滚的是左侧分类"根因）
                var side = p.querySelector('.zt-cls-side');
                var main = p.querySelector('.zt-cls-main');
                var on = p.querySelector('.zt-cls-side-item.on');
                if (on && side) {
                    var ir = on.getBoundingClientRect(), sr = side.getBoundingClientRect();
                    if (ir.top < sr.top) side.scrollTop += ir.top - sr.top - 2;
                    else if (ir.bottom > sr.bottom) side.scrollTop += ir.bottom - sr.bottom + 2;
                }
                // 右侧列表回第1条：PC 为限高独立滚动容器，手机端随页面滚（scrollTop 恒 0）
                if (main) main.scrollTop = 0;
                var sugg = p.querySelector('.zt-track-sugg');
                if (sugg) sugg.style.display = 'none';
                return;
            }
            t = e.target.closest('[data-sort]');
            if (t && p.contains(t)) {
                var k = t.getAttribute('data-sort');
                if (sortKey === k) sortDesc = !sortDesc; else { sortKey = k; sortDesc = true; }
                render();
                return;
            }
            t = e.target.closest('[data-p]');
            if (t && p.contains(t) && !t.disabled) {
                page += t.getAttribute('data-p') === 'next' ? 1 : -1;
                render();
            }
        });
        // 搜索建议（v141 修复"搜索完全不可用"）：input 事件委托到 panel 级——
        // 搜索框在 .zt-cls-side 内，render() 每次重建 side 内容；旧实现在 bindPanel 时
        // side 尚空、input 节点不存在，直绑监听从未挂上（即使挂上也会随节点替换丢失）
        p.addEventListener('input', function (e) {
            var search = e.target;
            if (!search || !search.classList || !search.classList.contains('zt-track-search')) return;
            var sugg = p.querySelector('.zt-track-sugg');
            if (!sugg) return;
            var q = String(search.value || '').trim().toLowerCase();
            if (!q) { sugg.style.display = 'none'; return; }
            var hits = [];
            // v139 groups 已对象化 {name, codes}——必须取 name 匹配
            for (var i = 0; i < groups.length && hits.length < 10; i++) {
                if (groups[i].name.toLowerCase().indexOf(q) >= 0) hits.push(groups[i].name);
            }
            sugg.innerHTML = hits.length
                ? hits.map(function (h) { return '<div data-theme="' + esc(h) + '">' + esc(h) + '</div>'; }).join('')
                : '<div class="zt-track-sugg-none">无匹配分类</div>';
            sugg.style.display = 'block';
            // v146：手机端建议为 fixed（脱离 chips 横滑容器的 overflow-y:hidden 裁剪），
            // 按搜索框视口矩形定位到其正下方；PC 仍是 absolute/top:100%，不动
            if (getComputedStyle(sugg).position === 'fixed') {
                var sr = search.getBoundingClientRect();
                var sh = sugg.offsetHeight || 0;
                sugg.style.left = Math.round(sr.left) + 'px';
                // 搜索框靠近屏幕底部时向上翻转，避免建议超出视口只能看到前几条
                sugg.style.top = (sr.bottom + 2 + sh > window.innerHeight && sr.top - sh - 2 > 0)
                    ? Math.round(sr.top - sh - 2) + 'px'
                    : Math.round(sr.bottom + 2) + 'px';
            }
        });
        // v145：左侧分类容器滚动超过阈值显示回顶按钮（容器在 bindPanel 时已存在，
        // 节点不随 render 重建，故直接绑定一次即可；按钮本身重建但事件走 panel 委托）
        var sideEl = p.querySelector('.zt-cls-side');
        if (sideEl && !sideEl.__ztBacktopBound) {
            sideEl.__ztBacktopBound = true;
            sideEl.addEventListener('scroll', function () {
                var btn = p.querySelector('.zt-track-backtop');
                if (btn) btn.classList.toggle('show', sideEl.scrollTop > 200);
            }, { passive: true });
        }
        bindScrollSync(p);
    }

    function ensurePanel() {
        var box = document.querySelector('.stcokList-box');
        if (!box) return null;
        panel = box.querySelector('.zt-track-panel');
        if (!panel) {
            panel = document.createElement('div');
            panel.className = 'zt-cls-panel zt-track-panel';
            panel.style.display = 'none';
            panel.innerHTML = '<div class="zt-cls-side"></div>'
                + '<div class="zt-cls-main-col"><div class="zt-cls-head-wrap"></div>'
                + '<div class="zt-cls-head-scroll"><div class="zt-cls-head-row zt-track-grid"></div></div>'
                + '<div class="zt-cls-main"></div></div>'
                // v147：回顶按钮放 panel 级，absolute 钉在侧栏右上角，不随分类列表滚动
                + '<div class="zt-track-backtop" title="回到分类列表顶部">↑ 顶部</div>';
            var cls = box.querySelector('.zt-cls-panel:not(.zt-ladder-panel)');
            if (cls && cls.parentNode === box) box.insertBefore(panel, cls.nextSibling);
            else {
                var tw = box.querySelector('.table-wrapper');
                if (tw && tw.parentNode === box) box.insertBefore(panel, tw.nextSibling);
                else box.appendChild(panel);
            }
            bindPanel(panel);
        }
        return panel;
    }

    /** 隐藏原站表头+表体（v140 修复"两个列头"：此前只藏 .table-wrapper，
     *  原站列头 .select-wrapper-top .tab-box 漏藏仍显示——与 ZtClassify.hideOriginal 同款） */
    function hideOriginal(show) {
        var box = document.querySelector('.stcokList-box');
        if (!box) return;
        var header = box.querySelector('.select-wrapper-top .tab-box');
        var tw = box.querySelector('.table-wrapper');
        if (header) header.style.display = show ? 'none' : '';
        if (tw) tw.style.display = show ? 'none' : '';
    }

    function show() {
        ensurePanel();
        if (window.__ZT_CLS__ && window.__ZT_CLS__.deactivate) window.__ZT_CLS__.deactivate();
        if (window.__ZT_LADDER__ && window.__ZT_LADDER__.hide) window.__ZT_LADDER__.hide();
        if (window.__ZT_HOT__ && window.__ZT_HOT__.hide) window.__ZT_HOT__.hide();  // TODO92 互斥
        active = true;
        panel.style.display = 'flex';
        // 隐藏原站列表（与涨停分类一致：表头+表体都藏，面板接管内容区）
        hideOriginal(true);
        if (window.__ZT_CLS__ && window.__ZT_CLS__.markTab) window.__ZT_CLS__.markTab(3);  // TODO92 追踪后移
        render();
    }
    function hide() {
        active = false;
        if (panel) panel.style.display = 'none';
        hideOriginal(false);
    }
    function toggle() {
        if (active) {
            hide();
            if (window.__ZT_CLS__ && window.__ZT_CLS__.markTab) window.__ZT_CLS__.markTab(prevTabIdx);
            return;
        }
        prevTabIdx = 0;
        show();
        if (!loaded) {
            loadData().then(function (ok) {
                if (ok) {
                    // TODO86：三份缓存并行加载（各自日级 localStorage 去重，每日只拉一次）
                    Promise.all([loadReasons(), loadSectors()]).then(function () {
                        groupsMap = null;
                        curGroup = groups.length ? groups[0].name : '';
                        render();
                    });
                } else if (panel) {
                    panel.querySelector('.zt-cls-main').innerHTML =
                        '<div class="zt-track-empty">缓存未生成：请在私有仓库运行 scripts/gen_latest_zt_stock.py'
                        + '（或本地 python scripts/gen_latest_zt_stock.py --days 6）后重试</div>';
                }
            });
        }
    }

    /** TODO89：供涨停分类降级展示复用本模块的日级缓存（同一份 JSON 不重复请求） */
    function ensureCache() {
        var waitStock = function (n) {
            return loadData().then(function (ok) {
                if (ok || !loading || n <= 0) return null;
                return new Promise(function (resolve) { setTimeout(resolve, 200); })
                    .then(function () { return waitStock(n - 1); });
            });
        };
        return waitStock(10).then(function () {
            return loadReasons();
        }).then(function () {
            return { stocks: stocks || {}, reasons: reasonMap || {} };
        });
    }

    return {
        toggle: toggle, hide: hide,
        isActive: function () { return active; },
        reload: function () { loaded = false; groupsMap = null; return loadData(); },
        ensureCache: ensureCache,
        /** TODO89 时间格式化纯函数（供单测） */
        fmtTime: fmtTime, fmtTimeFull: fmtTimeFull,
        /** TODO88.1 日期榜高频股票纯函数（供单测） */
        historyHotCodes: historyHotCodes, historyNamesHtml: historyNamesHtml
    };
})();
window.__ZT_TRACK__ = ZtTrack;


