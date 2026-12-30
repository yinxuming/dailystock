/**
 * 前端配置
 */
const CONFIG = {
    // 数据文件路径（TODO5.3：独立部署项目为唯一板块数据缓存源，本地调试与线上统一走其线上缓存）
    // - 默认：https://yinxuming.github.io/sector_analysis/data/（GitHub Pages 支持 CORS，可跨域请求）
    // - URL 参数 ?localData=1 强制使用本地 ./data/（用于测试本地刚采集的数据）
    dataPath: (function () {
        const params = new URLSearchParams(window.location.search);
        if (params.get('localData') === '1') {
            return './data/';
        }
        return 'https://yinxuming.github.io/sector_analysis/data/';
    })(),

    // 东方财富API代理配置（2026-12-30 对齐 dailystock 多代理配置）
    // 代理格式: 代理地址/proxy?target=encodeURIComponent(原始URL)
    // apiProxy 设为 null 则直连东方财富API（push2delay 有 CORS 头，可直接 fetch）
    // 主代理 + 备用多代理按顺序尝试，全部失败再直连兜底
    apiProxy: 'https://vercel-proxy-p.vercel.app',

    // 备用代理列表（主代理失败时按序切换，支持多个）
    apiProxyBackups: ['https://cdgfbtemospbwxlyyxib.supabase.co/functions/v1/fund-proxy'],

    // 兼容旧单值备用代理字段（新代码优先读 apiProxyBackups）
    apiProxyBackup: 'https://cdgfbtemospbwxlyyxib.supabase.co/functions/v1/fund-proxy',

    // 代理令牌（可选，非空时以 X-Proxy-Token 头发送）
    apiProxyToken: '',

    // 数据刷新阈值（毫秒）：页面从不可见到可见时，超过此间隔自动刷新
    refreshThreshold: 5 * 60 * 1000,  // 5分钟

    // 分时图自动刷新间隔（秒）：分时图可见时按此间隔自动刷新，0=不自动刷新
    intradayRefreshInterval: 30,

    // 分时数据前端缓存TTL（秒）：从东方财富API获取的数据缓存此时长，避免频繁请求
    // 2026-12-14 调整 60→300：分时数据为1分钟粒度，60s TTL 基本每次30s自动刷新都
    // 全量重拉（500+板块×240点），是代理被打挂出现 502 风暴的主要诱因；5分钟内的
    // 分时延迟可接受，需要实时数据用「获取完整分时」（该按钮会清缓存强制拉新）
    intradayCacheTTL: 300,

    // 默认配置
    defaults: {
        sectorType: 'concept',
        indicator: '今日',
        chartType: 'intraday',
        topN: 30
    },

    // 预设板块同步：源码仓库地址（owner/repo），用于生成 Issue 链接
    // 用户在前端勾选了非预设板块时，可一键生成 Issue 提议新增到定时任务预设板块
    // 权限控制：任何用户可提交 Issue，仅协作者可添加 sync-sectors 标签审批触发同步
    // TODO5.3：独立部署项目为配置管理入口，Issue 指向独立项目仓库（其自身有 sync 工作流）
    syncSectorsRepo: 'yinxuming/sector_analysis',
    // 颜色配置
    colors: {
        inflow: '#f85149',       // 红色-净流入
        inflowLight: '#ff7b72',
        outflow: '#3fb950',      // 绿色-净流出
        outflowLight: '#7ee787',
        neutral: '#8b949e',
        background: '#0d1117',
        cardBg: '#161b22',
        border: '#30363d',
        text: '#e6edf3',
        textMuted: '#8b949e'
    },
    // ECharts主题色
    echartsTheme: {
        color: ['#f85149', '#3fb950', '#58a6ff', '#d29922', '#bc8cff',
                '#ff7b72', '#7ee787', '#79c0ff', '#e3b341', '#d2a8ff']
    }
};
