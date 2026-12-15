/**
 * 全局布局常量（唯一来源）。
 * JS 通过 window.FP_LAYOUT 引用；同时把同一份值注入 CSS 变量，style.css 不再重复定义宽度。
 * 修改列宽只改本文件，CSS 与 JS 会同步生效。
 */
(function () {
    'use strict';

    /** 全局布局常量对象 */
    var FP_LAYOUT = Object.freeze({
        PREVIEW_W: 180,        // 分时预览 SVG 宽度（px）
        PREVIEW_H: 56,         // 分时预览 SVG 高度（px）
        MIN_COMPACT_COL_W: 24, // 紧凑模式列宽下限（px），避免缩放后不可读
        DEFAULT_COL_W: 70,     // 未登记列的兜底基准宽（px）
        FIXED_COMPACT_KEYS: Object.freeze(['col0', '#']), // 紧凑模式固定列：复选框、序号；股票列参与比例分配
        FIXED_COMPACT_WIDTHS: Object.freeze({ // 紧凑模式固定列宽映射
            'col0': 30,        // 复选框固定最小宽（px）
            '#': 44            // 序号固定最小宽（px），避免表头 # 被截断
        }),
        COL_WIDTHS: Object.freeze({ // 各列基准宽映射
            'col0': 30,        // 复选框列基准宽（px）
            '#': 40,           // 序号列基准宽（px）
            '股票': 80,        // 股票列基准宽（px），名称+代码两行，参与紧凑比例分配
            '分时预览': 180,   // 分时预览列基准宽（px）
            '涨幅': 92,        // 涨幅列基准宽（px），涨幅+现价两行
            '成交额': 76,      // 成交额列基准宽（px）
            '流通市值': 76,    // 流通市值列基准宽（px）
            '换手%': 50,       // 换手率列基准宽（px）
            '封单额': 76,      // 封单额列基准宽（px）
            '封成比': 54,      // 封成比列基准宽（px）
            '首次封板': 70,    // 首次封板列基准宽（px）
            '最后封板': 70,    // 最后封板列基准宽（px）
            '开板': 44,        // 开板次数列基准宽（px）
            '封板率': 54,      // 近一年封板率列基准宽（px）
            '连板': 110,       // 连板列基准宽（px），连板数+板型两行
            '几天几板': 54,    // 几天几板列基准宽（px）
            '涨停原因': 220,   // 涨停原因列基准宽（px）
            '龙虎榜': 88,      // 龙虎榜列基准宽（px）
            '行业': 92,        // 行业列基准宽（px），默认隐藏
            '涨停价': 68,      // 涨停价列基准宽（px），炸板池
            '距涨停%': 76,     // 距涨停列基准宽（px），炸板池
            '连续跌停': 60,    // 连续跌停列基准宽（px），跌停池
            '炸板次数': 50     // 炸板次数列基准宽（px），炸板池
        }),
        POOL_WIDTHS: Object.freeze({ // 三池非紧凑表宽映射
            zt: 1608,          // 涨停池非紧凑表宽（px）
            dt: 690,           // 跌停池非紧凑表宽（px）
            zb: 748            // 炸板池非紧凑表宽（px）
        }),
        CATEGORY: Object.freeze({ // 左侧分类栏宽度映射
            bar: 250,          // 左侧分类栏整体宽度（px）
          name: 124,          // 左侧分类栏“分类”列宽度（px）
            num: 38            // 左侧分类栏数字列宽度（px）
        })
    });

    if (typeof window !== 'undefined') window.FP_LAYOUT = FP_LAYOUT;

    /** CSS 变量映射：值全部来自 FP_LAYOUT，杜绝 CSS/JS 两处重复定义 */
    var w = FP_LAYOUT.COL_WIDTHS;
    var CSS_VARS = Object.freeze({
        '--fp-col-check': w['col0'] + 'px',       // 复选框列宽
        '--fp-col-rank': w['#'] + 'px',           // 序号列宽
        '--fp-col-stock': w['股票'] + 'px',       // 股票列宽
        '--fp-col-preview': w['分时预览'] + 'px', // 分时预览列宽
        '--fp-spark-h': FP_LAYOUT.PREVIEW_H + 'px', // 分时图高度
        '--fp-col-change': w['涨幅'] + 'px',      // 涨幅列宽
        '--fp-col-amount': w['成交额'] + 'px',    // 成交额列宽
        '--fp-col-float-mv': w['流通市值'] + 'px', // 流通市值列宽
        '--fp-col-turnover': w['换手%'] + 'px',   // 换手率列宽
        '--fp-col-seal-fund': w['封单额'] + 'px', // 封单额列宽
        '--fp-col-seal-ratio': w['封成比'] + 'px', // 封成比列宽
        '--fp-col-first-seal': w['首次封板'] + 'px', // 首次封板列宽
        '--fp-col-last-seal': w['最后封板'] + 'px', // 最后封板列宽
        '--fp-col-open': w['开板'] + 'px',        // 开板次数列宽
        '--fp-col-seal-rate': w['封板率'] + 'px', // 近一年封板率列宽
        '--fp-col-lb': w['连板'] + 'px',          // 连板列宽
        '--fp-col-lb-days': w['几天几板'] + 'px', // 几天几板列宽
        '--fp-col-reason': w['涨停原因'] + 'px', // 涨停原因列宽
        '--fp-col-lhb': w['龙虎榜'] + 'px',       // 龙虎榜列宽
        '--fp-col-industry': w['行业'] + 'px',   // 行业列宽
        '--fp-col-limit-price': w['涨停价'] + 'px', // 涨停价列宽
        '--fp-col-gap': w['距涨停%'] + 'px',      // 距涨停列宽
        '--fp-col-dt-lb': w['连续跌停'] + 'px',  // 连续跌停列宽
        '--fp-col-zb-open': w['炸板次数'] + 'px', // 炸板次数列宽
        '--fp-pool-zt-width': FP_LAYOUT.POOL_WIDTHS.zt + 'px', // 涨停池表宽
        '--fp-pool-dt-width': FP_LAYOUT.POOL_WIDTHS.dt + 'px', // 跌停池表宽
        '--fp-pool-zb-width': FP_LAYOUT.POOL_WIDTHS.zb + 'px', // 炸板池表宽
        '--fp-cat-bar-width': FP_LAYOUT.CATEGORY.bar + 'px',   // 分类栏宽度
        '--fp-cat-name-width': FP_LAYOUT.CATEGORY.name + 'px', // 分类列宽
        '--fp-cat-num-width': FP_LAYOUT.CATEGORY.num + 'px'    // 分类数字列宽
    });

    /** 把唯一来源的常量注入 documentElement，style.css 只引用 var() */
    if (typeof document !== 'undefined' && document.documentElement && document.documentElement.style) {
        Object.keys(CSS_VARS).forEach(function (name) {
            document.documentElement.style.setProperty(name, CSS_VARS[name]);
        });
    }
})();
