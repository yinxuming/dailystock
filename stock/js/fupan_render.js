/**
 * 每日复盘渲染模块（FupanRenderer）
 *
 * 职责：四个子tab的DOM渲染（数据由FupanData提供，图表由FupanCharts提供）
 * - renderMarket  大盘：指数卡片（全A置顶/环比/点击分时）、市场概况环比、全市场成交额（末5日标值）、涨跌停与市场宽度趋势（hover数值）
 * - renderSectors 板块轮动：全部/行业/概念涨跌榜TOP50（关注板块筛选）、近10日轮动矩阵（涨跌双榜+可调数量+固定身份色）
 * - renderZT      涨跌停：统计卡、分板块池列表（同花顺模式分类栏）、连板梯队（两行chip/晋级率/未晋级置灰）、晋级率、情绪
 * - renderScore   评分预测：Top5卡片（雷达图）、阈值设置（前端重算）、全量评分表、近5日回测正确率、模型说明
 * - TODO15.3：涨跌停三池列表前置复选框列+批量工具栏（全选/批量加自选[分组选择/新建/拼音检索]/取消选择，
 *   弹窗与分组存储由WlGroup模块提供）
 *
 * 渲染约定：
 * - 板型徽章色：一字板(红最强)>T字(橙)>厂字(黄)>回封(蓝)>换手(灰蓝)>未判定(灰)
 * - 梯队角色色：龙头(金)>跟风(蓝)>首板(灰)>补涨候选(紫)
 * - 通用交互：.stock-table 表头点击排序（makeSortable）；勾选/下拉状态经 FupanData.getSetting/setSetting 持久化
 */
const FupanRenderer = (function () {

    // 板型徽章class映射
    const LIMIT_TYPE_CLASS = {
        '一字板': 'fp-type-yizi',
        'T字板': 'fp-type-t',
        '厂字板': 'fp-type-chang',
        '回封板': 'fp-type-huifeng',
        '换手板': 'fp-type-huanshou'
    };

    // 梯队角色class映射
    const ROLE_CLASS = {
        '龙头': 'fp-role-dragon',
        '跟风': 'fp-role-follower',
        '首板': 'fp-role-first',
        '补涨候选': 'fp-role-catchup'
    };

    // 评分维度中文标签（与后端scoring.py权重键一致；v2新增lhb龙虎榜维度）
    const SCORE_DIM_LABELS = {
        priceLevel: '股价',
        floatMV: '市值',
        ztActivity: '活跃',
        sectorEffect: '板块',
        sealQuality: '封板',
        boardType: '板型',
        position: '身位',
        sentiment: '情绪',
        lhb: '龙虎'
    };

    // ===== 涨跌停池：子行业 → 大板块归并（参照同花顺涨停池口径） =====
    // 东财涨跌停池的 industry 为细分子行业（如"饲料/养殖业/出版"），分类栏据此
    // 归并成大板块，减少碎片、对齐同花顺"多概念合并成一个板块"的展示方式。
    // 键=大板块名，值=匹配的子行业关键词（对 industry 做 includes 匹配，兼容"IT服务Ⅱ"等）。
    const INDUSTRY_TO_SECTOR = {
        '科技成长': ['半导体', '元件', '光电子', '电子', '通信设备', '通信服务', '软件开发', 'IT服务',
            '计算机', '互联网', '游戏', '传媒', '影视', '出版', '广告', '软件', '数据处理', '云计算', '人工智能'],
        '高端制造': ['专用设备', '通用设备', '自动化', '机器人', '工程机械', '仪器仪表', '轨交', '电机', '电源设备',
            '电网设备', '光伏设备', '风电设备', '电池', '新能源', '汽车零部', '汽车整车', '商用车', '摩托车',
            '汽车服务', '航天', '航空装备', '军工', '地面兵装', '航海装备', '船舶'],
        '大消费': ['食品加工', '白酒', '乳品', '调味发酵', '休闲食品', '软饮料', '食品', '一般零售', '专业连锁',
            '贸易', '电商', '旅游', '酒店餐饮', '免税', '医美', '服装', '纺织', '饰品', '文娱用品', '轻工',
            '造纸', '包装印刷', '小家电', '厨卫', '家电', '照明', '零售', '消费'],
        '医药生物': ['医药', '医疗', '生物制品', '化学制药', '中药', '原料药', '制药', '动物保健'],
        '农林牧渔': ['养殖', '饲料', '种植', '渔业', '林业', '农产品', '农业', '种业', '种子', '宠物', '畜禽'],
        '周期资源': ['化学制品', '化学原料', '化学纤维', '塑料', '橡胶', '农化', '油气', '石油', '炼化', '钢铁',
            '煤炭', '焦炭', '金属', '有色', '钢铁', '水泥', '玻璃', '建材', '材料', '化工', '资源', '采矿', '矿'],
        '金融地产': ['银行', '证券', '保险', '多元金融', '期货', '互联网金融', '房地产', '地产', '房产'],
        '公用环保': ['电力', '燃气', '环保', '水务', '公用', '环境', '供热', '水利'],
        '交通运输': ['航运', '港口', '铁路', '公路', '机场', '物流', '公交', '快递', '运输', '交通', '陆运'],
        '建筑工程': ['基础建设', '专业工程', '工程咨询', '工程', '建筑', '房屋建设', '装修', '园林', '地下管线']
    };
    // 大板块兜底名（未匹配到任何子行业关键词的个股归入）
    const SECTOR_DEFAULT = '其他';

    // TODO51：涨跌停池详情弹窗（分时预览/涨停原因），记录当前展示交易日用于按需取详情
    let ztDetailDate = null;
    let ztDetailBound = false;

    // ===== TODO36：分类粒度可调（粗=原10大板块 / 细=拆分"科技成长""高端制造"） =====
    // 痛点：粗粒度下 PCB（东财行业"元件"）与 AI应用（"软件开发/IT服务"）同归"科技成长"，
    //       涨停池分类栏看不出结构差异；细粒度按产业链拆分，但整体仍保持"适度细"（16类）。
    // 细粒度拆分定义：只列出被拆分的子类，其余大板块原样沿用（避免关键词重复维护两遍）
    const SECTOR_FINE_SPLIT = {
        // 科技成长 → 4 类
        '半导体与元件': ['半导体', '芯片', '集成电路', '存储器', '分立器件', '元件', 'PCB', '印制电路', '被动元件', '电子化学品'],
        '消费电子': ['消费电子', '光学光电子', '光电子', '电子终端', '显示器件', 'LED', '液晶', '面板', '电子'],
        '软件与AI': ['软件开发', 'IT服务', '计算机设备', '计算机', '互联网服务', '互联网电商', '互联网', '数据处理', '云计算', '人工智能', '大数据', '软件'],
        '通信': ['通信设备', '通信服务', '光通信', '光模块', '运营商'],
        '传媒游戏': ['游戏', '影视', '院线', '出版', '广告', '营销', '传媒', '数字媒体', '文化传媒', '电视', '广播', '动漫'],
        // 高端制造 → 3 类
        '新能源': ['电源设备', '电网设备', '光伏设备', '风电设备', '电池', '新能源', '储能', '充电桩', '逆变器'],
        '汽车': ['汽车零部', '汽车整车', '商用车', '摩托车', '汽车服务', '汽车'],
        '机械军工': ['专用设备', '通用设备', '自动化', '机器人', '工程机械', '仪器仪表', '轨交', '电机', '航天', '航空装备', '军工', '地面兵装', '航海装备', '船舶']
    };
    /**
     * 细粒度完整映射：8 个细分类在前 + 未拆分的 8 个大板块原样保留
     * 插入顺序即匹配优先级：细分类必须先于未拆分类，否则"消费电子"会被大消费的
     * 泛化词"消费"抢先匹配；细分类内部"半导体与元件"（含"电子化学品"专有关键词）
     * 先于含泛化词"电子"的"消费电子"
     */
    const SECTOR_FINE = (function () {
        const fine = {};
        Object.assign(fine, SECTOR_FINE_SPLIT);
        for (const [sector, keys] of Object.entries(INDUSTRY_TO_SECTOR)) {
            if (sector === '科技成长' || sector === '高端制造') continue; // 被细粒度子类替代
            fine[sector] = keys;
        }
        return fine;
    })();
    /** 粒度档位（TODO51：ths=同花顺概念【首选默认】 / reason=涨停原因 / fine=细行业 / coarse=粗行业） */
    const SECTOR_GRANULARITY = ['ths', 'reason', 'fine', 'coarse'];
    /** 粒度持久化 key（TODO36：用户选择后记忆，下次进入自动恢复） */
    const SECTOR_GRAN_KEY = 'fupan_zt_sector_gran';
    /** 默认粒度：同花顺概念（TODO51.2.1：放到首选默认位置） */
    const DEFAULT_SECTOR_GRAN = 'ths';

    /**
     * 当前分类粒度（持久化，非法值回落默认）
     * @returns {string} 'coarse' | 'fine'
     */
    function sectorGranularity() {
        const v = FupanData.getSetting(SECTOR_GRAN_KEY, DEFAULT_SECTOR_GRAN);
        return SECTOR_GRANULARITY.includes(v) ? v : DEFAULT_SECTOR_GRAN;
    }

    // ===== 通用小工具 =====

    /**
     * HTML转义（防XSS，板块名/股票名等外部数据）
     * @param {*} v 任意值
     * @returns {string} 转义后文本
     */
    function esc(v) {
        return String(v === null || v === undefined ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /**
     * 生成股票名称超链接（跳转同花顺个股页）
     * @param {string} code 股票代码（如 300010）
     * @param {string} name 股票名称
     * @returns {string} 链接HTML
     */
    function stockLink(code, name) {
        const c = String(code || '');
        if (!c) return esc(name);
        return `<a class="fp-stock-link" href="https://stockpage.10jqka.com.cn/${esc(c)}/" target="_blank" rel="noopener">${esc(name)}</a>`;
    }

    /**
     * 子行业 → 大板块归并（涨停池分类栏口径，参照同花顺涨停池）
     * TODO36：granularity='fine' 走细粒度映射（科技成长/高端制造已拆分），
     *        不传则取用户持久化的粒度档位
     * @param {string} industry 东财细分子行业名（如"饲料"）
     * @param {string} [granularity] 'coarse' | 'fine'（缺省读持久化设置）
     * @returns {string} 大板块名（未匹配到任一关键词归入"其他"）
     */
    function bigSectorOf(industry, granularity) {
        const ind = String(industry || '').trim();
        if (!ind) return SECTOR_DEFAULT;
        const gran = SECTOR_GRANULARITY.includes(granularity) ? granularity : sectorGranularity();
        const map = gran === 'fine' ? SECTOR_FINE : INDUSTRY_TO_SECTOR;
        for (const [sector, keys] of Object.entries(map)) {
            for (const k of keys) {
                if (ind.includes(k)) return sector;
            }
        }
        return SECTOR_DEFAULT;
    }

    // ===== 龙虎榜展示（TODO13.1） =====

    // 砸盘席位关键词（TODO24.3席位特征标签展示用；评分减分逻辑在FupanScoring.DUMP_SEAT_KEYWORDS）
    const DUMP_SEAT_HINT = ['上塘路', '国新北京', '佛山', '紫阳东路'];

    /**
     * 涨停池表格龙虎榜列单元格（净买额亿元，红涨绿跌，未上榜显示--）
     * TODO24.3：净买额加超链接跳转东财个股龙虎榜详情页
     * @param {Object|null} lhb 涨停股lhb字段
     * @param {string} [code] 股票代码（生成东财龙虎榜页链接）
     * @returns {string} td内容HTML
     */
    function lhbCell(lhb, code) {
        if (!lhb || !lhb.onList) return '<span class="fp-lhb-off">--</span>';
        const net = lhb.netBuy || 0;
        const txt = `${net >= 0 ? '+' : ''}${FupanData.formatYi(net)}`;
        const cls = net >= 0 ? 'change-up' : 'change-down';
        const title = `净买额占总成交比 ${(lhb.netBuyRatio ?? 0).toFixed(2)}%，点击查看东财龙虎榜详情`;
        if (code) {
            return `<a class="${cls}" title="${title}" target="_blank" rel="noopener" `
                + `href="https://data.eastmoney.com/stock/lhb/${esc(code)}.html">${txt}</a>`;
        }
        return `<span class="${cls}" title="净买额占总成交比 ${(lhb.netBuyRatio ?? 0).toFixed(2)}%">${txt}</span>`;
    }

    /**
     * Top5卡片龙虎榜信息行（净买+占成交比+席位画像标签+东财解读）
     * TODO24.3：净买金额加超链接跳转东财个股龙虎榜详情页
     * @param {Object|null} lhb 涨停股lhb字段
     * @param {string} [code] 股票代码（生成东财龙虎榜页链接）
     * @returns {string} 信息行HTML（未上榜返回空串）
     */
    function top5LhbHtml(lhb, code) {
        if (!lhb || !lhb.onList) return '';
        const net = lhb.netBuy || 0;
        const st = lhb.style || {};
        // 席位画像标签（评分加减依据可视化；TODO24.3砸盘席位标签）
        const tags = [];
        if ((st.instNet || 0) > 0) tags.push('机构净买');
        if ((st.instNet || 0) < 0) tags.push('机构净卖');
        if ((st.patternNet || 0) > 0) tags.push('格局席位');
        if ((st.retailBuyRatio || 0) >= 0.4) tags.push('散户接盘');
        (lhb.seats || []).forEach(seat => {
            if (seat && seat.buy && DUMP_SEAT_HINT.some(hint => String(seat.name || '').includes(hint))) {
                tags.push('砸盘席位买入');
            }
        });
        const tagHtml = tags.length
            ? `<span class="fp-lhb-style">${tags.join(' · ')}</span>` : '';
        const interp = lhb.interp
            ? `<span class="fp-lhb-interp" title="${esc(lhb.reason || '')}">${esc(lhb.interp)}</span>` : '';
        const netTxt = `净买 ${FupanData.formatYi(net)}亿`;
        const netHtml = code
            ? `<a class="${net >= 0 ? 'change-up' : 'change-down'}" target="_blank" rel="noopener" title="点击查看东财龙虎榜详情" href="https://data.eastmoney.com/stock/lhb/${esc(code)}.html">${netTxt}</a>`
            : `<span class="${net >= 0 ? 'change-up' : 'change-down'}">${netTxt}</span>`;
        return `
                <div class="fp-top5-lhb">
                    <span class="fp-lhb-badge">龙虎榜</span>
                    ${netHtml}
                    <span class="fp-lhb-ratio">占成交 ${(lhb.netBuyRatio ?? 0).toFixed(1)}%</span>
                    ${tagHtml}${interp}
                </div>`;
    }

    /**
     * 个股 → 大板块归并（涨停池条目分类用）
     * @param {Object} s 池条目（含 industry 字段）
     * @param {string} [granularity] 'coarse' | 'fine'（缺省读持久化设置）
     * @returns {string} 大板块名
     */
    function stockSector(s, granularity) {
        return bigSectorOf(s && s.industry, granularity);
    }

    /**
     * TODO51.2：按指定粒度取股票所属分类（可能多个：同花顺概念/涨停原因+拆分）
     * @param {Object} s 池条目
     * @param {string} granularity ths/reason/fine/coarse
     * @returns {string[]} 分类名数组（无数据回落行业分类）
     */
    function stockCats(s, granularity) {
        if (!s) return [SECTOR_DEFAULT];
        if (granularity === 'ths') {
            const arr = Array.isArray(s.thsConcepts) ? s.thsConcepts.filter(Boolean) : [];
            if (arr.length) return arr;
        }
        if (granularity === 'reason') {
            const arr = String(s.reasonType || '').split('+').map(x => x.trim()).filter(Boolean);
            if (arr.length) return arr;
        }
        return [stockSector(s, granularity === 'coarse' ? 'coarse' : 'fine')];
    }

    /**
     * 生成涨跌幅单元格HTML（红涨绿跌 + 空值占位）
     * @param {number} v 涨跌幅
     * @param {boolean} withPercent 是否带%后缀
     * @returns {string} td内容HTML
     */
    function changeTd(v, withPercent) {
        const cls = FupanData.changeClass(v);
        const txt = FupanData.formatChange(v) + (withPercent ? '%' : '');
        return `<td class="${cls}">${txt}</td>`;
    }

    /**
     * 生成板型徽章HTML
     * @param {string} limitType 板型
     * @returns {string} span HTML
     */
    function typeBadge(limitType) {
        if (!limitType) return '<span class="fp-type-badge fp-type-unknown">--</span>';
        const cls = LIMIT_TYPE_CLASS[limitType] || 'fp-type-unknown';
        return `<span class="fp-type-badge ${cls}" title="涨停板类型：${esc(limitType)}">${esc(limitType)}</span>`;
    }

    /**
     * 生成角色徽章HTML（梯队用）
     * @param {string} role 角色
     * @returns {string} span HTML
     */
    function roleBadge(role) {
        if (!role) return '';
        const cls = ROLE_CLASS[role] || '';
        return `<span class="fp-role-badge ${cls}">${esc(role)}</span>`;
    }

    /**
     * 生成统计卡片HTML
     * @param {string} label 标签
     * @param {string} value 值
     * @param {string} [extraCls] 附加class（颜色）
     * @param {string} [deltaHtml] 环比行HTML（较上一交易日，由deltaLine生成）
     * @returns {string} div HTML
     */
    function statCard(label, value, extraCls, deltaHtml) {
        return `<div class="fp-stat-card"><span class="fp-stat-label">${esc(label)}</span><span class="fp-stat-value ${extraCls || ''}">${value}</span>${deltaHtml || ''}</div>`;
    }

    /**
     * 生成环比增量行HTML（较上一交易日，红增绿减；任一侧无数据返回空串）
     * @param {number} cur 当前值
     * @param {number} prev 上一交易日值
     * @param {string} [unit] 单位后缀（'%'/'亿'等，默认无）
     * @param {number} [digits] 小数位（默认0）
     * @returns {string} span HTML
     */
    function deltaLine(cur, prev, unit, digits) {
        if (cur === null || cur === undefined || prev === null || prev === undefined
            || isNaN(cur) || isNaN(prev)) return '';
        const d = cur - prev;
        const cls = FupanData.changeClass(d);
        const txt = (d > 0 ? '+' : '') + d.toFixed(digits === undefined ? 0 : digits) + (unit || '');
        return `<span class="fp-delta ${cls}">较昨日 ${txt}</span>`;
    }

    /**
     * 生成区块容器HTML
     * @param {string} title 标题
     * @param {string} bodyHtml 内容HTML
     * @returns {string} section HTML
     */
    function section(title, bodyHtml) {
        return `<section class="fp-section"><h3 class="fp-section-title">${esc(title)}</h3>${bodyHtml}</section>`;
    }

    // ===== 通用表格排序（TODO5.6.1：所有列表支持点击表头排序） =====

    /**
     * 为表格绑定表头点击排序（幂等）
     * 规则：数值列（td[data-v]或可解析数字文本）按数值排序，否则按文本localeCompare；
     *      点击同列循环 降序→升序→还原，表头显示▼/▲指示；无效值(--等)始终排末尾
     * @param {HTMLElement} tableEl .stock-table 表格元素
     */
    function makeSortable(tableEl) {
        if (!tableEl || tableEl.dataset.sortableBound || tableEl.dataset.noSort) return;
        tableEl.dataset.sortableBound = '1';
        const thead = tableEl.querySelector('thead');
        const tbody = tableEl.querySelector('tbody');
        if (!thead || !tbody) return;
        const ths = Array.from(thead.querySelectorAll('th'));

        /**
         * 提取单元格排序值
         * @param {HTMLElement} tr 行元素
         * @param {number} idx 列序号
         * @returns {{num:number}|{text:string}|{missing:true}} 数值/文本/缺失
         */
        function cellInfo(tr, idx) {
            const td = tr.children[idx];
            if (!td) return { missing: true };
            const raw = (td.dataset.v !== undefined ? td.dataset.v : td.textContent).trim();
            if (raw === '' || raw === '--') return { missing: true };
            const m = raw.replace(/[,\s]/g, '').match(/^-?\d+(\.\d+)?$/);
            return m ? { num: parseFloat(m[0]) } : { text: raw };
        }

        ths.forEach((th, idx) => {
            th.classList.add('th-sortable');
            th.title = (th.title ? th.title + '\n' : '') + '点击排序';
            th.addEventListener('click', () => {
                const prev = th.dataset.sortDir;         // undefined/'desc'/'asc'
                const dir = !prev ? 'desc' : (prev === 'desc' ? 'asc' : null);
                ths.forEach(t => { delete t.dataset.sortDir; t.classList.remove('th-asc', 'th-desc'); });
                if (!tbody.children.length) return;
                // 首次点击时保存原始行序（还原用）
                if (!tbody.__origRows) tbody.__origRows = Array.from(tbody.children);
                if (dir) {
                    th.dataset.sortDir = dir;
                    th.classList.add(dir === 'desc' ? 'th-desc' : 'th-asc');
                    const infos = Array.from(tbody.children).map(tr => ({ tr, v: cellInfo(tr, idx) }));
                    const anyNum = infos.some(x => x.v.num !== undefined);
                    const numeric = anyNum && infos.every(x => x.v.num !== undefined || x.v.missing);
                    infos.sort((a, b) => {
                        // 缺失值（--/空）固定排末尾
                        if (a.v.missing !== b.v.missing) return a.v.missing ? 1 : -1;
                        let cmp;
                        if (numeric) cmp = a.v.num - b.v.num;
                        else cmp = String(a.v.text || '').localeCompare(String(b.v.text || ''), 'zh-CN');
                        return dir === 'desc' ? -cmp : cmp;
                    });
                    infos.forEach(x => tbody.appendChild(x.tr));
                } else {
                    // 第三次点击：还原原始顺序
                    (tbody.__origRows || []).forEach(r => tbody.appendChild(r));
                }
            });
        });
    }

    /**
     * 为容器内全部.stock-table绑定排序（渲染完列表后统一调用）
     * @param {HTMLElement} root 容器
     */
    function bindSortTables(root) {
        (root || document).querySelectorAll('table.stock-table').forEach(makeSortable);
    }

    /**
     * 生成复选框HTML（状态持久化由调用方绑定change事件）
     * @param {string} key data属性名（data-fp-xxx）
     * @param {boolean} checked 是否勾选
     * @param {string} label 文案
     * @returns {string} label HTML
     */
    function checkHtml(key, checked, label) {
        return `<label class="fp-check"><input type="checkbox" ${key}${checked ? ' checked' : ''}> ${esc(label)}</label>`;
    }

    // ===== 子tab1：大盘 =====

    /**
     * 渲染大盘tab
     * 主流程：取上一交易日数据（环比用）→ 指数卡片（全A置顶+可点击分时+成交额环比）
     *        → 市场概况（各指标较昨日增减）→ 全市场成交额柱状图（近5日标值）
     *        → 涨停/跌停与涨跌家数趋势（hover显示具体值）
     * @param {HTMLElement} container 容器
     * @param {Object} day 单日复盘数据
     * @param {string} dateStr 当前日期
     */
    async function renderMarket(container, day, dateStr) {
        const m = day.market || {};
        const act = m.activity || {};
        const allA = m.allA || {};
        const fmt = FupanData.formatAmount;

        // 0. 上一交易日数据（环比对比用；最早一日/数据缺失时不显示环比）
        let prevDay = null;
        try {
            const dates = await FupanData.getRecentDates(dateStr, 2);
            if (dates.length === 2) prevDay = await FupanData.getDay(dates[0]);
        } catch (e) { /* 首日无前日数据，环比隐藏 */ }
        const prevMarket = (prevDay && prevDay.market) || {};
        const prevAct = prevMarket.activity || {};
        const prevAllA = prevMarket.allA || {};

        // 1. 指数卡片行：中证全A置顶，全部可点击跳转东财分时页
        // 每个指数都显示较上一交易日的成交额差额（amount字段单位=元，换算成亿，红涨绿跌）
        const indices = (m.indices || []).slice()
            .sort((a, b) => (b.code === '000985') - (a.code === '000985'));
        const prevIndices = (prevMarket.indices || []);
        let indicesHtml = '<div class="fp-index-row">';
        indices.forEach(idx => {
            const cls = FupanData.changeClass(idx.change);
            const prevIdx = prevIndices.find(i => i.code === idx.code) || {};
            let amountDelta = '';
            if (idx.amount != null && prevIdx.amount != null) {
                // 元 -> 亿（÷1e8）后再算差额，避免负值单位错乱（如 -98781404974.0亿）
                amountDelta = deltaLine(idx.amount / 1e8, prevIdx.amount / 1e8, '亿', 2);
            }
            indicesHtml += `
                <div class="fp-index-card" data-fp-index="${esc(idx.code)}" title="点击查看分时行情" role="button">
                    <div class="fp-index-name">${esc(idx.name)}</div>
                    <div class="fp-index-close">${idx.close !== null && idx.close !== undefined ? idx.close.toFixed(2) : '--'}</div>
                    <div class="fp-index-change ${cls}">${FupanData.formatChange(idx.change)}%</div>
                    <div class="fp-index-amount">成交 ${fmt(idx.amount)}</div>
                    ${amountDelta}
                </div>`;
        });
        indicesHtml += '</div>';

        // 2. 市场概况卡（各指标带较昨日增减，红涨绿跌）
        const overviewHtml = `
            <div class="fp-stat-grid">
                ${statCard('上涨家数', act.upCount ?? '--', 'change-up', deltaLine(act.upCount, prevAct.upCount))}
                ${statCard('下跌家数', act.downCount ?? '--', 'change-down', deltaLine(act.downCount, prevAct.downCount))}
                ${statCard('平盘', act.flatCount ?? '--', '', deltaLine(act.flatCount, prevAct.flatCount))}
                ${statCard('涨停(真实)', `${act.limitUp ?? '--'} (${act.realLimitUp ?? '--'})`, 'change-up', deltaLine(act.limitUp, prevAct.limitUp))}
                ${statCard('跌停(真实)', `${act.limitDown ?? '--'} (${act.realLimitDown ?? '--'})`, 'change-down', deltaLine(act.limitDown, prevAct.limitDown))}
                ${statCard('停牌', act.suspend ?? '--', '', deltaLine(act.suspend, prevAct.suspend))}
                ${statCard('全A中位数涨幅', FupanData.formatChange(allA.medianChange) + '%', FupanData.changeClass(allA.medianChange), deltaLine(allA.medianChange, prevAllA.medianChange, '%', 2))}
                ${statCard('全A平均涨幅', FupanData.formatChange(allA.avgChange) + '%', FupanData.changeClass(allA.avgChange), deltaLine(allA.avgChange, prevAllA.avgChange, '%', 2))}
            </div>`;

        // 3. 趋势图（近20日）：成交额为全市场口径（沪+深+北证），数值单位亿（不显示单位，2位小数）
        const amountTrend = await FupanData.getTrend(dateStr, 20, 'totalAmount');
        const ztTrend = await FupanData.getTrend(dateStr, 20, 'ztCount');
        const dtTrend = await FupanData.getTrend(dateStr, 20, 'dtCount');
        const upTrend = await FupanData.getTrend(dateStr, 20, 'upCount');
        const downTrend = await FupanData.getTrend(dateStr, 20, 'downCount');

        const amountChart = FupanCharts.barChart({
            labels: amountTrend.labels,
            values: amountTrend.values,
            height: 180,
            color: '#3b82f6',
            valueFormat: v => (v / 1e8).toFixed(2),
            axisFormat: v => (v / 1e8).toFixed(0),
            valueLabels: 5
        });
        const sentimentChart = FupanCharts.lineChart({
            labels: ztTrend.labels,
            series: [
                { name: '涨停家数', values: ztTrend.values, color: '#ef4444' },
                { name: '跌停家数', values: dtTrend.values, color: '#22c55e' }
            ],
            height: 180,
            combinedHover: true
        });
        const breadthChart = FupanCharts.lineChart({
            labels: upTrend.labels,
            series: [
                { name: '上涨家数', values: upTrend.values, color: '#ef4444' },
                { name: '下跌家数', values: downTrend.values, color: '#22c55e' }
            ],
            height: 180,
            combinedHover: true
        });

        container.innerHTML = `
            ${section('指数表现', indicesHtml)}
            ${section('市场概况', overviewHtml)}
            <div class="fp-chart-row">
                <div class="fp-chart-box"><h4 class="fp-chart-title">全市场成交额（近20日，含北证，单位亿）</h4></div>
                <div class="fp-chart-box"><h4 class="fp-chart-title">涨停/跌停家数（近20日）</h4></div>
            </div>
            ${section('市场宽度：涨跌家数（近20日）', '<div class="fp-chart-box"></div>')}`;

        // 图表插入对应容器
        const boxes = container.querySelectorAll('.fp-chart-box');
        boxes[0].appendChild(amountChart);
        boxes[1].appendChild(sentimentChart);
        boxes[2].appendChild(breadthChart);

        // 指数卡片点击跳转东财分时页
        container.querySelectorAll('[data-fp-index]').forEach(card => {
            card.addEventListener('click', () => {
                window.open('https://quote.eastmoney.com/zs' + card.dataset.fpIndex + '.html', '_blank');
            });
        });
    }

    // ===== 子tab2：板块轮动 =====

    // 板块视图与筛选的持久化key
    const BOARD_VIEW_KEY = 'fupan_board_view';          // 全部/行业/概念
    const BOARD_FOCUS_KEY = 'fupan_sectors_focus_only'; // 仅显示关注板块
    const MATRIX_COUNT_KEY = 'fupan_matrix_count';      // 矩阵每列涨跌榜板块数
    const MATRIX_PERIOD_KEY = 'fupan_matrix_period';    // 矩阵周期交易日数（TODO26.1 默认20，可调）
    const MATRIX_FOCUS_KEY = 'fupan_matrix_focus_only'; // 矩阵仅显示关注板块
    const BOARD_TOP_N = 50;                             // 涨跌榜条数上限

    /**
     * 渲染板块轮动tab
     * 主流程：当日板块涨跌榜（全部/行业/概念，默认全部；关注板块筛选）→ 近N日轮动矩阵（涨跌双榜、数量可调、周期可调、关注筛选、固定身份色、日期降序）
     * TODO26.1：默认近20日（原10日），周期天数持久化可调（3~40），日期降序（最新在左）
     * @param {HTMLElement} container 容器
     * @param {Object} day 单日复盘数据
     * @param {string} dateStr 当前日期
     */
    function renderSectors(container, day, dateStr) {
        const sectors = day.sectors || {};

        // 工具栏状态（持久化：视图默认"全部"，关注筛选默认不勾选；TODO26.1 周期默认20日）
        const view = FupanData.getSetting(BOARD_VIEW_KEY, 'all');
        const focusOnly = FupanData.getSetting(BOARD_FOCUS_KEY, false);
        const mCount = clampMatrixCount(FupanData.getSetting(MATRIX_COUNT_KEY, 5));
        const mPeriod = clampMatrixPeriod(FupanData.getSetting(MATRIX_PERIOD_KEY, 20));
        const mFocus = FupanData.getSetting(MATRIX_FOCUS_KEY, false);

        const boardHtml = `
            <div class="fp-board-toolbar">
                <div class="fp-board-switch">
                    <button class="sub-tab${view === 'all' ? ' active' : ''}" data-fp-board="all" title="行业+概念合并排序">全部</button>
                    <button class="sub-tab${view === 'industry' ? ' active' : ''}" data-fp-board="industry">行业</button>
                    <button class="sub-tab${view === 'concept' ? ' active' : ''}" data-fp-board="concept">概念</button>
                </div>
                ${checkHtml('data-fp-focus-only', focusOnly, '仅显示关注板块')}
            </div>
            <div class="fp-board-panels" id="fpBoardPanels"></div>`;

        const matrixHtml = `
            <div class="fp-board-toolbar">
                <label class="fp-check">周期天数
                    <input type="number" class="fp-matrix-period" data-fp-matrix-period min="3" max="40" step="1" value="${mPeriod}"> 个交易日（日期降序，最新在左）
                </label>
                <label class="fp-check">每列显示
                    <input type="number" class="fp-matrix-n" data-fp-matrix-n min="3" max="10" step="1" value="${mCount}"> 个板块（涨/跌各）
                </label>
                ${checkHtml('data-fp-matrix-focus', mFocus, '仅显示关注板块')}
            </div>
            <div class="fp-rot-wrap" id="fpMatrixWrap">
                <div class="loading"><div class="loading-spinner"></div><span class="loading-text">正在加载近${mPeriod}日板块数据...</span></div>
            </div>`;

        container.innerHTML = `
            ${section('当日板块涨跌榜', boardHtml)}
            ${section(`近${mPeriod}日行业轮动矩阵`, matrixHtml)}`;

        const panelEl = document.getElementById('fpBoardPanels');
        const matrixWrap = document.getElementById('fpMatrixWrap');

        // 榜单渲染（关注筛选变化时整建）
        const rebuildBoards = () => {
            renderBoardPanels(panelEl, sectors,
                FupanData.getSetting(BOARD_VIEW_KEY, 'all'),
                FupanData.getSetting(BOARD_FOCUS_KEY, false));
            bindSortTables(panelEl);
        };
        rebuildBoards();

        // 视图切换（持久化）
        container.querySelectorAll('[data-fp-board]').forEach(btn => {
            btn.addEventListener('click', () => {
                FupanData.setSetting(BOARD_VIEW_KEY, btn.dataset.fpBoard);
                container.querySelectorAll('[data-fp-board]').forEach(b => b.classList.toggle('active', b === btn));
                panelEl.querySelectorAll('[data-fp-board-panel]').forEach(p => {
                    p.style.display = p.dataset.fpBoardPanel === btn.dataset.fpBoard ? '' : 'none';
                });
            });
        });

        // 关注板块筛选（持久化，重建榜单）
        const focusCb = container.querySelector('[data-fp-focus-only]');
        if (focusCb) focusCb.addEventListener('change', () => {
            FupanData.setSetting(BOARD_FOCUS_KEY, focusCb.checked);
            rebuildBoards();
            // 保持当前视图面板可见
            const cur = FupanData.getSetting(BOARD_VIEW_KEY, 'all');
            panelEl.querySelectorAll('[data-fp-board-panel]').forEach(p => {
                p.style.display = p.dataset.fpBoardPanel === cur ? '' : 'none';
            });
        });

        // 矩阵（TODO26.1：可配置周期天数，日期降序=最新在左）
        const rebuildMatrix = async () => {
            const n = clampMatrixCount(FupanData.getSetting(MATRIX_COUNT_KEY, 5));
            const p = clampMatrixPeriod(FupanData.getSetting(MATRIX_PERIOD_KEY, 20));
            const mFocusNow = FupanData.getSetting(MATRIX_FOCUS_KEY, false);
            try {
                const datesAsc = await FupanData.getRecentDates(dateStr, p);
                // TODO26.1：日期降序（最新在左），daysData 数组同步反转
                const dates = datesAsc.slice().reverse();
                const daysAsc = await Promise.all(datesAsc.map(async d => {
                    try { return await FupanData.getDay(d); }
                    catch (e) { return null; }
                }));
                const daysData = daysAsc.slice().reverse();
                buildMatrix(matrixWrap, dates, daysData, n, mFocusNow);
            } catch (e) {
                matrixWrap.innerHTML = `<div class="error"><span>矩阵加载失败: ${esc(e.message)}</span></div>`;
            }
        };
        rebuildMatrix();

        // 矩阵周期天数调整（TODO26.1 持久化，重建矩阵）
        const pInput = container.querySelector('[data-fp-matrix-period]');
        if (pInput) pInput.addEventListener('change', () => {
            const p = clampMatrixPeriod(pInput.value);
            pInput.value = p;
            FupanData.setSetting(MATRIX_PERIOD_KEY, p);
            // 标题中的"近X日"同步更新
            const sec = container.querySelector('h3.fp-section-title');
            if (sec && sec.textContent.includes('日行业轮动矩阵')) {
                sec.textContent = `近${p}日行业轮动矩阵`;
            }
            rebuildMatrix();
        });
        // 矩阵板块数调整（持久化，重建矩阵）
        const nInput = container.querySelector('[data-fp-matrix-n]');
        if (nInput) nInput.addEventListener('change', () => {
            const n = clampMatrixCount(nInput.value);
            nInput.value = n;
            FupanData.setSetting(MATRIX_COUNT_KEY, n);
            rebuildMatrix();
        });
        // 矩阵关注筛选（持久化，重建矩阵）
        const mFocusCb = container.querySelector('[data-fp-matrix-focus]');
        if (mFocusCb) mFocusCb.addEventListener('change', () => {
            FupanData.setSetting(MATRIX_FOCUS_KEY, mFocusCb.checked);
            rebuildMatrix();
        });
    }

    /**
     * 矩阵板块数钳制（3~10，默认5）
     */
    function clampMatrixCount(v) {
        const n = Math.round(Number(v));
        if (isNaN(n)) return 5;
        return Math.max(3, Math.min(10, n));
    }

    /**
     * 矩阵周期天数钳制（TODO26.1：3~40，默认20；原硬编码10日）
     * @param {*} v 输入值
     * @returns {number}
     */
    function clampMatrixPeriod(v) {
        const p = Math.round(Number(v));
        if (isNaN(p)) return 20;
        return Math.max(3, Math.min(40, p));
    }

    /**
     * 关注板块名称集合（原始名集合；selectedSectors_all 中行业"_行"后缀归一为原始名）
     * @param {string} type 'industry'/'concept'/'all'（all=三类合并）
     * @returns {Set<string>} 原始板块名集合
     */
    function watchedNameSet(type) {
        const set = new Set();
        const absorb = arr => (arr || []).forEach(n => set.add(String(n).replace(/_行$/, '')));
        if (type === 'industry' || type === 'all') absorb(FupanData.getWatchedSectors('industry'));
        if (type === 'concept' || type === 'all') absorb(FupanData.getWatchedSectors('concept'));
        if (type === 'all') absorb(FupanData.getWatchedSectors('all'));
        return set;
    }

    /**
     * 组装某视图的板块涨跌榜数据（行携带type用于关注匹配）
     * 全部视图 = 行业+概念合并按涨跌幅排序；同名时行业显示名加"_行"后缀（仅显示，匹配仍用原名）
     * @param {Object} sectors day.sectors
     * @param {string} view all/industry/concept
     * @returns {{up: Array, down: Array}}
     */
    function boardsForView(sectors, view) {
        const pick = (board, list) => (((sectors[board] || {})[list]) || [])
            .map(r => Object.assign({ type: board }, r));
        if (view === 'industry') return { up: pick('industry', 'topUp'), down: pick('industry', 'topDown') };
        if (view === 'concept') return { up: pick('concept', 'topUp'), down: pick('concept', 'topDown') };
        // 全部：合并排序（跌幅榜由低到高）
        const indUp = pick('industry', 'topUp'), indDown = pick('industry', 'topDown');
        const conUp = pick('concept', 'topUp'), conDown = pick('concept', 'topDown');
        // 显示名加"_行"后缀（行业与概念同名时，便于区分）
        const conNames = new Set(conUp.concat(conDown).map(r => r.name));
        indUp.concat(indDown).forEach(r => { r.displayName = conNames.has(r.name) ? r.name + '_行' : r.name; });
        const up = indUp.concat(conUp).sort((a, b) => (b.change ?? -999) - (a.change ?? -999));
        const down = indDown.concat(conDown).sort((a, b) => (a.change ?? 999) - (b.change ?? 999));
        return { up, down };
    }

    /**
     * 按关注板块过滤榜单行
     * @param {Array} rows 榜单行（含type/name）
     * @param {string} view 当前视图
     * @returns {Array} 过滤后行
     */
    function filterWatched(rows, view) {
        const ind = watchedNameSet('industry');
        const con = watchedNameSet('concept');
        const all = watchedNameSet('all');
        return rows.filter(r => {
            if (r.type === 'industry') return ind.has(r.name) || all.has(r.name);
            return con.has(r.name) || all.has(r.name);
        });
    }

    /**
     * 渲染板块榜单面板（全部/行业/概念三面板，涨跌双榜TOP50）
     * @param {HTMLElement} panelEl 面板容器
     * @param {Object} sectors sectors数据
     * @param {string} view 当前视图 all/industry/concept
     * @param {boolean} focusOnly 是否仅显示关注板块
     */
    function renderBoardPanels(panelEl, sectors, view, focusOnly) {
        panelEl.innerHTML = '';
        ['all', 'industry', 'concept'].forEach(board => {
            const data = boardsForView(sectors, board);
            const upRows = focusOnly ? filterWatched(data.up, board) : data.up;
            const downRows = focusOnly ? filterWatched(data.down, board) : data.down;
            const emptyHint = focusOnly && !watchedNameSet('all').size;
            // 未勾选仅看关注板块时，榜内已关注板块名称蓝色高亮（TODO15.2）
            const upHtml = emptyHint ? FOCUS_EMPTY_HINT : boardTable(upRows, true, !focusOnly);
            const downHtml = emptyHint ? FOCUS_EMPTY_HINT : boardTable(downRows, false, !focusOnly);
            const upTitle = focusOnly ? `涨幅榜（关注 ${upRows.length}）` : `涨幅榜 TOP50`;
            const downTitle = focusOnly ? `跌幅榜（关注 ${downRows.length}）` : `跌幅榜 TOP50`;
            const panel = document.createElement('div');
            panel.className = 'fp-board-panel';
            panel.dataset.fpBoardPanel = board;
            panel.style.display = board === view ? '' : 'none';
            panel.innerHTML = `
                <div class="fp-board-cols">
                    <div><h4 class="fp-chart-title change-up">${upTitle}</h4>${upHtml}</div>
                    <div><h4 class="fp-chart-title change-down">${downTitle}</h4>${downHtml}</div>
                </div>`;
            panelEl.appendChild(panel);
        });
    }

    // 关注板块为空时的提示文案
    const FOCUS_EMPTY_HINT = '<div class="fp-empty">暂未配置关注板块（板块资金菜单 → 关注板块管理 勾选）</div>';

    /**
     * 生成板块榜单表格HTML（TOP50，数值格带data-v支持表头排序）
     * @param {Array} list 板块数组（行含type: industry/concept）
     * @param {boolean} isUp 涨幅榜true/跌幅榜false
     * @param {boolean} [highlightWatched] 未勾选仅看关注板块时true：已关注板块名称蓝色高亮（TODO15.2）
     * @returns {string} table HTML
     */
    function boardTable(list, isUp, highlightWatched = false) {
        if (!list || !list.length) return '<div class="fp-empty">暂无数据</div>';
        // 关注名称集合（行业/概念/全部各自匹配，同filterWatched口径）
        const indW = watchedNameSet('industry');
        const conW = watchedNameSet('concept');
        const allW = watchedNameSet('all');
        const rows = list.slice(0, BOARD_TOP_N).map(s => {
            const inflow = s.mainNetInflow;
            const isWatched = highlightWatched
                && (s.type === 'industry' ? (indW.has(s.name) || allW.has(s.name)) : (conW.has(s.name) || allW.has(s.name)));
            return `
            <tr>
                <td class="fp-sec-name${isWatched ? ' fp-sec-watched' : ''}" title="${esc(s.name)}${isWatched ? '（已关注板块）' : ''}">${esc(s.displayName || s.name)}</td>
                <td class="${FupanData.changeClass(s.change)}" data-v="${s.change ?? ''}">${FupanData.formatChange(s.change)}%</td>
                <td data-v="${s.upCount ?? ''}">${s.upCount ?? '--'}</td>
                <td data-v="${s.downCount ?? ''}">${s.downCount ?? '--'}</td>
                <td>${esc(s.leadStock || '--')}</td>
                <td class="${FupanData.changeClass(s.leadChange)}" data-v="${s.leadChange ?? ''}">${FupanData.formatChange(s.leadChange)}%</td>
                <td class="${(inflow || 0) >= 0 ? 'change-up' : 'change-down'}" data-v="${inflow ?? ''}">${FupanData.formatYi(inflow)}</td>
            </tr>`;
        }).join('');
        return `
            <div class="table-wrapper">
                <table class="stock-table fp-board-table">
                    <thead><tr>
                        <th>板块</th><th>涨跌幅%</th><th>涨</th><th>跌</th><th>领涨股</th><th>领涨涨幅%</th><th title="主力净流入，单位亿元">主力净流入(亿)</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;
    }

    /**
     * 板块身份固定背景色（同名板块跨日期/跨格子同色，追踪轮动）
     * @param {string} name 板块名
     * @returns {string} CSS颜色
     */
    function sectorColor(name) {
        let h = 0;
        const s = String(name);
        for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0;
        // 黄金角（137.508°）散开色相，相邻板块色相差距最大化，避免“半导体设备/农林牧渔”等颜色过近
        const hue = (h * 137.508) % 360;
        const light = 26 + (h % 3) * 7;
        return `hsl(${hue.toFixed(0)}, 48%, ${light}%)`;
    }

    /**
     * 构建近10日行业轮动矩阵（每列=一个交易日：上半涨幅榜TOP N、下半跌幅榜TOP N）
     * 格子背景=板块身份固定色，涨跌幅文字红涨绿跌；仅显示关注板块时过滤非关注格子
     * @param {HTMLElement} wrap 矩阵容器
     * @param {string[]} dates 交易日列表（升序）
     * @param {Object[]} daysData 各日复盘数据（与dates等长）
     * @param {number} n 每列涨/跌榜各显示板块数
     * @param {boolean} focusOnly 是否仅显示关注板块
     */
    function buildMatrix(wrap, dates, daysData, n, focusOnly) {
        if (focusOnly && !watchedNameSet('all').size) {
            wrap.innerHTML = FOCUS_EMPTY_HINT;
            return;
        }
        const watched = watchedNameSet(focusOnly ? 'all' : 'none');
        /**
         * 某日某榜单的展示行（关注过滤后截断TOP N）
         * @param {Object} secData 当日sectors.industry
         * @param {string} listKey topUp/topDown
         * @param {string} date 日期（title用）
         */
        const cellList = (secData, listKey, date) => {
            let rows = ((secData || {})[listKey]) || [];
            if (focusOnly) rows = rows.filter(r => watched.has(r.name));
            return rows.slice(0, n).map(r => {
                const chg = r.change;
                const chgCls = chg > 0 ? 'fp-rot-up' : (chg < 0 ? 'fp-rot-down' : '');
                return `<div class="fp-rot-cell" style="background:${sectorColor(r.name)}" title="${esc(r.name)} ${esc(date)}：${FupanData.formatChange(chg)}%">
                    <span class="fp-rot-name" title="${esc(r.name)}">${esc(r.name)}</span>
                    <span class="fp-rot-chg ${chgCls}">${FupanData.formatChange(chg)}%</span>
                </div>`;
            }).join('');
        };

        const cols = dates.map((d, i) => {
            const sec = (((daysData[i] || {}).sectors || {}).industry) || {};
            return `
                <div class="fp-rot-col">
                    <div class="fp-rot-date">${esc(d.slice(5))}</div>
                    ${cellList(sec, 'topUp', d) || '<div class="fp-rot-cell fp-rot-empty">--</div>'}
                    <div class="fp-rot-divider" title="以下为当日跌幅榜">跌幅榜</div>
                    ${cellList(sec, 'topDown', d) || '<div class="fp-rot-cell fp-rot-empty">--</div>'}
                </div>`;
        }).join('');

        wrap.innerHTML = `
            <div class="fp-rot-grid">${cols}</div>
            <div class="fp-matrix-legend"><span>每列=交易日：上段涨幅榜/下段跌幅榜；背景色=板块身份色（同板块跨日同色），数字红涨绿跌</span></div>`;
    }

    // ===== 子tab3：涨跌停 =====

    // 涨跌停池与梯队显示的持久化key
    const ZT_CAT_KEY = 'fupan_zt_cat';              // 选中分类（'__all__'=全部）
    const ZT_POOL_KEY = 'fupan_zt_pool';            // 池类型 zt/dt/zb
    const LADDER_ROLE_KEY = 'fupan_ladder_role';    // 梯队显示身位（默认开）
    const LADDER_TYPE_KEY = 'fupan_ladder_type';    // 梯队显示涨停类型（默认开）
    const LADDER_FAILED_KEY = 'fupan_ladder_failed';// 梯队显示未晋级股票（默认关）

    // 板型单字标签（梯队chip用，无数据不显示）
    const LIMIT_TYPE_MINI = { '一字板': '一', 'T字板': 'T', '厂字板': '厂', '回封板': '回', '换手板': '换' };

    /**
     * 时刻字符串转秒数（封板时间排序用）
     * @param {string} t "HH:MM:SS"/"HH:MM"
     * @returns {number} 秒（非法返回Infinity）
     */
    function sealSecs(t) {
        if (!t) return Infinity;
        const p = String(t).split(':').map(Number);
        if (p.length < 2 || p.some(isNaN)) return Infinity;
        return (p[0] || 0) * 3600 + (p[1] || 0) * 60 + (p[2] || 0);
    }

    /**
     * 渲染涨跌停tab
     * 主流程：统计卡 → 分板块池列表（左分类栏+右列表，同花顺模式）→ 连板梯队（两行chip/晋级率/未晋级置灰）
     *        → 晋级率 → 情绪
     * @param {HTMLElement} container 容器
     * @param {Object} day 单日复盘数据
     * @param {string} dateStr 当前交易日（取前一日数据对比用）
     */
    async function renderZT(container, day, dateStr) {
        ztDetailDate = dateStr || day.date || null;  // TODO51：详情弹窗按需取数用
        const stats = day.stats || {};
        const sentiment = day.sentiment || {};
        const metrics = sentiment.metrics || {};

        // 0. 上一交易日数据（梯队未晋级股票/多显示一级用）
        let prevDay = null;
        try {
            const dates = await FupanData.getRecentDates(dateStr, 2);
            if (dates.length === 2) prevDay = await FupanData.getDay(dates[0]);
        } catch (e) { /* 首日无前日数据，梯队降级为仅当日 */ }

        // 1. 统计卡
        const statsHtml = `
            <div class="fp-stat-grid">
                ${statCard('涨停', stats.ztCount ?? '--', 'change-up')}
                ${statCard('跌停', stats.dtCount ?? '--', 'change-down')}
                ${statCard('炸板', stats.zbCount ?? '--')}
                ${statCard('封板率', FupanData.formatRate(stats.sealRate), 'change-up')}
                ${statCard('连板数', stats.lbCount ?? '--')}
                ${statCard('最高板', (stats.maxLB ?? '--') + '板')}
                ${statCard('最高板个股', esc(stats.maxLBStock || '--'))}
                ${statCard('整体晋级率', FupanData.formatRate(stats.promotionRate))}
            </div>`;

        // 2. 池子：左分类栏 + 右列表（列表内容由bindPools按持久化状态填充）
        // TODO36：分类粒度切换（粗/细，持久化记忆）；默认细粒度（科技成长/高端制造已拆分）
        const gran = sectorGranularity();
        const poolHtml = `
            <div class="fp-board-toolbar fp-gran-toolbar">
                <span class="fp-gran-label">分类粒度</span>
                <div class="fp-board-switch">
                    <button class="sub-tab${gran === 'ths' ? ' active' : ''}" data-fp-gran="ths" title="首选默认：同花顺概念（最强风口接口，需实时直连数据；无数据时回落行业分类）">同花顺概念</button>
                    <button class="sub-tab${gran === 'reason' ? ' active' : ''}" data-fp-gran="reason" title="涨停原因：按 reason_type 的 + 号拆分分类（需实时直连数据；无数据时回落行业分类）">涨停原因</button>
                    <button class="sub-tab${gran === 'fine' ? ' active' : ''}" data-fp-gran="fine" title="细粒度行业：科技成长拆分为 半导体与元件/消费电子/软件与AI/通信/传媒游戏，高端制造拆分为 新能源/汽车/机械军工">细行业</button>
                    <button class="sub-tab${gran === 'coarse' ? ' active' : ''}" data-fp-gran="coarse" title="粗粒度行业：十大板块（科技成长/高端制造等合并展示）">粗行业</button>
                </div>
            </div>
            <div class="fp-zt-split">
                <div class="fp-cat-bar" data-fp-cat-bar>${catBarTable(day)}</div>
                <div class="fp-zt-list" data-fp-pool-list></div>
            </div>`;

        // 3. 连板梯队（工具栏复选框 + 梯队行，body可单独重渲染）
        const ladderHtml = `
            <div data-fp-ladder-section>
                <div class="fp-board-toolbar fp-ladder-toolbar">
                    ${checkHtml('data-fp-ladder-role', FupanData.getSetting(LADDER_ROLE_KEY, true), '显示身位')}
                    ${checkHtml('data-fp-ladder-type', FupanData.getSetting(LADDER_TYPE_KEY, true), '涨停类型')}
                    ${checkHtml('data-fp-ladder-failed', FupanData.getSetting(LADDER_FAILED_KEY, false), '未晋级股票')}
                </div>
                <div data-fp-ladder-body>${ladderBodyHtml(day, prevDay)}</div>
            </div>`;

        // 4. 最高板模式周期表（TODO14：最高板跟踪甘特式周期表；TODO23：向下深度可显示次高板等）
        const maxBoardHtml = `
            <div class="fp-mb-toolbar" data-fp-mb-toolbar>
                <span class="fp-mb-range" data-fp-mb-range><span class="fp-empty">周期表计算中...</span></span>
                <label class="fp-mb-period">
                    统计区间
                    <select data-fp-mb-days>
                        <option value="10">近10日</option>
                        <option value="22">近22日</option>
                        <option value="40">近40日</option>
                    </select>
                </label>
                <label class="fp-mb-period">
                    向下深度
                    <select data-fp-mb-depth>
                        <option value="0">0（仅最高板）</option>
                        <option value="1">1（含次高板）</option>
                        <option value="2">2</option>
                        <option value="3">3</option>
                    </select>
                </label>
            </div>
            <div data-fp-mb-body><div class="fp-empty">周期表计算中...</div></div>`;

        // 5. 晋级率
        const promoHtml = promotionView(day.promotion);

        // 6. 情绪
        const sentimentHtml = `
            <div class="fp-sentiment">
                <span class="fp-phase-badge">${esc(sentiment.phase || '--')}</span>
                <div class="fp-stat-grid">
                    ${statCard('涨停', metrics.ztCount ?? '--', 'change-up')}
                    ${statCard('跌停', metrics.dtCount ?? '--', 'change-down')}
                    ${statCard('炸板', metrics.zbCount ?? '--')}
                    ${statCard('封板率', FupanData.formatRate(metrics.sealRate))}
                    ${statCard('最高板', (metrics.maxLB ?? '--') + '板')}
                    ${statCard('晋级率', FupanData.formatRate(metrics.promotionRate))}
                </div>
                <p class="fp-sentiment-text">${esc(sentiment.summary || '')}</p>
            </div>`;

        container.innerHTML = `
            ${section('涨跌停统计', statsHtml)}
            ${section('涨跌停池（分板块）', poolHtml)}
            ${section('连板梯队', ladderHtml)}
            ${section('最高板模式周期表', maxBoardHtml)}
            ${section('晋级率', promoHtml)}
            ${section('市场情绪', sentimentHtml)}`;

        bindPools(container, day);
        bindLadderControls(container, day, prevDay);
        // 最高板模式周期表（异步：需加载区间内多日数据）
        renderMaxBoardCycle(container, dateStr)
            .catch(e => {
                const box = container.querySelector('[data-fp-mb-body]');
                if (box) box.innerHTML = `<div class="error"><span>周期表计算失败: ${esc(e.message)}</span></div>`;
            });
        // 全部列表绑定表头排序（分类栏除外）
        bindSortTables(container);
    }

    /**
     * 按大板块聚合三类池数量（分类栏数据源，子行业归并成大板块）
     * @param {Object} day 单日复盘数据
     * @returns {Map<string, {zt:number, dt:number, zb:number}>} 大板块 -> 数量（'__all__'=全部合计）
     */
    function buildCatStats(day) {
        const stats = new Map();
        const ensure = ind => {
            if (!stats.has(ind)) stats.set(ind, { zt: 0, dt: 0, zb: 0 });
            return stats.get(ind);
        };
        const gran = sectorGranularity();
        (day.ztpool || []).forEach(s => stockCats(s, gran).forEach(c => ensure(c).zt++));
        (day.dtpool || []).forEach(s => stockCats(s, gran).forEach(c => ensure(c).dt++));
        (day.zbpool || []).forEach(s => stockCats(s, gran).forEach(c => ensure(c).zb++));
        return stats;
    }

    /**
     * 生成分类栏表格HTML（首行全部，其余按涨停数降序）
     * @param {Object} day 单日复盘数据
     * @returns {string} table HTML
     */
    function catBarTable(day) {
        const stats = buildCatStats(day);
        // TODO51 review：「全部」必须是三池去重后的真实股票数；一只股票可属多个同花顺概念，
        // 累加各概念的计数会重复（截图中 68 只涨停被算成 240）。各概念行仍显示各自命中数。
        const total = {
            zt: (day.ztpool || []).length,
            dt: (day.dtpool || []).length,
            zb: (day.zbpool || []).length
        };
        const inds = [];
        stats.forEach((v, k) => {
            if (v.zt || v.dt || v.zb) inds.push({ name: k, ...v });
        });
        inds.sort((a, b) => b.zt - a.zt || b.dt - a.dt || b.zb - a.zb || a.name.localeCompare(b.name, 'zh-CN'));
        /**
         * 单行HTML
         */
        const rowHtml = (name, v) => `
            <tr data-cat="${esc(name)}" title="点击分类名/涨停数查看涨停列表，跌停数/炸板数同理">
                <td class="fp-cat-name">${esc(name === '__all__' ? '全部' : name)}</td>
                <td class="fp-cat-cell cell-zt" data-pool="zt">${v.zt || '<i class="fp-cat-zero">0</i>'}</td>
                <td class="fp-cat-cell cell-dt" data-pool="dt">${v.dt || '<i class="fp-cat-zero">0</i>'}</td>
                <td class="fp-cat-cell cell-zb" data-pool="zb">${v.zb || '<i class="fp-cat-zero">0</i>'}</td>
            </tr>`;
        return `
            <div class="table-wrapper">
                <table class="stock-table fp-cat-table" data-no-sort="1" title="分类栏：点击分类或数量切换右侧列表">
                    <thead><tr><th>分类</th><th>涨停</th><th>跌停</th><th>炸板</th></tr></thead>
                    <tbody>${rowHtml('__all__', total)}${inds.map(i => rowHtml(i.name, i)).join('')}</tbody>
                </table>
            </div>`;
    }

    /**
     * 绑定池分类栏交互（点击分类/数量切列表；选择状态持久化）
     * @param {HTMLElement} container tab容器
     * @param {Object} day 单日复盘数据
     */
    function bindPools(container, day) {
        const bar = container.querySelector('[data-fp-cat-bar]');
        const listEl = container.querySelector('[data-fp-pool-list]');
        if (!bar || !listEl) return;

        const select = (cat, pool) => {
            FupanData.setSetting(ZT_CAT_KEY, cat);
            FupanData.setSetting(ZT_POOL_KEY, pool);
            bar.querySelectorAll('tr[data-cat]').forEach(tr => {
                tr.classList.toggle('fp-cat-selected', tr.dataset.cat === cat);
            });
            bar.querySelectorAll('td.fp-cat-cell').forEach(td => {
                td.classList.toggle('fp-cat-cell-active',
                    td.dataset.pool === pool && td.closest('tr').dataset.cat === cat);
            });
            renderPoolList(listEl, day, cat, pool);
            bindSortTables(listEl);
        };

        bar.addEventListener('click', e => {
            const td = e.target.closest('td');
            if (!td) return;
            const tr = td.closest('tr[data-cat]');
            if (!tr) return;
            select(tr.dataset.cat, td.dataset.pool || 'zt');
        });

        /**
         * 重建分类栏并按持久化状态恢复选中（TODO36：粒度切换后调用）
         * 分类在新粒度下不存在时回退"全部"（如粗粒度选的"科技成长"切到细粒度后无该类）
         */
        const rebuildCatBar = () => {
            bar.innerHTML = catBarTable(day);
            const c = FupanData.getSetting(ZT_CAT_KEY, '__all__');
            const p0 = FupanData.getSetting(ZT_POOL_KEY, 'zt');
            const p = ['zt', 'dt', 'zb'].includes(p0) ? p0 : 'zt';
            const exists = c === '__all__'
                || Array.from(bar.querySelectorAll('tr[data-cat]')).some(tr => tr.dataset.cat === c);
            select(exists ? c : '__all__', p);
        };

        // TODO36：分类粒度切换（持久化记忆，切换后重建分类栏与列表）
        container.querySelectorAll('[data-fp-gran]').forEach(btn => {
            btn.addEventListener('click', () => {
                const g = btn.dataset.fpGran;
                if (!SECTOR_GRANULARITY.includes(g) || g === sectorGranularity()) return;
                FupanData.setSetting(SECTOR_GRAN_KEY, g);
                container.querySelectorAll('[data-fp-gran]').forEach(b => b.classList.toggle('active', b === btn));
                rebuildCatBar();
            });
        });

        // 恢复持久化状态（分类不存在时回退全部）
        const savedCat = FupanData.getSetting(ZT_CAT_KEY, '__all__');
        const savedPool = FupanData.getSetting(ZT_POOL_KEY, 'zt');
        const pool = ['zt', 'dt', 'zb'].includes(savedPool) ? savedPool : 'zt';
        const catExists = savedCat === '__all__'
            || Array.from(bar.querySelectorAll('tr[data-cat]')).some(tr => tr.dataset.cat === savedCat);
        select(catExists ? savedCat : '__all__', pool);
    }

    /**
     * 渲染右侧池列表（按分类过滤+默认排序；TODO15.3：批量工具栏+复选框列+批量加自选）
     * @param {HTMLElement} listEl 列表容器
     * @param {Object} day 单日复盘数据
     * @param {string} cat 分类（'__all__'=全部）
     * @param {string} pool 池类型 zt/dt/zb
     */
    function renderPoolList(listEl, day, cat, pool) {
        const poolNames = { zt: '涨停池', dt: '跌停池', zb: '炸板池' };
        const poolKeys = { zt: 'ztpool', dt: 'dtpool', zb: 'zbpool' };
        let rows = (day[poolKeys[pool]] || []).slice();
        if (cat !== '__all__') {
            const gran = sectorGranularity();
            rows = rows.filter(s => stockCats(s, gran).includes(cat));
        }
        rows = sortPoolRows(rows, pool);
        const catLabel = cat === '__all__' ? '全部' : cat;
        // 批量工具栏（TODO15.3 + TODO18.1：选中有数据才显示批量加自选/取消选择按钮）
        const batchBar = `
            <div class="fp-pool-batch">
                <span class="fp-pool-batch-count">已选 <b data-fp-sel-count>0</b> / ${rows.length} 只</span>
                <button class="btn btn-primary btn-sm" data-fp-batch-add style="display:none" title="勾选股票批量加入自选（可选分组/新建分组）">批量加自选</button>
                <button class="btn btn-secondary btn-sm" data-fp-batch-clear style="display:none">取消选择</button>
            </div>`;
        const table = pool === 'zt' ? ztPoolTable(rows) : (pool === 'dt' ? dtPoolTable(rows) : zbPoolTable(rows));
        listEl.innerHTML = `<h4 class="fp-chart-title">${esc(poolNames[pool])}：${esc(catLabel)}（${rows.length}只）</h4>${batchBar}${table}`;
        bindPoolBatch(listEl);
        if (pool === 'zt') bindPoolDetail(listEl);  // TODO51：分时预览/涨停原因详情（点击+左滑）

        // TODO31：列设置（三池表均超7列；按池类型独立持久化；锁定名称列；
        // 复选框列（fp-pool-check-th）不放齿轮；池切换列数变化时apply自动适配）
        const poolTable = listEl.querySelector('table.stock-table');
        if (poolTable) {
            // TODO51 review：列多需要横滚，被 ellipsis 截断的单元格 hover 显示完整文本
            poolTable.querySelectorAll('tbody td').forEach(td => {
                if (td.hasAttribute('title') || td.querySelector('input')) return;
                const txt = (td.textContent || '').trim();
                if (txt) td.title = txt;
            });
            TableColSettings.apply(poolTable, {
                // TODO51.2.6：列宽模型从 auto 改为 fixed，旧持久化的 auto 宽度会继续把名称列撑宽；
                // 换 key 做一次性迁移，让用户从新的默认列宽开始调宽。
                key: 'fp_pool_v2_' + pool,
                // 分时预览列由"行左滑"控制显隐，锁定以免列设置面板的显隐开关与之冲突
                lockKeys: pool === 'zt' ? ['名称', '分时预览'] : ['名称'],
                skipGearClasses: ['fp-pool-check-th']
            });
        }
    }

    /**
     * 股票代码推导市场编号（东财secid市场位：6开头=沪市1，其余=深/北0）
     * @param {string} code 股票代码
     * @returns {number} 1=沪 0=深/北
     */
    function marketOfCode(code) {
        return String(code).charAt(0) === '6' ? 1 : 0;
    }

    /**
     * 批量选择复选框单元格HTML（TODO15.3）
     * @param {Object} s 池内股票
     * @returns {string} td HTML
     */
    function poolCheckTd(s) {
        return `<td class="fp-pool-check-td"><input type="checkbox" class="fp-pool-check" data-code="${esc(s.code)}" data-name="${esc(s.name)}" title="勾选后可批量加自选"></td>`;
    }

    /** 批量选择表头单元格HTML（全选框，阻止冒泡避免触发表头排序） */
    const POOL_CHECK_TH = '<th class="fp-pool-check-th"><input type="checkbox" data-fp-check-all title="全选/全不选"></th>';

    /**
     * 绑定池列表批量操作（TODO15.3：行复选框/全选/批量加自选/取消选择）
     * 主流程：行复选框change→更新已选计数与全选态 → 全选框change→批量勾选/取消
     *        → 批量加自选：收集勾选股票打开分组选择弹窗（WlGroup.openAddToGroupModal，
     *          支持已有分组拼音检索/新建分组）→ 添加完成清空勾选
     * @param {HTMLElement} listEl 池列表容器
     */
    function bindPoolBatch(listEl) {
        const countEl = listEl.querySelector('[data-fp-sel-count]');
        const checkAll = listEl.querySelector('[data-fp-check-all]');
        const addBtn = listEl.querySelector('[data-fp-batch-add]');
        const clearBtn = listEl.querySelector('[data-fp-batch-clear]');
        if (!countEl || !checkAll) return;

        /**
         * 刷新已选计数、全选框状态及批量按钮显隐（TODO18.1：选中数>0才显示按钮）
         */
        const refresh = () => {
            const checks = Array.from(listEl.querySelectorAll('.fp-pool-check'));
            const checked = checks.filter(c => c.checked);
            countEl.textContent = checked.length;
            checkAll.checked = checks.length > 0 && checked.length === checks.length;
            const has = checked.length > 0;
            if (addBtn) addBtn.style.display = has ? '' : 'none';
            if (clearBtn) clearBtn.style.display = has ? '' : 'none';
        };

        // 全选框点击不触发表头排序（makeSortable监听th click）
        checkAll.addEventListener('click', e => e.stopPropagation());

        listEl.addEventListener('change', e => {
            if (e.target.classList.contains('fp-pool-check')) {
                refresh();
            } else if (e.target === checkAll) {
                listEl.querySelectorAll('.fp-pool-check').forEach(c => { c.checked = checkAll.checked; });
                refresh();
            }
        });

        // 批量加自选：收集勾选行 → 分组选择弹窗（支持新建分组/拼音首字母检索）
        if (addBtn) addBtn.addEventListener('click', () => {
            const stocks = Array.from(listEl.querySelectorAll('.fp-pool-check:checked')).map(c => ({
                code: c.dataset.code,
                name: c.dataset.name,
                market: marketOfCode(c.dataset.code)
            }));
            if (!stocks.length) return;
            if (typeof WlGroup === 'undefined' || !WlGroup.openAddToGroupModal) {
                if (typeof WlGroup !== 'undefined' && WlGroup.showToast) WlGroup.showToast('分组模块未加载，无法批量加自选', 'error');
                else alert('分组模块未加载，无法批量加自选');
                return;
            }
            WlGroup.openAddToGroupModal(stocks, {
                title: '批量加自选',
                onDone: () => {
                    // 添加完成清空勾选
                    listEl.querySelectorAll('.fp-pool-check').forEach(c => { c.checked = false; });
                    refresh();
                }
            });
        });

        // 取消选择
        if (clearBtn) clearBtn.addEventListener('click', () => {
            listEl.querySelectorAll('.fp-pool-check').forEach(c => { c.checked = false; });
            refresh();
        });
    }

    /**
     * 池列表默认排序（涨停/跌停按连板数降序再封板时间升序；炸板按首封时间升序）
     * @param {Array} rows 池数据
     * @param {string} pool 池类型
     * @returns {Array}
     */
    function sortPoolRows(rows, pool) {
        if (pool === 'zb') return rows.sort((a, b) => sealSecs(a.firstSealTime) - sealSecs(b.firstSealTime));
        const lbKey = pool === 'dt' ? 'lbCount' : 'lbCount';
        const timeKey = pool === 'dt' ? 'lastSealTime' : 'firstSealTime';
        return rows.sort((a, b) =>
            (b[lbKey] || 1) - (a[lbKey] || 1) || sealSecs(a[timeKey]) - sealSecs(b[timeKey]));
    }

    /**
     * TODO51.2.4：分时预览迷你折线图（time_preview 为当日累计涨幅百分比数组）
     * @param {Array<number>} points 采样点
     * @param {number} w 宽
     * @param {number} h 高
     * @returns {string} svg HTML（无数据时返回 '--'）
     */
    function sparkSvg(points, w = 96, h = 26) {
        const arr = (Array.isArray(points) ? points : []).map(Number).filter(Number.isFinite);
        if (arr.length < 2) return '<span class="fp-spark-none">--</span>';
        const min = Math.min.apply(null, arr);
        const max = Math.max.apply(null, arr);
        const span = (max - min) || 1;
        const stepX = (w - 2) / (arr.length - 1);
        const pts = arr.map((v, i) => {
            const x = 1 + i * stepX;
            const y = h - 2 - ((v - min) / span) * (h - 4);
            return x.toFixed(1) + ',' + y.toFixed(1);
        }).join(' ');
        const zeroY = min < 0 && max > 0 ? (h - 2 - ((0 - min) / span) * (h - 4)).toFixed(1) : null;
        return `<svg class="fp-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none" aria-hidden="true">`
            + (zeroY ? `<line x1="0" y1="${zeroY}" x2="${w}" y2="${zeroY}" class="fp-spark-zero"/>` : '')
            + `<polyline points="${pts}" class="fp-spark-line"/></svg>`;
    }

    /**
     * TODO51.2.3：关闭详情弹窗
     */
    function closeStockDetailModal() {
        const el = document.getElementById('fpStockDetailModal');
        if (el) el.remove();
    }

    /**
     * TODO51.2.3：涨停原因详情弹窗（reason_info 为 AI 长文本）
     * GitHub 缓存无 reason_info 时按需走代理实时拉取（不落到 GitHub 缓存）
     * @param {string} code 股票代码
     * @param {string} name 股票名称
     */
    async function openStockDetailModal(code, name, knownType) {
        closeStockDetailModal();
        const mask = document.createElement('div');
        mask.id = 'fpStockDetailModal';
        mask.className = 'fp-modal-mask';
        mask.innerHTML = '<div class="fp-modal fp-stock-detail"><div class="fp-modal-head">'
            + '<b>' + esc(name || code) + '（' + esc(code) + '）</b>'
            + '<button class="btn btn-sm" data-fp-detail-close>关闭</button></div>'
            + '<div class="fp-modal-body">加载中...</div></div>';
        document.body.appendChild(mask);
        mask.addEventListener('click', e => {
            if (e.target === mask || e.target.closest('[data-fp-detail-close]')) closeStockDetailModal();
        });
        const body = mask.querySelector('.fp-modal-body');
        try {
            const detail = (typeof FupanData !== 'undefined' && FupanData.getStockDetail)
                ? await FupanData.getStockDetail(ztDetailDate || StockAPI.todayStr(), code) : null;
            body.innerHTML = '<div class="fp-detail-subtitle">涨停原因：'
                + esc((detail && detail.reasonType) || knownType || '--') + '</div>'
                + '<div class="fp-reason-info">' + esc((detail && detail.reasonInfo)
                    || '该股最强风口接口未返回详细原因（reason_info）。请确认代理可用后重新点击重试。') + '</div>';
        } catch (e) {
            body.innerHTML = '<div class="fp-empty">详情加载失败：' + esc(e.message) + '</div>';
        }
    }

    /**
     * TODO51.2.4：在行内展开/收起分时预览（同一时间只展开一行；表头该列随之一并显示以保持对齐）
     * @param {HTMLTableRowElement} tr 目标行
     * @param {boolean} [toggle=false] true=点击图收起（已展开则收起，否则展开）
     */
    function toggleRowPreview(tr, toggle) {
        const table = tr.closest('table.fp-pool-table');
        if (!table || !tr.querySelector('td.fp-preview-col')) return;
        const open = tr.classList.contains('fp-preview-open');
        const next = toggle ? !open : true;
        table.querySelectorAll('tr.fp-preview-open').forEach(r => r.classList.remove('fp-preview-open'));
        if (next) {
            tr.classList.add('fp-preview-open');
            table.classList.add('fp-preview-on');
            // 刚展开的单元格可能落在横向滚动区外：滚动到可见（不打断纵向页面）
            const wrap = table.closest('.table-wrapper');
            const cell = tr.querySelector('td.fp-preview-col');
            if (wrap && cell) {
                const left = cell.offsetLeft;
                if (left + cell.offsetWidth > wrap.scrollLeft + wrap.clientWidth
                    || left < wrap.scrollLeft) {
                    wrap.scrollTo({ left: Math.max(0, left - 8), behavior: 'smooth' });
                }
            }
        } else {
            table.classList.remove('fp-preview-on');
        }
    }

    /**
     * TODO51.2.4：涨停池行手势 + 涨停原因点击
     * - 左滑（手机）/ 按住左键向左拖（电脑）≥50px 且纵向位移 <40px → 展开该行分时预览
     * - 右滑 ≥50px → 收起；点击已展开的分时图 → 收起
     * - 点击「涨停原因」单元格 → 详情弹窗
     * 用 pointer 事件统一鼠标与触摸；绑定到列表容器一次（renderPoolList 会重建内部 DOM）
     */
    function bindPoolDetail(listEl) {
        if (!listEl || ztDetailBound) return;
        ztDetailBound = true;
        let start = null;   // {x, y, tr, dragging}

        listEl.addEventListener('pointerdown', e => {
            if (e.button !== 0 && e.pointerType === 'mouse') { start = null; return; }
            const tr = e.target.closest && e.target.closest('tr');
            if (!tr || !tr.closest('table.fp-pool-table') || !tr.querySelector('td.fp-preview-col')) {
                start = null;
                return;
            }
            // 复选框/按钮/下拉保持原有点击行为，不作为手势起点（名称链接可以起手，拖动后抑制点击跳转）
            if (e.target.closest('button, input, select, textarea, label')) { start = null; return; }
            suppressClick = false;
            start = { x: e.clientX, y: e.clientY, tr, dragging: false };
        });

        listEl.addEventListener('pointermove', e => {
            if (!start || start.dragging) return;
            if (Math.abs(e.clientX - start.x) > 6 && Math.abs(e.clientX - start.x) > Math.abs(e.clientY - start.y)) {
                start.dragging = true;
                listEl.classList.add('fp-row-dragging');   // 拖动中禁用文本选择
                try { listEl.setPointerCapture(e.pointerId); } catch (err) { /* 部分环境不支持 */ }
            }
        });

        let suppressClick = false;   // 手势刚处理完：吞掉随后的 click（防止拖动名称链接后跳转同花顺）

        const finish = (e, cancelled) => {
            if (!start) return;
            const s = start;
            start = null;
            listEl.classList.remove('fp-row-dragging');
            if (cancelled || !s.dragging) return;           // 浏览器接管滚动 / 普通点击：不处理
            suppressClick = true;                            // 已处理拖动：吞掉随后的 click
            setTimeout(() => { suppressClick = false; }, 0); // 兜底复位（没有 click 跟随时）
            const dx = e.clientX - s.x;
            const dy = e.clientY - s.y;
            if (Math.abs(dy) > 40) return;                   // 纵向滚动为主，不处理
            if (dx <= -50) {
                toggleRowPreview(s.tr, false);                // 左滑：展开
            } else if (dx >= 50 && s.tr.classList.contains('fp-preview-open')) {
                toggleRowPreview(s.tr, true);                // 右滑：收起
            }
        };
        listEl.addEventListener('pointerup', e => finish(e, false));
        listEl.addEventListener('pointercancel', e => finish(e, true));

        listEl.addEventListener('click', e => {
            if (suppressClick) {
                suppressClick = false;
                if (e.cancelable) e.preventDefault();
                e.stopPropagation();
                return;
            }
            if (e.target.closest('td.fp-preview-col')) {       // 点击分时图：收起
                const tr = e.target.closest('tr');
                if (tr) toggleRowPreview(tr, true);
                return;
            }
            const reason = e.target.closest('[data-fp-detail-reason]');
            if (reason) openStockDetailModal(reason.dataset.fpDetailReason, reason.dataset.fpDetailName, reason.dataset.fpDetailType);
        });
    }

    /**
     * 生成涨停池表格HTML（数值格带data-v支持表头排序）
     * @param {Array} pool 涨停池
     * @returns {string} table HTML
     */
    function ztPoolTable(pool) {
        if (!pool || !pool.length) return '<div class="fp-empty">当日无涨停</div>';
        const rows = pool.map((s, i) => `
            <tr>
                ${poolCheckTd(s)}
                <td class="col-rank" data-v="${i + 1}">${i + 1}</td>
                <td class="col-name">${stockLink(s.code, s.name)}</td>
                <td class="col-code">${esc(s.code)}</td>
                <td class="fp-preview-col" title="当日分时涨幅（同花顺 time_preview）。向右滑动或点击收起">${sparkSvg(s.timePreview, 240, 56)}</td>
                <td data-v="${s.price ?? ''}">${s.price !== null && s.price !== undefined ? s.price.toFixed(2) : '--'}</td>
                <td class="${FupanData.changeClass(s.change)}" data-v="${s.change ?? ''}">${FupanData.formatChange(s.change)}%</td>
                <td data-v="${s.amount ?? ''}">${FupanData.formatAmount(s.amount)}</td>
                <td data-v="${s.floatMV ?? ''}">${FupanData.formatAmount(s.floatMV)}</td>
                <td data-v="${s.turnover ?? ''}">${s.turnover !== null && s.turnover !== undefined ? s.turnover.toFixed(2) + '%' : '--'}</td>
                <td class="change-up" data-v="${s.sealFund ?? ''}">${FupanData.formatAmount(s.sealFund)}</td>
                <td data-v="${s.sealRatio ?? ''}">${s.sealRatio !== null && s.sealRatio !== undefined ? s.sealRatio.toFixed(2) : '--'}</td>
                <td data-v="${sealSecs(s.firstSealTime) === Infinity ? '' : sealSecs(s.firstSealTime)}">${esc(s.firstSealTime || '--')}</td>
                <td data-v="${sealSecs(s.lastSealTime) === Infinity ? '' : sealSecs(s.lastSealTime)}">${esc(s.lastSealTime || '--')}</td>
                <td data-v="${s.openCount ?? ''}">${s.openCount ?? 0}</td>
                <td data-v="${s.sealRateYear ?? ''}" title="同花顺近一年涨停封板率">${FupanData.formatRate(s.sealRateYear)}</td>
                <td class="fp-lb" data-v="${s.lbCount ?? ''}">${s.lbCount ?? 1}板</td>
                <td>${esc(s.stats || '--')}</td>
                <td>${typeBadge(s.limitType)}</td>
                <td class="fp-reason-cell" data-fp-detail-reason="${esc(s.code)}" data-fp-detail-name="${esc(s.name)}" data-fp-detail-type="${esc(s.reasonType || '')}" title="点击显示涨停原因详情">${esc(s.reasonType || '详情')}</td>
                <td data-v="${s.lhb && s.lhb.onList ? (s.lhb.netBuy || 0) : ''}"
                    title="${s.lhb && s.lhb.onList ? esc(s.lhb.interp || s.lhb.reason || '') : ''}">${lhbCell(s.lhb, s.code)}</td>
                <td class="fp-industry" title="${esc(s.industry || '')}">${esc(s.industry || '--')}</td>
            </tr>`).join('');
        return `
            <div class="table-wrapper">
                <table class="stock-table fp-pool-table fp-pool-zt">
                    <thead><tr>
                        ${POOL_CHECK_TH}
                        <th>#</th><th>名称</th><th>代码</th>
                        <th class="fp-preview-col" title="默认隐藏。在行上向左滑动（手机）或按住鼠标左键向左拖动（电脑）显示该行分时预览；向右滑动或点击图收起">分时预览</th>
                        <th>现价</th><th>涨跌幅%</th><th>成交额</th><th>流通市值</th>
                        <th>换手%</th><th>封单额</th><th title="封单额/成交额，越大封板越坚决">封成比</th>
                        <th>首次封板</th><th>最后封板</th><th>开板</th>
                        <th title="同花顺接口 9003：近一年涨停封板率">封板率</th>
                        <th>连板</th><th>几天几板</th><th>板型</th>
                        <th title="同花顺 reason_type，点击查看 reason_info 详情">涨停原因</th>
                        <th title="龙虎榜净买额（亿元），hover显示席位解读">龙虎榜</th><th>行业</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;
    }

    /**
     * 生成跌停池表格HTML（数值格带data-v支持表头排序）
     * @param {Array} pool 跌停池
     * @returns {string} table HTML
     */
    function dtPoolTable(pool) {
        if (!pool || !pool.length) return '<div class="fp-empty">当日无跌停</div>';
        const rows = pool.map((s, i) => `
            <tr>
                ${poolCheckTd(s)}
                <td class="col-rank" data-v="${i + 1}">${i + 1}</td>
                <td class="col-name">${stockLink(s.code, s.name)}</td>
                <td class="col-code">${esc(s.code)}</td>
                <td data-v="${s.price ?? ''}">${s.price !== null && s.price !== undefined ? s.price.toFixed(2) : '--'}</td>
                <td class="${FupanData.changeClass(s.change)}" data-v="${s.change ?? ''}">${FupanData.formatChange(s.change)}%</td>
                <td data-v="${s.amount ?? ''}">${FupanData.formatAmount(s.amount)}</td>
                <td data-v="${s.turnover ?? ''}">${s.turnover !== null && s.turnover !== undefined ? s.turnover.toFixed(2) + '%' : '--'}</td>
                <td class="change-down" data-v="${s.sealFund ?? ''}">${FupanData.formatAmount(s.sealFund)}</td>
                <td data-v="${sealSecs(s.lastSealTime) === Infinity ? '' : sealSecs(s.lastSealTime)}">${esc(s.lastSealTime || '--')}</td>
                <td class="fp-lb" data-v="${s.lbCount ?? ''}">${s.lbCount ?? 1}连跌</td>
                <td class="fp-industry" title="${esc(s.industry || '')}">${esc(s.industry || '--')}</td>
            </tr>`).join('');
        return `
            <div class="table-wrapper">
                <table class="stock-table fp-pool-table fp-pool-dt">
                    <thead><tr>
                        ${POOL_CHECK_TH}
                        <th>#</th><th>名称</th><th>代码</th><th>现价</th><th>跌跌幅%</th><th>成交额</th>
                        <th>换手%</th><th>封单额</th><th>最后封板</th><th>连续跌停</th><th>行业</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;
    }

    /**
     * 生成炸板池表格HTML（数值格带data-v支持表头排序）
     * @param {Array} pool 炸板池
     * @returns {string} table HTML
     */
    function zbPoolTable(pool) {
        if (!pool || !pool.length) return '<div class="fp-empty">当日无炸板</div>';
        const rows = pool.map((s, i) => {
            // 距涨停：(现价-涨停价)/涨停价，负值=低于涨停价幅度
            const gapPct = (s.price !== null && s.price !== undefined && s.limitPrice)
                ? (s.price - s.limitPrice) / s.limitPrice * 100 : null;
            return `
            <tr>
                ${poolCheckTd(s)}
                <td class="col-rank" data-v="${i + 1}">${i + 1}</td>
                <td class="col-name">${stockLink(s.code, s.name)}</td>
                <td class="col-code">${esc(s.code)}</td>
                <td data-v="${s.price ?? ''}">${s.price !== null && s.price !== undefined ? s.price.toFixed(2) : '--'}</td>
                <td class="${FupanData.changeClass(s.change)}" data-v="${s.change ?? ''}">${FupanData.formatChange(s.change)}%</td>
                <td data-v="${s.limitPrice ?? ''}">${s.limitPrice !== null && s.limitPrice !== undefined ? s.limitPrice.toFixed(2) : '--'}</td>
                <td class="${FupanData.changeClass(gapPct)}" data-v="${gapPct ?? ''}">${FupanData.formatChange(gapPct)}%</td>
                <td data-v="${s.amount ?? ''}">${FupanData.formatAmount(s.amount)}</td>
                <td data-v="${s.turnover ?? ''}">${s.turnover !== null && s.turnover !== undefined ? s.turnover.toFixed(2) + '%' : '--'}</td>
                <td data-v="${sealSecs(s.firstSealTime) === Infinity ? '' : sealSecs(s.firstSealTime)}">${esc(s.firstSealTime || '--')}</td>
                <td data-v="${s.openCount ?? ''}">${s.openCount ?? '--'}</td>
                <td class="fp-industry" title="${esc(s.industry || '')}">${esc(s.industry || '--')}</td>
            </tr>`;
        }).join('');
        return `
            <div class="table-wrapper">
                <table class="stock-table fp-pool-table fp-pool-zb">
                    <thead><tr>
                        ${POOL_CHECK_TH}
                        <th>#</th><th>名称</th><th>代码</th><th>现价</th><th>涨跌幅%</th><th>涨停价</th><th>距涨停%</th>
                        <th>成交额</th><th>换手%</th><th>首次封板</th><th>炸板次数</th><th>行业</th>
                    </tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;
    }

    /**
     * 生成连板梯队HTML（工具栏 + 各板级行）
     * @param {Object} day 单日复盘数据
     * @param {Object|null} prevDay 前一日数据（未晋级股票/多显示一级）
     * @returns {string} HTML（仅梯队行，工具栏由renderZT构建）
     */
    function ladderBodyHtml(day, prevDay) {
        const levels = buildLadderLevels(day, prevDay);
        if (!levels.length) return '<div class="fp-empty">当日无连板梯队</div>';
        const roleOn = FupanData.getSetting(LADDER_ROLE_KEY, true);
        const typeOn = FupanData.getSetting(LADDER_TYPE_KEY, true);
        const failedOn = FupanData.getSetting(LADDER_FAILED_KEY, false);
        return levels.map(lv => {
            // 左侧：板级 + 家数 + 晋级率（首板/无昨日数据时不显示晋级率）
            const rate = lv.promo && lv.promo.rate;
            const rateHtml = (rate !== null && rate !== undefined)
                ? `<span class="fp-ladder-promo ${rate >= 0.3 ? 'change-up' : (rate <= 0.1 ? 'change-down' : '')}">晋级率${(rate * 100).toFixed(0)}%</span>`
                : '';
            const chips = lv.stocks.map(s => ladderChip(s, roleOn, typeOn, false, null)).join('');
            const failedChips = failedOn
                ? lv.failed.map(s => ladderChip(s, roleOn, typeOn, true, lv.changeByCode)).join('')
                : '';
            return `
                <div class="fp-ladder-row">
                    <div class="fp-ladder-level">
                        <span class="fp-ladder-badge">${lv.level}板</span>
                        <span class="fp-ladder-count">${lv.stocks.length}只</span>
                        ${rateHtml}
                    </div>
                    <div class="fp-ladder-stocks">${chips}${failedChips}</div>
                </div>`;
        }).join('');
    }

    /**
     * 构建梯队层级数据（含未晋级股票与晋级率；昨日最高板今日无人晋级时多显示一级）
     * @param {Object} day 单日复盘数据
     * @param {Object|null} prevDay 前一日数据
     * @returns {Array<{level, stocks, failed, promo, changeByCode}>} 高板→低板
     */
    function buildLadderLevels(day, prevDay) {
        const ztpool = day.ztpool || [];
        if (!ztpool.length) return [];
        const todayCodes = new Set(ztpool.map(s => s.code));
        const maxToday = Math.max(...ztpool.map(s => s.lbCount || 1));
        const prevZt = (prevDay && prevDay.ztpool) || [];
        const maxPrev = prevZt.length ? Math.max(...prevZt.map(s => s.lbCount || 1)) : 0;
        const top = Math.max(maxToday, maxPrev + 1);

        // 未晋级股票按目标板级分组（昨日N板 → 今日N+1板，今日池无此code）
        const failedByLevel = {};
        prevZt.forEach(s => {
            if (todayCodes.has(s.code)) return;
            const target = (s.lbCount || 1) + 1;
            (failedByLevel[target] = failedByLevel[target] || []).push(s);
        });
        // 今日各板级股票（同层按首封时间升序）
        const byLevel = {};
        ztpool.forEach(s => (byLevel[s.lbCount || 1] = byLevel[s.lbCount || 1] || []).push(s));
        // 今日炸板/跌停池行情（未晋级股展示今日涨跌幅，无则省略）
        const changeByCode = new Map();
        (day.zbpool || []).concat(day.dtpool || []).forEach(s => changeByCode.set(s.code, s.change));
        const overall = (day.promotion || {}).overall || {};

        const levels = [];
        for (let L = top; L >= 1; L--) {
            const stocks = (byLevel[L] || []).slice()
                .sort((a, b) => sealSecs(a.firstSealTime) - sealSecs(b.firstSealTime));
            const failed = failedByLevel[L] || [];
            const promo = L >= 2 ? overall[(L - 1) + '->' + L] : null;
            // 空板级（无今日股/无未晋级股/无晋级率桶）跳过
            if (!stocks.length && !failed.length && !(promo && promo.yesterday)) continue;
            levels.push({ level: L, stocks, failed, promo, changeByCode });
        }
        return levels;
    }

    /**
     * 生成梯队股票chip（两行结构：名称+几天几板 / 身位+板型单字；无数据项整体省略）
     * @param {Object} s 股票（今日池含role，昨日池无role）
     * @param {boolean} roleOn 显示身位
     * @param {boolean} typeOn 显示涨停类型
     * @param {boolean} isFailed 是否未晋级股票（置灰+断标签）
     * @param {Map|null} changeByCode 今日行情映射（未晋级股显示今日涨跌幅）
     * @returns {string} chip HTML
     */
    function ladderChip(s, roleOn, typeOn, isFailed, changeByCode) {
        // tip：尾封时间（TODO15.1由首封改为最后封板时间）+封单，末尾追加成交额/实际换手率
        const turnoverTxt = s.turnover !== null && s.turnover !== undefined ? s.turnover.toFixed(2) + '%' : '--';
        const title = `${s.name} ${s.industry || ''} 尾封${s.lastSealTime || '--'} 封单${FupanData.formatAmount(s.sealFund)} 成交${FupanData.formatAmount(s.amount)} 换手${turnoverTxt}${isFailed ? '（昨日涨停今日未晋级）' : ''}`;
        const l1 = `<span class="fp-chip-l1"><b class="fp-chip-name">${stockLink(s.code, s.name)}</b><i class="fp-chip-stats">${esc(s.stats || '')}</i></span>`;
        let l2 = '';
        if (isFailed) {
            l2 += '<span class="fp-chip-broken" title="昨日涨停今日未晋级">断</span>';
            const chg = changeByCode ? changeByCode.get(s.code) : null;
            if (chg !== null && chg !== undefined) {
                l2 += `<span class="fp-chip-chg ${FupanData.changeClass(chg)}">${FupanData.formatChange(chg)}%</span>`;
            }
        } else if (roleOn && s.role) {
            l2 += roleBadge(s.role);
        }
        if (typeOn && s.limitType && LIMIT_TYPE_MINI[s.limitType]) {
            l2 += `<span class="fp-type-mini ${LIMIT_TYPE_CLASS[s.limitType] || ''}" title="${esc(s.limitType)}">${LIMIT_TYPE_MINI[s.limitType]}</span>`;
        }
        const cls = isFailed ? ' fp-chip-dim' : '';
        return `<span class="fp-ladder-chip2${cls}" title="${esc(title)}">${l1}${l2 ? `<span class="fp-chip-l2">${l2}</span>` : ''}</span>`;
    }

    /**
     * 绑定梯队显示复选框（勾选变化持久化并仅重渲染梯队body）
     * @param {HTMLElement} container tab容器
     * @param {Object} day 单日复盘数据
     * @param {Object|null} prevDay 前一日数据
     */
    function bindLadderControls(container, day, prevDay) {
        const sec = container.querySelector('[data-fp-ladder-section]');
        if (!sec) return;
        const keys = { role: LADDER_ROLE_KEY, type: LADDER_TYPE_KEY, failed: LADDER_FAILED_KEY };
        Object.keys(keys).forEach(k => {
            const cb = sec.querySelector(`[data-fp-ladder-${k}]`);
            if (cb) cb.addEventListener('change', () => {
                FupanData.setSetting(keys[k], cb.checked);
                const body = sec.querySelector('[data-fp-ladder-body]');
                if (body) body.innerHTML = ladderBodyHtml(day, prevDay);
            });
        });
    }

    /**
     * 生成晋级率视图HTML（分板级晋级 + 昨日涨停今日表现）
     * @param {Object} promotion 晋级率数据
     * @returns {string} HTML
     */
    function promotionView(promotion) {
        if (!promotion) return '<div class="fp-empty">暂无晋级数据</div>';
        const overall = promotion.overall || {};
        // 板级排序：1->2, 2->3, ...
        const levels = Object.keys(overall).sort((a, b) => {
            const na = parseInt(a), nb = parseInt(b);
            return na - nb;
        });
        const rows = levels.map(k => {
            const item = overall[k];
            const ratePct = item.rate !== null && item.rate !== undefined ? (item.rate * 100).toFixed(1) : '--';
            const rateCls = (item.rate || 0) >= 0.3 ? 'change-up' : ((item.rate || 0) <= 0.1 ? 'change-down' : '');
            return `
                <tr>
                    <td data-v="${parseInt(k) || 0}">${esc(k.replace('->', '板→'))}板</td>
                    <td data-v="${item.yesterday ?? ''}">${item.yesterday ?? '--'}</td>
                    <td data-v="${item.promoted ?? ''}">${item.promoted ?? '--'}</td>
                    <td class="${rateCls}" data-v="${item.rate ?? ''}">${ratePct}%</td>
                </tr>`;
        }).join('');

        const yp = promotion.yesterdayPerf || {};
        const perfHtml = `
            <div class="fp-stat-grid">
                ${statCard('昨日涨停今日均涨幅', FupanData.formatChange(yp.avgChange) + '%', FupanData.changeClass(yp.avgChange))}
                ${statCard('昨日涨停今日胜率', FupanData.formatRate(yp.winRate))}
                ${statCard('今日晋级', (yp.promoted ?? '--') + '/' + (yp.total ?? '--'))}
            </div>`;

        return `
            <div class="fp-promo-row">
                <div class="fp-promo-table">
                    <div class="table-wrapper">
                        <table class="stock-table">
                            <thead><tr><th>板级</th><th>昨日家数</th><th>晋级家数</th><th>晋级率</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>
                </div>
                <div class="fp-promo-perf">${perfHtml}</div>
            </div>`;
    }

    // ===== 涨跌停：最高板模式周期表（TODO14） =====

    // 统计区间持久化key（近10/22/40个交易日，默认22对齐参考图"22个交易日"口径）
    const MAXBOARD_DAYS_KEY = 'fupan_maxboard_days';
    // 向下显示深度持久化key（TODO23：0=仅最高板（现状），1=同时显示次高板（默认），以此类推）
    const MAXBOARD_DEPTH_KEY = 'fupan_maxboard_depth';
    // renderMaxBoardCycle异步渲染令牌（日期/区间切换时丢弃过期DOM更新，防错乱）
    let maxBoardToken = 0;
    // 被跟踪股票配色（柔和底色+同色描边，同一股票整个周期同色形成阶梯视觉；金色留给最高板高亮）
    const MAXBOARD_COLORS = [
        { bg: 'rgba(96, 165, 250, 0.30)', fg: '#bfdbfe', bd: 'rgba(96, 165, 250, 0.60)' },
        { bg: 'rgba(52, 211, 153, 0.24)', fg: '#a7f3d0', bd: 'rgba(52, 211, 153, 0.55)' },
        { bg: 'rgba(251, 146, 60, 0.26)', fg: '#fed7aa', bd: 'rgba(251, 146, 60, 0.55)' },
        { bg: 'rgba(167, 139, 250, 0.26)', fg: '#ddd6fe', bd: 'rgba(167, 139, 250, 0.55)' },
        { bg: 'rgba(244, 114, 182, 0.24)', fg: '#fbcfe8', bd: 'rgba(244, 114, 182, 0.55)' },
        { bg: 'rgba(250, 204, 21, 0.22)', fg: '#fef08a', bd: 'rgba(250, 204, 21, 0.50)' },
        { bg: 'rgba(45, 212, 191, 0.24)', fg: '#99f6e4', bd: 'rgba(45, 212, 191, 0.55)' },
        { bg: 'rgba(248, 113, 113, 0.24)', fg: '#fecaca', bd: 'rgba(248, 113, 113, 0.55)' }
    ];
    // 星期中文（getDay() 0=周日）
    const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

    /**
     * 日期短标签：M.D 周X（周期表行头，参考图口径）
     * @param {string} dateStr YYYY-MM-DD
     * @returns {string} 如"9.10 周四"
     */
    function mbDateLabel(dateStr) {
        const d = new Date(String(dateStr).replace(/-/g, '/'));
        return (d.getMonth() + 1) + '.' + d.getDate() + ' ' + WEEK_CN[d.getDay()];
    }

    /**
     * 构建最高板模式周期表数据（TODO14）
     * 主流程：取统计区间（近N个交易日）逐日数据 → 每日涨停池最高板个股=被跟踪股票
     *        → 向前回补日期（区间首日个股可能已连板，保证首板诞生可见）
     *        → 被跟踪股票在窗口内全部出现落格（首板→断板整个周期，多周期自然分段）
     * 口径：跟踪最高板及向下depth板（剔除ST，反包个股连板数天然重新计数）；
     *      depth=0即仅最高板（TODO14原口径），参考图脚注
     * @param {string} dateStr 当前交易日 YYYY-MM-DD（区间截止日）
     * @param {number} periodLen 统计区间交易日数
     * @param {number} [depth=0] 向下显示深度（0=仅最高板，1=同时跟踪次高板，以此类推；TODO23）
     * @returns {Promise<Object|null>} {days,rows,cells,dayMax,maxCol,tracked,depth}；无数据返回null
     */
    async function buildMaxBoardData(dateStr, periodLen, depth) {
        if (depth === null || depth === undefined || isNaN(depth)) depth = 0;
        const dates = await FupanData.getAvailableDates();
        const endIdx = dates.indexOf(dateStr);
        if (endIdx < 0) return null;

        // 1. 加载统计区间内每日数据（任一天失败跳过）
        const startIdx = Math.max(0, endIdx - periodLen + 1);
        const days = new Map();
        for (let i = startIdx; i <= endIdx; i++) {
            const d = await FupanData.getDay(dates[i]).catch(() => null);
            if (d) days.set(dates[i], d);
        }
        if (!days.size) return null;

        // 2. 逐日最高板与被跟踪股票（当日最高板可并列多只，全部跟踪；
        //    TODO23：向下深度depth，连板数>=当日最高板-depth的股票均被跟踪，0=仅最高板）
        const isST = s => /ST/i.test(String(s.name || ''));
        const dayMax = new Map();
        const trackedRaw = new Map();   // code -> {code,name,firstDate}
        for (let i = startIdx; i <= endIdx; i++) {
            const dt = dates[i], d = days.get(dt);
            if (!d) continue;
            const pool = (d.ztpool || []).filter(s => !isST(s));
            let mx = 0;
            pool.forEach(s => { const lb = s.lbCount || 1; if (lb > mx) mx = lb; });
            dayMax.set(dt, mx);
            pool.forEach(s => {
                if (mx > 0 && (s.lbCount || 1) >= mx - depth && !trackedRaw.has(s.code)) {
                    trackedRaw.set(s.code, { code: s.code, name: s.name, firstDate: dt });
                }
            });
        }
        if (!trackedRaw.size) return null;

        // 3. 向前回补窗口：区间内最高板高度为maxLB，首日个股最多已连板maxLB天
        let maxLB = 0;
        dayMax.forEach(v => { if (v > maxLB) maxLB = v; });
        for (let i = Math.max(0, startIdx - Math.max(0, maxLB - 1)); i < startIdx; i++) {
            if (days.has(dates[i])) continue;
            const d = await FupanData.getDay(dates[i]).catch(() => null);
            if (d) days.set(dates[i], d);
        }

        // 4. 落格：被跟踪股票在扩展窗口内的每次出现（date -> 板数 -> 股票[]）
        const cells = new Map();
        let firstCellDate = null, maxCol = 0;
        days.forEach((d, dt) => {
            (d.ztpool || []).forEach(s => {
                const t = trackedRaw.get(s.code);
                if (!t) return;
                const lb = s.lbCount || 1;
                if (lb > maxCol) maxCol = lb;
                if (!firstCellDate || dt < firstCellDate) firstCellDate = dt;
                if (!cells.has(dt)) cells.set(dt, new Map());
                const m = cells.get(dt);
                if (!m.has(lb)) m.set(lb, []);
                m.get(lb).push(t);
            });
        });
        if (!cells.size) return null;

        // 5. 展示行：首个单元格日期 ~ 当前交易日，降序（最新在上，参考图口径）
        const rows = [...days.keys()]
            .filter(dt => dt >= firstCellDate && dt <= dateStr)
            .sort((a, b) => (a < b ? 1 : -1));

        // 6. 配色序：按首次成为最高板日期+名称排序分配（同股票全周期同色）
        const tracked = [...trackedRaw.values()].sort((a, b) =>
            a.firstDate < b.firstDate ? -1 : a.firstDate > b.firstDate ? 1
                : a.name.localeCompare(b.name, 'zh-CN'));
        tracked.forEach((t, i) => { t.colorIdx = i; });

        return { days, rows, cells, dayMax, maxCol, tracked, depth };
    }

    /**
     * 周期表单元格HTML（TODO14）
     * 内容：被跟踪股票徽标（当日最高板金框高亮）+ 2板以上的当日该板级晋级率
     * @param {Object|null} day 当日数据（取promotion）
     * @param {number} board 板数（列）
     * @param {Array|null} stocks 该格股票（来自cells）
     * @param {number} dayMaxLb 当日最高板高度
     * @returns {string} td HTML
     */
    function mbCellHtml(day, board, stocks, dayMaxLb) {
        let rateHtml = '';
        if (board >= 2) {
            const pr = (((day || {}).promotion || {}).overall || {})[(board - 1) + '->' + board];
            if (pr && pr.yesterday > 0) {
                const pct = Math.round((pr.rate || 0) * 100);
                rateHtml = `<span class="fp-mb-rate" title="${board - 1}板→${board}板：晋级${pr.promoted}/${pr.yesterday}">${pct}%</span>`;
            }
        }
        if (!stocks || !stocks.length) return `<td class="fp-mb-cell">${rateHtml}</td>`;
        const isMax = board === dayMaxLb;
        const badges = stocks.map(s => {
            const c = MAXBOARD_COLORS[s.colorIdx % MAXBOARD_COLORS.length];
            return `<span class="fp-mb-stock${isMax ? ' fp-mb-max' : ''}" style="background:${c.bg};color:${c.fg};border-color:${c.bd}" title="${esc(s.name)} ${board}板${isMax ? '（当日最高板）' : ''}">${stockLink(s.code, s.name)}</span>`;
        }).join('');
        return `<td class="fp-mb-cell">${badges}${rateHtml}</td>`;
    }

    /**
     * 周期表表格HTML（行=日期降序带周几+当日涨停/跌停数及变化，列=板数）
     * @param {Object} data buildMaxBoardData结果
     * @returns {string} HTML
     */
    function mbTableHtml(data) {
        const colCount = Math.max(data.maxCol, 1);
        const headCells = [];
        for (let b = 1; b <= colCount; b++) headCells.push(`<th>${b}板</th>`);

        const trs = data.rows.map((dt, i) => {
            const day = data.days.get(dt) || {};
            const stats = day.stats || {};
            const prevDay = i + 1 < data.rows.length ? (data.days.get(data.rows[i + 1]) || {}) : null;
            const prevStats = prevDay ? (prevDay.stats || {}) : {};
            /**
             * 涨跌停数变化徽标（较上一交易日；首行无前日不显示）
             */
            const chg = (cur, prev) => {
                if (!prevDay || cur == null || prev == null) return '';
                const dv = cur - prev;
                if (!dv) return '<span class="fp-mb-flat">—</span>';
                return dv > 0 ? `<span class="change-up">↑${dv}</span>` : `<span class="change-down">↓${-dv}</span>`;
            };
            const dayCells = [];
            for (let b = 1; b <= colCount; b++) {
                const stocks = data.cells.has(dt) && data.cells.get(dt).has(b)
                    ? data.cells.get(dt).get(b) : null;
                dayCells.push(mbCellHtml(day, b, stocks, data.dayMax.get(dt) || 0));
            }
            return `<tr>
                <td class="fp-mb-date">${mbDateLabel(dt)}</td>
                <td class="fp-mb-num">${stats.ztCount ?? '--'} ${chg(stats.ztCount, prevStats.ztCount)}</td>
                <td class="fp-mb-num">${stats.dtCount ?? '--'} ${chg(stats.dtCount, prevStats.dtCount)}</td>
                ${dayCells.join('')}
            </tr>`;
        }).join('');

        const depth = data.depth || 0;
        const trackNote = depth > 0
            ? `跟踪各交易日最高板及向下${depth}板（次高板等）个股（剔除ST，反包连板数重新计数）`
            : '仅跟踪各交易日最高板个股（剔除ST，反包连板数重新计数）';
        return `
            <div class="table-wrapper fp-mb-wrap">
                <table class="stock-table fp-mb-table" data-no-sort="1">
                    <thead><tr>
                        <th class="fp-mb-date">日期</th>
                        <th title="当日涨停数（较上一交易日变化）">涨停</th>
                        <th title="当日跌停数（较上一交易日变化）">跌停</th>
                        ${headCells.join('')}
                    </tr></thead>
                    <tbody>${trs}</tbody>
                </table>
            </div>
            <p class="fp-mb-note">${trackNote}；同色徽标为同一股票的完整连板周期（首板→断板）；金框=当日最高板；2板以上格内小字为当日该板级晋级率。</p>`;
    }

    /**
     * 渲染最高板模式周期表（TODO14）：区间选择（持久化）+ 区间摘要 + 甘特式表格
     * TODO23：新增向下深度选择（持久化，默认1=同时显示次高板，0=仅最高板）
     * @param {HTMLElement} container 涨跌停tab容器
     * @param {string} dateStr 当前交易日 YYYY-MM-DD
     */
    async function renderMaxBoardCycle(container, dateStr) {
        const token = ++maxBoardToken;
        const body = container.querySelector('[data-fp-mb-body]');
        const rangeEl = container.querySelector('[data-fp-mb-range]');
        const sel = container.querySelector('[data-fp-mb-days]');
        const depthSel = container.querySelector('[data-fp-mb-depth]');
        if (!body) return;

        // 区间/深度选择（onchange属性赋值避免重渲染时重复绑定）
        const periodLen = Number(FupanData.getSetting(MAXBOARD_DAYS_KEY, 22)) || 22;
        const depth = Math.max(0, Number(FupanData.getSetting(MAXBOARD_DEPTH_KEY, 1)) || 0);
        if (sel) {
            sel.value = String(periodLen);
            sel.onchange = () => {
                FupanData.setSetting(MAXBOARD_DAYS_KEY, Number(sel.value));
                renderMaxBoardCycle(container, dateStr).catch(() => { });
            };
        }
        if (depthSel) {
            depthSel.value = String(depth);
            depthSel.onchange = () => {
                FupanData.setSetting(MAXBOARD_DEPTH_KEY, Number(depthSel.value));
                renderMaxBoardCycle(container, dateStr).catch(() => { });
            };
        }

        const data = await buildMaxBoardData(dateStr, periodLen, depth);
        if (token !== maxBoardToken) return;   // 过期渲染丢弃
        if (!data) {
            if (rangeEl) rangeEl.innerHTML = '<span class="fp-empty">区间内无涨停数据</span>';
            body.innerHTML = '<div class="fp-empty">暂无最高板周期数据（区间内无涨停记录）</div>';
            return;
        }

        // 区间摘要：M.D–M.D 连板高度 · N个交易日 · 当前高度X板·个股名（深度>0时附深度提示）
        const first = data.rows[data.rows.length - 1];
        const curMax = data.dayMax.get(dateStr) || 0;
        const curStocks = data.cells.has(dateStr) && data.cells.get(dateStr).has(curMax)
            ? data.cells.get(dateStr).get(curMax).map(s => s.name).join('、') : '';
        if (rangeEl) {
            rangeEl.innerHTML = `${mbDateLabel(first).split(' ')[0]}–${mbDateLabel(dateStr)} 连板高度 · ${data.rows.length}个交易日`
                + (depth > 0 ? ` · 深度${depth}` : '')
                + (curMax ? ` · 高度${curMax}板${curStocks ? '·' + esc(curStocks) : ''}` : '');
        }
        body.innerHTML = mbTableHtml(data);

        // TODO31：列设置（周期表=日期+涨停+跌停+N个板级列，周期拉长后超7列；
        // 板级列key按th文本"1板".."N板"稳定，周期/深度调整列数变化时配置仍按列名匹配；
        // 板级数≤4时总列数不足8列，apply自动不启用并清理齿轮；齿轮插日期列并锁定）
        const mbTable = body.querySelector('table.stock-table');
        if (mbTable) {
            TableColSettings.apply(mbTable, { key: 'fp_max_board', lockKeys: ['日期'] });
        }
    }

    // ===== 子tab4：评分预测 =====

    // ===== 评分预测：预测回溯模型方案（TODO13.2） =====

    // 方案id → 展示名（current/initial恒可用；ybest/d3best/d5best依赖回测周期数据）
    const SCHEME_LABELS = { current: '当前方案', ybest: '昨日最准', d3best: '3日最准', d5best: '5日最准', initial: '初始' };

    // 当前选中的方案tab（会话内状态；不持久化，按需求默认"昨日最准"）
    let activeSchemeId = 'ybest';
    // 方案计算缓存（视图日期+当前方案配置 → 5方案结果），切tab不重算调优
    let schemeCache = { key: '', result: null };
    // renderScore异步渲染令牌（旧渲染未完成时丢弃过期DOM更新，防止错乱）
    let scoreRenderToken = 0;

    /**
     * 构建5种模型方案与回测命中率（TODO13.2.1）
     * 主流程：以当前方案为基准 → 加载昨日/近3日/近5日回测周期（预测日评分vs次日实际结果）
     *        → 爬山调优得昨日/3日/5日最准方案 → 计算各方案在3窗口上的Top5命中率
     * 回测周期定义：第i交易日预测Top5，第i+1交易日涨停池中连板数更高=命中
     * @param {string} dateStr 当前交易日 YYYY-MM-DD（回测周期截止日，即"今日"视角）
     * @returns {Promise<{base:Object, cycles:{d1:Array,d3:Array,d5:Array},
     *                    schemes:{current:Object,ybest:Object|null,d3best:Object|null,d5best:Object|null,initial:Object}}>}
     */
    async function buildSchemes(dateStr) {
        const saved = FupanScoring.getSavedConfig();
        const base = saved ? FupanScoring.cloneConfig(saved) : FupanScoring.defaultConfig();
        // 缓存key含黑名单（TODO24.5：checkVeto重算时读黑名单，黑名单变化需重新调优）
        const key = dateStr + '|' + JSON.stringify([base.weights, base.veto, base.advice, FupanScoring.getBlacklist(), FupanScoring.getWhitelist()]);
        if (schemeCache.key === key && schemeCache.result) return schemeCache.result;

        const result = { base, cycles: { d1: [], d3: [], d5: [] }, schemes: {} };
        const dates = await FupanData.getAvailableDates();
        const idx = dates.indexOf(dateStr);
        if (idx > 0) {
            /**
             * 加载回测周期[from..to]（周期=预测日数据+次日结果数据，任一缺失或无涨停池则跳过）
             */
            const loadCycles = async (from, to) => {
                const arr = [];
                for (let i = Math.max(0, from); i <= to; i++) {
                    const day = await FupanData.getDay(dates[i]).catch(() => null);
                    const next = i + 1 < dates.length
                        ? await FupanData.getDay(dates[i + 1]).catch(() => null) : null;
                    if (day && next && (day.ztpool || []).length) arr.push({ day, next });
                }
                return arr;
            };
            result.cycles.d1 = await loadCycles(idx - 1, idx - 1);
            result.cycles.d3 = await loadCycles(idx - 3, idx - 1);
            result.cycles.d5 = await loadCycles(idx - 5, idx - 1);
        }

        /**
         * 配置在3个回测窗口上的命中率（方案对比表数据源）
         */
        const accAll = config => ({
            d1: FupanScoring.evalSchemeAccuracy(result.cycles.d1, config),
            d3: FupanScoring.evalSchemeAccuracy(result.cycles.d3, config),
            d5: FupanScoring.evalSchemeAccuracy(result.cycles.d5, config)
        });
        /**
         * 调优结果包装（深拷贝防引用共享，附3窗口命中率）
         */
        const wrapOpt = opt => ({ config: FupanScoring.cloneConfig(opt.config), acc: accAll(opt.config) });

        result.schemes.current = { config: FupanScoring.cloneConfig(base), acc: accAll(base) };
        const initialCfg = FupanScoring.defaultConfig();
        result.schemes.initial = { config: initialCfg, acc: accAll(initialCfg) };
        result.schemes.ybest = result.cycles.d1.length ? wrapOpt(FupanScoring.optimizeScheme(result.cycles.d1, base)) : null;
        result.schemes.d3best = result.cycles.d3.length ? wrapOpt(FupanScoring.optimizeScheme(result.cycles.d3, base)) : null;
        result.schemes.d5best = result.cycles.d5.length ? wrapOpt(FupanScoring.optimizeScheme(result.cycles.d5, base)) : null;

        schemeCache = { key, result };
        return result;
    }

    /**
     * 渲染评分预测tab（TODO13.2重构）
     * 主流程：配置状态条 → 工具栏（阈值设置/备份导出/导入备份）→ 阈值面板
     *        → 预测回溯方案区（本日预测准确率 + 方案tab + 方案body + 方案对比表）→ 近5日回测
     * @param {HTMLElement} container 容器
     * @param {Object} day 单日复盘数据
     * @param {string} dateStr 当前交易日 YYYY-MM-DD
     */
    async function renderScore(container, day, dateStr) {
        const token = ++scoreRenderToken;
        const config = FupanScoring.getSavedConfig();
        const hasCustom = config && !FupanScoring.isDefaultConfig(config);
        const active = hasCustom && FupanScoring.isActiveFor(config, dateStr);
        // TODO24.5：黑名单席位非空时强制前端重算（黑名单净买入一票否决仅在重算中生效）
        const blActive = (FupanScoring.hasBlacklist() || FupanScoring.hasWhitelist());

        // 0. 配置状态条（已配置自定义阈值/黑名单时提示生效状态）
        let configBanner = '';
        const blN = FupanScoring.getBlacklist().length;
        const wlN = FupanScoring.getWhitelist().length;
        const blTxt = blN ? `黑名单席位${blN}个生效中（净买入触发一票否决）` : '';
        const wlTxt = wlN ? `白名单席位${wlN}个生效中（净买入加分封顶4.5）` : '';
        const seatTxt = (blTxt + (blTxt && wlTxt ? '；' : '') + wlTxt);
        if (active && blActive) {
            configBanner = `<div class="fp-config-banner">自定义阈值生效中（生效于 ${esc(config.effectiveDate)}，本页评分为前端按自定义阈值重算）；${seatTxt}</div>`;
        } else if (active) {
            configBanner = `<div class="fp-config-banner">自定义阈值生效中（生效于 ${esc(config.effectiveDate)}，本页评分为前端按自定义阈值重算）</div>`;
        } else if (hasCustom && blActive) {
            configBanner = `<div class="fp-config-banner fp-config-muted">已配置自定义阈值（生效于 ${esc(config.effectiveDate)}），本日早于生效日，阈值不参与本页重算；${seatTxt}</div>`;
        } else if (hasCustom) {
            configBanner = `<div class="fp-config-banner fp-config-muted">已配置自定义阈值（生效于 ${esc(config.effectiveDate)}），本日早于生效日，展示采集端原始评分</div>`;
        } else if (blActive) {
            configBanner = `<div class="fp-config-banner">${seatTxt}，本页评分为前端重算</div>`;
        }

        container.innerHTML = `
            ${configBanner}
            <div class="fp-score-toolbar">
                <button class="fp-cfg-toggle" data-fp-cfg-toggle title="微调当前方案参数（维度权重/一票否决/建议分级）">⚙ 阈值设置</button>
                <button class="fp-cfg-toggle" data-fp-blacklist-btn title="配置龙虎榜黑名单席位：黑名单席位净买入的股票评分一票否决">🚫 黑名单${blN ? `(${blN})` : ''}</button>
                <button class="fp-cfg-toggle" data-fp-whitelist-btn title="TODO25.1：龙虎榜白名单席位净买入加分（硬编码格局席位+用户自定义，封顶4.5）">⭐ 白名单${wlN ? `(${wlN})` : ''}</button>
                <button class="fp-cfg-toggle" data-fp-dept-btn title="查看龙虎榜营业部数据缓存（当日龙虎榜营业部 + 全量营业部分页）">🏢 营业部</button>
                <button class="fp-cfg-toggle" data-fp-export title="当前方案参数导出为JSON备份文件到本地">💾 备份导出</button>
                <button class="fp-cfg-toggle" data-fp-import-btn title="从本地JSON备份文件导入方案参数">📂 导入备份</button>
                <input type="file" accept=".json,application/json" data-fp-import-file style="display:none">
            </div>
            <div data-fp-cfg-panel style="display:none"></div>
            <!-- TODO26.3：统一龙虎榜席位管理面板（tab切换：黑名单/白名单/营业部），原 data-fp-blacklist-panel 升级 -->
            <div data-fp-seat-panel style="display:none"></div>
            ${section('预测回溯（模型方案）', `
                <div data-fp-acc-line><div class="fp-empty">本日预测准确率计算中...</div></div>
                <div data-fp-scheme-tabs></div>
                <div data-fp-scheme-body><div class="fp-empty">模型方案调优计算中...</div></div>
                <div data-fp-scheme-compare></div>
            `)}
            ${section('近5日回测（Top5晋级正确率）', '<div data-fp-backtest><div class="fp-empty">回测计算中...</div></div>')}`;

        bindScoreToolbar(container, day, dateStr);

        // 阈值设置面板（当前方案微调入口，展开状态持久化）
        const panel = container.querySelector('[data-fp-cfg-panel]');
        if (FupanData.getSetting('fupan_score_cfg_open', false)) panel.style.display = '';
        await renderCfgPanel(panel, container, day, dateStr);

        // TODO26.3：席位管理面板（原 fp-blacklist-panel 升级为 fp-seat-panel tab 面板，展开状态持久化，记忆上次 tab）
        const seatPanel = container.querySelector('[data-fp-seat-panel]');
        if (FupanData.getSetting('fupan_score_bl_open', false)) {
            seatPanel.style.display = '';
            const lastTab = FupanData.getSetting('fupan_seat_last_tab', 'blacklist');
            renderSeatPanel(seatPanel, container, day, dateStr, lastTab);
        }

        // 异步1：本日预测准确率（T+1结果已出时显示当时评分的准确率，TODO13.2.1）
        renderDayAccuracy(container.querySelector('[data-fp-acc-line]'), day, dateStr)
            .catch(e => {
                const b = container.querySelector('[data-fp-acc-line]');
                if (b) b.innerHTML = '<div class="fp-empty">本日预测准确率计算失败: ' + esc(e.message) + '</div>';
            });

        // 异步2：模型方案区（昨日/3日/5日最准方案自动调优后渲染tab+body+对比表）
        buildSchemes(dateStr)
            .then(schemes => {
                if (token !== scoreRenderToken) return;  // 过期渲染丢弃
                renderSchemeArea(container, day, dateStr, schemes);
            })
            .catch(e => {
                const b = container.querySelector('[data-fp-scheme-body]');
                if (b) b.innerHTML = '<div class="fp-empty">方案调优失败: ' + esc(e.message) + '</div>';
            });

        // 异步3：近5日回测
        renderBacktest(container.querySelector('[data-fp-backtest]'), dateStr)
            .catch(e => {
                const box = container.querySelector('[data-fp-backtest]');
                if (box) box.innerHTML = `<div class="error"><span>回测计算失败: ${esc(e.message)}</span></div>`;
            });
    }

    /**
     * 绑定评分tab工具栏（阈值设置 / 席位管理tab / 方案备份导出 / 导入备份）
     * TODO26.3：原 fp-blacklist-panel 升级为 tab 式 fp-seat-panel（blacklist/whitelist/departments）
     * @param {HTMLElement} container tab容器
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     */
    function bindScoreToolbar(container, day, dateStr) {
        const cfgPanel = container.querySelector('[data-fp-cfg-panel]');
        const seatPanel = container.querySelector('[data-fp-seat-panel]');
        container.querySelector('[data-fp-cfg-toggle]').addEventListener('click', () => {
            const show = cfgPanel.style.display === 'none';
            cfgPanel.style.display = show ? '' : 'none';
            FupanData.setSetting('fupan_score_cfg_open', show);
        });
        /** TODO26.3：席位管理三按钮共用同一 tab 面板，initialTab 控制初始定位 */
        const openSeatPanel = (initialTab) => {
            seatPanel.style.display = '';
            cfgPanel.style.display = 'none';
            FupanData.setSetting('fupan_score_cfg_open', false);
            renderSeatPanel(seatPanel, container, day, dateStr, initialTab);
        };
        container.querySelector('[data-fp-blacklist-btn]').addEventListener('click',
            () => openSeatPanel('blacklist'));
        container.querySelector('[data-fp-whitelist-btn]').addEventListener('click',
            () => openSeatPanel('whitelist'));
        container.querySelector('[data-fp-dept-btn]').addEventListener('click',
            () => openSeatPanel('departments'));
        container.querySelector('[data-fp-export]').addEventListener('click', exportSchemeBackup);
        const fileInput = container.querySelector('[data-fp-import-file]');
        container.querySelector('[data-fp-import-btn]').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', () => {
            importSchemeBackup(fileInput.files[0], container, day, dateStr);
            fileInput.value = '';
        });
    }

    /**
     * 当前方案备份导出（TODO13.2.3：JSON文件下载到本地）
     */
    function exportSchemeBackup() {
        const saved = FupanScoring.getSavedConfig();
        const config = saved ? FupanScoring.cloneConfig(saved) : FupanScoring.defaultConfig();
        const payload = {
            app: 'dailystock',
            type: 'fupan_score_scheme',
            name: '当前方案',
            exportedAt: new Date().toISOString(),
            config
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'fupan评分方案备份_' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    /**
     * 方案备份导入（TODO13.2.3：格式校验 → 规范化钳制 → 二次确认 → 设为当前方案）
     * 主流程：读取JSON → 校验type与配置结构 → normalizeConfig数值钳制 → confirm → 保存并重渲染
     * @param {File|null} file 备份文件
     * @param {HTMLElement} container tab容器
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     */
    async function importSchemeBackup(file, container, day, dateStr) {
        if (!file) return;
        let obj;
        try {
            obj = JSON.parse(await file.text());
        } catch (e) {
            alert('导入失败：文件不是合法JSON（' + e.message + '）');
            return;
        }
        const cfg = obj && obj.type === 'fupan_score_scheme' && obj.config
            && obj.config.weights && obj.config.veto && obj.config.advice ? obj.config : null;
        if (!cfg) {
            alert('导入失败：不是本系统导出的评分方案备份文件');
            return;
        }
        const normalized = FupanScoring.normalizeConfig({
            effectiveDate: /^\d{4}-\d{2}-\d{2}$/.test(String(cfg.effectiveDate || ''))
                ? cfg.effectiveDate : dateStr,
            weights: cfg.weights, veto: cfg.veto, advice: cfg.advice
        });
        const sum = Object.keys(normalized.weights).reduce((a, k) => a + Number(normalized.weights[k]), 0);
        if (!window.confirm('导入方案备份为当前方案？\n导出时间：' + (obj.exportedAt || '--')
            + '\n权重合计：' + sum + '（默认100）\n生效日期：' + normalized.effectiveDate
            + '\n（生效日之前的评分展示不受影响）')) return;
        FupanScoring.saveConfig(normalized);
        renderScore(container, day, dateStr);
    }

    /**
     * 本日预测准确率（TODO13.2.1：T+1结果获取到后，再次打开T日数据时显示当时评分对应的准确率）
     * @param {HTMLElement} box 容器
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     */
    async function renderDayAccuracy(box, day, dateStr) {
        if (!box) return;
        const dates = await FupanData.getAvailableDates();
        const idx = dates.indexOf(dateStr);
        if (idx < 0 || idx + 1 >= dates.length) {
            box.innerHTML = '<div class="fp-empty">本日为最新交易日，T+1结果未出，暂无法验证预测准确率</div>';
            return;
        }
        const next = await FupanData.getDay(dates[idx + 1]).catch(() => null);
        if (!next) {
            box.innerHTML = '<div class="fp-empty">次日（' + esc(dates[idx + 1]) + '）数据缺失，暂无法验证预测准确率</div>';
            return;
        }
        /**
         * Top5次日晋级判定（✓晋级/✗未晋级）
         */
        const judge = top5 => (top5 || []).map(s => {
            const ns = (next.ztpool || []).find(x => x.code === s.code);
            return { name: s.name, ok: !!(ns && (ns.lbCount || 1) > (s.lbCount || 1)) };
        });
        const storedR = judge((day.scores || {}).top5);
        const hits = storedR.filter(x => x.ok).length;
        const chips = storedR.map(x =>
            `<span class="fp-bt-stock ${x.ok ? 'fp-bt-ok' : 'fp-bt-miss'}" title="${esc(x.name)}：${x.ok ? '次日晋级' : '次日未晋级'}">${esc(x.name)}${x.ok ? '✓' : '✗'}</span>`).join('');
        // 自定义阈值/黑名单生效时，附当前方案重算Top5的准确率对比
        // （TODO24.5：黑名单非空但阈值未生效时按默认参数重算，仅应用黑名单否决）
        const config = FupanScoring.getSavedConfig();
        const hasCustom = config && !FupanScoring.isDefaultConfig(config);
        const cfgActive = hasCustom && FupanScoring.isActiveFor(config, dateStr);
        let curHtml = '';
        if (cfgActive || (FupanScoring.hasBlacklist() || FupanScoring.hasWhitelist())) {
            const cfg = cfgActive ? config : FupanScoring.defaultConfig();
            const curR = judge(FupanScoring.rescoreDay(day, cfg).top5);
            curHtml = ` · 当前方案 <b>${curR.filter(x => x.ok).length}/${curR.length}</b>`;
        }
        box.innerHTML = `
            <div class="fp-acc-line">
                <span class="fp-acc-title">${esc(dateStr)} 预测 vs ${esc(dates[idx + 1])} 结果（T+1已出）：</span>
                <span>当时落盘Top5 <b>${hits}/${storedR.length}</b>${curHtml}</span>
                <span class="fp-bt-detail">${chips || '--'}</span>
            </div>`;
    }

    /**
     * 渲染模型方案区（tab栏 + 方案body + 方案对比表；tab切换仅重渲染本区域）
     * @param {HTMLElement} container tab容器
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     * @param {Object} schemes buildSchemes结果
     */
    function renderSchemeArea(container, day, dateStr, schemes) {
        const S = schemes.schemes;
        // 选中方案回退：默认昨日最准（TODO13.2.4），不可用时回退当前方案
        if (!S[activeSchemeId]) activeSchemeId = 'ybest';
        if (!S[activeSchemeId]) activeSchemeId = 'current';
        renderSchemeTabs(container.querySelector('[data-fp-scheme-tabs]'), schemes);
        renderSchemeBody(container.querySelector('[data-fp-scheme-body]'), day, dateStr, schemes);
        renderSchemeCompare(container.querySelector('[data-fp-scheme-compare]'), schemes);

        // tab切换（重渲染整个方案区）
        container.querySelectorAll('[data-scheme]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (btn.dataset.scheme === activeSchemeId) return;
                activeSchemeId = btn.dataset.scheme;
                renderSchemeArea(container, day, dateStr, schemes);
            });
        });
        // 方案应用/恢复按钮
        bindSchemeActions(container, day, dateStr, schemes);
    }

    /**
     * 渲染方案tab栏（当前方案与昨日最准一致时标注"=昨日最准"，TODO13.2.4）
     * @param {HTMLElement} tabsBox tab容器
     * @param {Object} schemes buildSchemes结果
     */
    function renderSchemeTabs(tabsBox, schemes) {
        if (!tabsBox) return;
        const S = schemes.schemes;
        const curEqY = S.ybest && FupanScoring.configsEqual(S.current.config, S.ybest.config);
        const items = [{
            id: 'current', label: '当前方案', badge: curEqY ? '=昨日最准' : '', rate: null,
            title: '用户当前生效配置（含手动微调）'
        }];
        if (S.ybest) items.push({
            id: 'ybest', label: '昨日最准', badge: '', rate: S.ybest.acc.d1,
            title: '以上一交易日预测vs当日实际结果自动调优'
        });
        if (S.d3best) items.push({
            id: 'd3best', label: '3日最准', badge: '', rate: S.d3best.acc.d3,
            title: '以近3个交易日预测vs实际结果自动调优'
        });
        if (S.d5best) items.push({
            id: 'd5best', label: '5日最准', badge: '', rate: S.d5best.acc.d5,
            title: '以近5个交易日预测vs实际结果自动调优'
        });
        items.push({
            id: 'initial', label: '初始', badge: '', rate: null,
            title: '系统默认参数（与采集端落盘评分一致）'
        });
        tabsBox.innerHTML = items.map(it => `
            <button class="fp-scheme-tab${it.id === activeSchemeId ? ' active' : ''}" data-scheme="${it.id}" title="${esc(it.title)}">
                ${esc(it.label)}${it.rate && it.rate.rate !== null ? `<i>${Math.round(it.rate.rate * 100)}%</i>` : ''}${it.badge ? `<em>${esc(it.badge)}</em>` : ''}
            </button>`).join('');
    }

    /**
     * 按方案id取当日评分结果
     * 当前方案走生效日机制（生效日起前端重算，之前用采集端落盘评分）；
     * 初始方案=采集端落盘评分；昨日/3日/5日最准=方案参数下视图时what-if重算
     * @param {string} id 方案id
     * @param {Object} schemes buildSchemes结果
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     * @returns {Object} 与后端scores同构 {model, weights, top5, vetoed, all}
     */
    function scoresForScheme(id, schemes, day, dateStr) {
        if (id === 'current') {
            const saved = FupanScoring.getSavedConfig();
            const hasCustom = saved && !FupanScoring.isDefaultConfig(saved);
            const cfgActive = hasCustom && FupanScoring.isActiveFor(saved, dateStr);
            // TODO24.5：黑名单席位非空时也走前端重算（黑名单净买入否决仅在重算中生效）；
            // 阈值未生效（早于生效日/未配置）时按默认参数重算，仅应用黑名单否决
            if (cfgActive) return FupanScoring.rescoreDay(day, saved);
            if ((FupanScoring.hasBlacklist() || FupanScoring.hasWhitelist())) return FupanScoring.rescoreDay(day, FupanScoring.defaultConfig());
            return day.scores || {};
        }
        if (id === 'initial') return day.scores || {};
        const sc = schemes.schemes[id];
        return sc ? FupanScoring.rescoreDay(day, sc.config) : (day.scores || {});
    }

    /**
     * 方案信息条HTML（描述 + 权重调整摘要 + 3窗口命中率 + 操作按钮）
     * @param {string} id 方案id
     * @param {Object} schemes buildSchemes结果
     * @param {string} dateStr 当前交易日
     * @returns {string} HTML
     */
    function schemeInfoHtml(id, schemes, dateStr) {
        const S = schemes.schemes;
        const accChip = a => (a && a.rate !== null)
            ? `${a.hits}/${a.total}（${Math.round(a.rate * 100)}%）` : '--';
        const accRow = sc => sc
            ? `昨日 ${accChip(sc.acc.d1)} · 近3日 ${accChip(sc.acc.d3)} · 近5日 ${accChip(sc.acc.d5)}` : '';
        if (id === 'current') {
            const saved = FupanScoring.getSavedConfig();
            const isDefault = !saved || FupanScoring.isDefaultConfig(saved);
            const blN = FupanScoring.getBlacklist().length;
            const eqY = S.ybest && FupanScoring.configsEqual(S.current.config, S.ybest.config);
            // 副标题：默认/自定义参数 + 黑名单状态（TODO24.5）
            const sub = (isDefault ? '默认参数（未自定义）' : '自定义参数，生效于 ' + esc(saved.effectiveDate))
                + (blN ? `；黑名单席位${blN}个生效中` : '');
            return `
                <div class="fp-scheme-info">
                    <div class="fp-scheme-desc">
                        <b>当前方案</b>${eqY ? '<span class="fp-scheme-eq">= 昨日最准</span>' : ''}
                        <span class="fp-scheme-sub">${sub}</span>
                        <span class="fp-scheme-acc">回测命中：${accRow(S.current)}</span>
                    </div>
                    <div class="fp-scheme-actions">
                        <button class="fp-scheme-btn" data-scheme-reset title="清除自定义阈值，恢复系统默认参数">恢复为初始方案</button>
                    </div>
                </div>`;
        }
        if (id === 'initial') {
            return `
                <div class="fp-scheme-info">
                    <div class="fp-scheme-desc">
                        <b>初始方案</b>
                        <span class="fp-scheme-sub">系统默认参数，与采集端落盘评分一致</span>
                        <span class="fp-scheme-acc">回测命中：${accRow(S.initial)}</span>
                    </div>
                    <div class="fp-scheme-actions">
                        <button class="fp-scheme-btn" data-scheme-apply data-scheme-id="initial">设为当前方案</button>
                    </div>
                </div>`;
        }
        // 自动调优方案（昨日/3日/5日最准）
        const sc = S[id];
        const winLabel = { ybest: '上一交易日', d3best: '近3个交易日', d5best: '近5个交易日' }[id];
        const optAcc = { ybest: sc.acc.d1, d3best: sc.acc.d3, d5best: sc.acc.d5 }[id];
        // 权重调整摘要（相对当前方案的增减）
        const diffs = Object.keys(SCORE_DIM_LABELS)
            .filter(k => Number(sc.config.weights[k]) !== Number(schemes.base.weights[k]))
            .map(k => {
                const d = Number(sc.config.weights[k]) - Number(schemes.base.weights[k]);
                return SCORE_DIM_LABELS[k] + (d > 0 ? '+' : '') + d;
            });
        const diffTxt = diffs.length ? '权重调整：' + diffs.join('、') : '权重无调整（与当前方案一致）';
        return `
            <div class="fp-scheme-info">
                <div class="fp-scheme-desc">
                    <b>${SCHEME_LABELS[id]}</b>
                    <span class="fp-scheme-sub">以当前方案为起点，按${winLabel}预测vs实际结果爬山调优（仅调权重，否决/分级不变）</span>
                    <span class="fp-scheme-acc">调优窗口命中：${accChip(optAcc)} · 全窗口：${accRow(sc)} · ${esc(diffTxt)}</span>
                </div>
                <div class="fp-scheme-actions">
                    <button class="fp-scheme-btn" data-scheme-apply data-scheme-id="${id}">设为当前方案</button>
                </div>
            </div>`;
    }

    /**
     * 渲染方案body（方案信息条 + Top5卡片 + 全量评分表 + 模型说明，随选中方案联动）
     * @param {HTMLElement} bodyBox body容器
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     * @param {Object} schemes buildSchemes结果
     */
    function renderSchemeBody(bodyBox, day, dateStr, schemes) {
        if (!bodyBox) return;
        const id = activeSchemeId;
        const scores = scoresForScheme(id, schemes, day, dateStr);
        const top5 = scores.top5 || [];
        const weights = scores.weights || {};
        // 当前方案视图是否为前端重算（自定义阈值生效 或 黑名单非空，TODO24.5）
        const isCustomView = id === 'current'
            && (() => {
                const saved = FupanScoring.getSavedConfig();
                const cfgActive = saved && !FupanScoring.isDefaultConfig(saved)
                    && FupanScoring.isActiveFor(saved, dateStr);
                return cfgActive || (FupanScoring.hasBlacklist() || FupanScoring.hasWhitelist());
            })();

        // 1. 方案信息条
        const info = schemeInfoHtml(id, schemes, dateStr);

        // 2. Top5卡片（龙虎榜信息从ztpool按code关联）
        const lhbByCode = new Map(
            ((day.ztpool) || []).filter(x => x.lhb).map(x => [x.code, x.lhb]));
        const cardsHtml = top5.length
            ? `<h4 class="fp-chart-title">Top5 关注标的（次日竞价参考）</h4>
               <div class="fp-top5-row">${top5.map((s, i) => top5Card(s, weights, i, lhbByCode.get(s.code))).join('')}</div>`
            : '<div class="fp-empty">当日无评分标的</div>';

        // 3. 全量评分表（TODO26.2 新增板数列；被否决的标的带否决标记；龙虎榜列从ztpool关联）
        const allScores = scores.all || [];
        const allRows = allScores.map(s => `
            <tr>
                <td>${stockLink(s.code, s.name)}${s.dragon ? ' <span class="fp-dragon-badge" title="高位断板日的1~3板接班候选（板块身位分已加成）">未来龙头</span>' : ''}</td>
                <td class="col-code">${esc(s.code)}</td>
                <td>${s.lbCount}</td>
                <td class="fp-score-total ${scoreClass(s.score)}">${s.score ?? '--'}</td>
                <td data-v="${s.probability !== null && s.probability !== undefined ? (s.probability * 100).toFixed(1) : ''}">${s.probability !== null && s.probability !== undefined ? (s.probability * 100).toFixed(1) + '%' : '--'}</td>
                <td data-v="${lhbByCode.has(s.code) && lhbByCode.get(s.code).onList ? (lhbByCode.get(s.code).netBuy || 0) : ''}">${lhbCell(lhbByCode.get(s.code), s.code)}</td>
                <td>${s.veto ? `<span class="fp-veto-badge" title="${esc(s.veto)}">否决</span>` : '<span class="fp-pass-badge">通过</span>'}</td>
            </tr>`).join('');
        const allTable = allRows ? `
            <h4 class="fp-chart-title">全量评分（${allScores.length}只）</h4>
            <div class="table-wrapper">
                <table class="stock-table fp-score-table">
                    <thead><tr><th>名称</th><th>代码</th><th title="连板天数（首板=1）">连板</th><th>总分</th><th>晋级概率</th><th title="龙虎榜净买额（亿元）">龙虎榜</th><th>否决</th></tr></thead>
                    <tbody>${allRows}</tbody>
                </table>
            </div>` : '<div class="fp-empty">暂无数据</div>';

        // 4. 模型说明（权重随选中方案联动）
        const dimCount = Object.keys(SCORE_DIM_LABELS).length;
        const weightRows = Object.keys(SCORE_DIM_LABELS).map(k => `
            <tr><td>${SCORE_DIM_LABELS[k]}</td><td>${weights[k] ?? '--'}</td></tr>`).join('');
        const weightSum = Object.keys(SCORE_DIM_LABELS)
            .reduce((a, k) => a + (Number(weights[k]) || 0), 0);
        const modelHtml = `
            <h4 class="fp-chart-title">模型说明</h4>
            <div class="fp-model-row">
                <div class="fp-model-weights">
                    <h4 class="fp-chart-title">${dimCount}维权重（满分${weightSum}）${isCustomView ? '<span class="fp-custom-badge">自定义</span>' : ''}</h4>
                    <div class="table-wrapper">
                        <table class="stock-table">
                            <thead><tr><th>维度</th><th>满分</th></tr></thead>
                            <tbody>${weightRows}</tbody>
                        </table>
                    </div>
                </div>
                <div class="fp-model-desc">
                    <h4 class="fp-chart-title">评分说明</h4>
                    <ul class="fp-model-tips">
                        <li>评分为收盘后基于当日涨停数据+龙虎榜的静态计算，供次日竞价参考</li>
                        <li>涨停活跃度：近40自然日涨停次数越多得分越高（资金记忆）</li>
                        <li>封板质量：封成比、首封时间、开板次数综合（权重最高18分）</li>
                        <li>板类型：换手板提分（筹码交换充分），连续一字板降分（断层易A杀）</li>
                        <li>龙虎榜（v2新增）：上榜净买强度+席位画像（机构净买加分/拉萨散户接盘减分/上塘路等砸盘席位买入减分），未上榜中性9分</li>
                        <li>未来龙头（TODO24.4）：高位断板日的1~3板接班候选（板块效应强或封板早+板型健康），板块身位分加成</li>
                        <li>一票否决：触发性价比过低、情绪冰点加速、严重异动风险（10日100%/30日200%）等条件时直接否决且晋级概率归0</li>
                        <li>晋级概率：基于评分与同板级历史晋级率的估算，非精确预测</li>
                        <li>预测回溯（TODO13.2）：昨日/3日/5日最准方案按历史预测vs实际结果自动调权，可一键设为当前方案</li>
                        <li>阈值自定义：点击"阈值设置"可微调当前方案，自生效日起前端重算，生效日之前保留采集端评分</li>
                    </ul>
                </div>
            </div>`;

        bodyBox.innerHTML = info + cardsHtml + allTable + modelHtml;

        // Top5卡片雷达图挂载（卡片模板中预留容器）
        bodyBox.querySelectorAll('[data-fp-radar]').forEach(box => {
            const idx = parseInt(box.dataset.fpRadar);
            const s = top5[idx];
            if (s) box.appendChild(radarFor(s, weights));
        });
        bindSortTables(bodyBox);
    }

    /**
     * 方案对比表（5方案 × 昨日/近3日/近5日窗口Top5命中率，各窗口最高值金色高亮）
     * @param {HTMLElement} box 容器
     * @param {Object} schemes buildSchemes结果
     */
    function renderSchemeCompare(box, schemes) {
        if (!box) return;
        const S = schemes.schemes;
        const ids = ['current', 'ybest', 'd3best', 'd5best', 'initial'].filter(id => S[id]);
        const wins = [['d1', '昨日窗口'], ['d3', '近3日窗口'], ['d5', '近5日窗口']];
        // 各窗口最高命中率（并列最高均高亮）
        const best = {};
        wins.forEach(([w]) => {
            let m = -1;
            ids.forEach(id => {
                const r = S[id].acc[w] && S[id].acc[w].rate;
                if (r !== null && r !== undefined && r > m) m = r;
            });
            best[w] = m;
        });
        const cell = (sc, w) => {
            const a = sc && sc.acc[w];
            if (!a || a.rate === null) return '<td>--</td>';
            const isBest = best[w] > -1 && Math.abs(a.rate - best[w]) < 1e-9;
            return `<td class="${isBest ? 'fp-cmp-best' : ''}">${a.hits}/${a.total}（${Math.round(a.rate * 100)}%）</td>`;
        };
        const rows = ids.map(id => `
            <tr>
                <td>${esc(SCHEME_LABELS[id])}</td>
                ${wins.map(([w]) => cell(S[id], w)).join('')}
            </tr>`).join('');
        box.innerHTML = `
            <h4 class="fp-chart-title">方案对比（Top5晋级命中率，金色=该窗口最优）</h4>
            <div class="table-wrapper">
                <table class="stock-table fp-cmp-table">
                    <thead><tr><th>方案</th><th>昨日窗口</th><th>近3日窗口</th><th>近5日窗口</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`;
        bindSortTables(box);
    }

    /**
     * 绑定方案操作按钮（设为当前方案/恢复为初始方案，均二次确认，TODO13.2.4）
     * @param {HTMLElement} container tab容器
     * @param {Object} day 单日数据
     * @param {string} dateStr 当前交易日
     * @param {Object} schemes buildSchemes结果
     */
    function bindSchemeActions(container, day, dateStr, schemes) {
        const S = schemes.schemes;
        container.querySelectorAll('[data-scheme-apply]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.dataset.schemeId;
                const sc = S[id];
                if (!sc) return;
                if (!window.confirm('将「' + SCHEME_LABELS[id] + '」方案设为当前方案？\n'
                    + '生效日期：' + dateStr + '（生效日之前的评分展示不受影响）')) return;
                if (id === 'initial') {
                    FupanScoring.clearConfig();   // 初始方案=清除自定义配置
                } else {
                    FupanScoring.saveConfig(FupanScoring.cloneConfig(
                        Object.assign({}, sc.config, { effectiveDate: dateStr })));
                }
                FupanData.setSetting('fupan_score_cfg_open', false);
                renderScore(container, day, dateStr);
            });
        });
        const resetBtn = container.querySelector('[data-scheme-reset]');
        if (resetBtn) resetBtn.addEventListener('click', () => {
            if (!window.confirm('恢复为初始方案将清除已保存的自定义阈值，确定？')) return;
            FupanScoring.clearConfig();
            FupanData.setSetting('fupan_score_cfg_open', false);
            renderScore(container, day, dateStr);
        });
    }

    /**
     * 近5日回测（TODO5.5）：对当前交易日之前的最多5个交易日，
     * 默认阈值基线=采集端落盘评分Top5；自定义阈值=前端按当前已保存配置重算Top5；
     * 晋级判定=次日涨停池存在该股且连板数更高。展示整体正确率变化（百分点）与逐日明细。
     * @param {HTMLElement} box 回测容器（null时跳过）
     * @param {string} dateStr 当前交易日 YYYY-MM-DD
     */
    async function renderBacktest(box, dateStr) {
        if (!box) return;
        const dates = await FupanData.getAvailableDates();
        const idx = dates.indexOf(dateStr);
        if (idx < 0) { box.innerHTML = '<div class="fp-empty">当前日期无回测数据</div>'; return; }
        const targets = dates.slice(Math.max(0, idx - 5), idx).reverse();
        if (!targets.length) {
            box.innerHTML = '<div class="fp-empty">暂无可回测交易日（需次日数据判定晋级结果）</div>';
            return;
        }

        // 自定义阈值或黑名单非空时展示"自定义"列（TODO24.5：黑名单用默认参数重算仅应用否决）
        const config = FupanScoring.getSavedConfig();
        const hasCustom = config && !FupanScoring.isDefaultConfig(config);
        const custom = hasCustom ? config
            : ((FupanScoring.hasBlacklist() || FupanScoring.hasWhitelist()) ? FupanScoring.defaultConfig() : null);

        const rows = [];
        for (const d of targets) {
            const i = dates.indexOf(d);
            const [day, next] = await Promise.all([FupanData.getDay(d), FupanData.getDay(dates[i + 1])]);
            /**
             * Top5次日晋级判定（true=晋级）
             */
            const judge = top5 => (top5 || []).map(s => {
                const ns = (next.ztpool || []).find(x => x.code === s.code);
                return {
                    name: s.name, code: s.code,
                    ok: !!(ns && (ns.lbCount || 1) > (s.lbCount || 1))
                };
            });
            const defR = judge((day.scores || {}).top5);
            const cusR = custom ? judge(FupanScoring.rescoreDay(day, custom).top5) : null;
            rows.push({ date: d, defR, cusR });
        }

        const okCount = r => (r || []).filter(x => x.ok).length;
        const pct = (ok, total) => total ? (ok / total * 100).toFixed(0) + '%' : '--';
        const totalDef = rows.reduce((a, r) => a + r.defR.length, 0);
        const okDef = rows.reduce((a, r) => a + okCount(r.defR), 0);
        const totalCus = custom ? rows.reduce((a, r) => a + r.cusR.length, 0) : 0;
        const okCus = custom ? rows.reduce((a, r) => a + okCount(r.cusR), 0) : 0;

        // 汇总行：默认 vs 自定义正确率（百分点差值）
        let summaryHtml;
        if (custom) {
            const dPct = (totalCus && totalDef) ? (okCus / totalCus - okDef / totalDef) * 100 : 0;
            summaryHtml = `
                <div class="fp-bt-summary">
                    <span>默认阈值：<b>${okDef}/${totalDef}</b>（${pct(okDef, totalDef)}）</span>
                    <span>自定义阈值：<b>${okCus}/${totalCus}</b>（${pct(okCus, totalCus)}）</span>
                    <span class="${dPct > 0 ? 'change-up' : (dPct < 0 ? 'change-down' : '')}">正确率变化：${dPct > 0 ? '+' : ''}${dPct.toFixed(1)}pp</span>
                </div>`;
        } else {
            summaryHtml = `
                <div class="fp-bt-summary">
                    <span>默认阈值正确率：<b>${okDef}/${totalDef}</b>（${pct(okDef, totalDef)}）</span>
                    <span class="fp-bt-hint">在"阈值设置"中调整并保存后，此处展示对近5日预测正确率的影响</span>
                </div>`;
        }

        const rowsHtml = rows.map(r => {
            const dOk = okCount(r.defR);
            const cOk = r.cusR ? okCount(r.cusR) : null;
            const delta = r.cusR ? cOk - dOk : null;
            const deltaCls = delta > 0 ? 'change-up' : (delta < 0 ? 'change-down' : '');
            // 明细：有自定义阈值时展示自定义Top5，否则展示默认Top5
            const detail = (r.cusR || r.defR).map(x =>
                `<span class="fp-bt-stock ${x.ok ? 'fp-bt-ok' : 'fp-bt-miss'}" title="${esc(x.name)}：${x.ok ? '次日晋级' : '次日未晋级'}">${esc(x.name)}${x.ok ? '✓' : '✗'}</span>`
            ).join('');
            return `<tr>
                <td>${esc(r.date)}</td>
                <td>${dOk}/${r.defR.length}</td>
                <td>${r.cusR ? cOk + '/' + r.cusR.length : '--'}</td>
                <td class="${deltaCls}">${delta === null ? '--' : (delta > 0 ? '+' : '') + delta}</td>
                <td class="fp-bt-detail">${detail || '--'}</td>
            </tr>`;
        }).join('');

        box.innerHTML = `
            ${summaryHtml}
            <div class="table-wrapper">
                <table class="stock-table fp-bt-table">
                    <thead><tr><th>交易日</th><th>默认正确</th><th>自定义正确</th><th>变化(只)</th><th>Top5明细（✓晋级/✗未晋级）</th></tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
            </div>`;
        bindSortTables(box);
    }

    /**
     * 渲染阈值设置面板（生效日期/维度权重/一票否决/建议分级）
     * 保存后清除展开状态并整tab重渲染生效；恢复默认仅清除本地配置（不影响采集端数据）
     * @param {HTMLElement} panel 面板容器
     * @param {HTMLElement} container tab容器（保存/重置后重渲染用）
     * @param {Object} day 单日复盘数据
     * @param {string} dateStr 当前交易日 YYYY-MM-DD
     */
    async function renderCfgPanel(panel, container, day, dateStr) {
        const saved = FupanScoring.getSavedConfig();
        const cur = {
            weights: Object.assign({}, FupanScoring.DEFAULT_WEIGHTS, (saved || {}).weights),
            veto: Object.assign({}, FupanScoring.DEFAULT_VETO, (saved || {}).veto),
            advice: Object.assign({}, FupanScoring.DEFAULT_ADVICE, (saved || {}).advice),
            effectiveDate: (saved || {}).effectiveDate || dateStr
        };

        // 生效日期下拉（可选交易日；早于生效日的交易日展示采集端评分）
        let dateOpts = `<option value="${esc(dateStr)}" selected>${esc(dateStr)}（当前日）</option>`;
        try {
            const dates = await FupanData.getAvailableDates();
            if (dates.includes(cur.effectiveDate)) {
                dateOpts = dates.map(d =>
                    `<option value="${esc(d)}"${d === cur.effectiveDate ? ' selected' : ''}>${esc(d)}${d === dateStr ? '（当前日）' : ''}</option>`).join('');
            }
        } catch (e) { /* 交易日列表获取失败时降级为仅当前日 */ }

        const wInputs = Object.keys(FupanScoring.DEFAULT_WEIGHTS).map(k => `
            <label class="fp-cfg-item">${SCORE_DIM_LABELS[k]}
                <input type="number" data-cfg-w="${k}" value="${cur.weights[k]}" min="0" max="50" step="1">
            </label>`).join('');

        panel.innerHTML = `
            <div class="fp-cfg-head">
                <span class="fp-cfg-title">评分阈值设置</span>
                <span class="fp-cfg-hint">仅影响生效日及之后的评分展示（前端重算），生效日之前保留采集端评分；采集端落盘数据不变</span>
            </div>
            <div class="fp-cfg-grid">
                <label class="fp-cfg-item">生效日期
                    <select class="fp-cfg-select" data-cfg-date>${dateOpts}</select>
                </label>
            </div>
            <div class="fp-cfg-group">维度权重（满分，默认合计100）</div>
            <div class="fp-cfg-grid">
                ${wInputs}
                <span class="fp-cfg-item fp-cfg-sum">合计 <b data-fp-cfg-sum>100</b></span>
            </div>
            <div class="fp-cfg-group">一票否决（数值0或时刻留空 = 关闭该项）</div>
            <div class="fp-cfg-grid">
                <label class="fp-cfg-item">尾盘偷袭：最后封板晚于
                    <input type="time" data-cfg-v="lateSealTime" value="${esc(cur.veto.lateSealTime)}">
                </label>
                <label class="fp-cfg-item">烂板：炸板 ≥
                    <input type="number" data-cfg-v="openCount" value="${cur.veto.openCount}" min="0" max="20" step="1"> 次
                </label>
                <label class="fp-cfg-item">冰点高位：冰点期连板 ≥
                    <input type="number" data-cfg-v="iceLbCount" value="${cur.veto.iceLbCount}" min="0" max="20" step="1"> 板
                </label>
                <label class="fp-cfg-item">巨无霸：流通市值 >
                    <input type="number" data-cfg-v="floatMvYi" value="${cur.veto.floatMvYi}" min="0" max="100000" step="10"> 亿
                </label>
            </div>
            <div class="fp-cfg-group">建议分级</div>
            <div class="fp-cfg-grid">
                <label class="fp-cfg-item">积极关注：总分 ≥
                    <input type="number" data-cfg-a="active" value="${cur.advice.active}" min="0" max="100" step="1">
                </label>
                <label class="fp-cfg-item">且晋级概率 ≥
                    <input type="number" data-cfg-a="probPct" value="${cur.advice.probPct}" min="0" max="100" step="1"> %
                </label>
                <label class="fp-cfg-item">关注：总分 ≥
                    <input type="number" data-cfg-a="watch" value="${cur.advice.watch}" min="0" max="100" step="1">
                </label>
                <label class="fp-cfg-item">观望：总分 ≥
                    <input type="number" data-cfg-a="wait" value="${cur.advice.wait}" min="0" max="100" step="1">
                </label>
            </div>
            <div class="fp-cfg-actions">
                <button class="btn btn-primary" data-fp-cfg-save>保存并重算</button>
                <button class="btn btn-secondary" data-fp-cfg-reset>恢复默认</button>
            </div>`;

        // 权重合计实时提示（≠100警示，不阻断保存）
        const sumEl = panel.querySelector('[data-fp-cfg-sum]');
        const updateSum = () => {
            let sum = 0;
            panel.querySelectorAll('[data-cfg-w]').forEach(el => {
                const n = Number(el.value);
                if (!isNaN(n)) sum += n;
            });
            sumEl.textContent = Math.round(sum);
            sumEl.classList.toggle('fp-sum-warn', Math.round(sum) !== 100);
        };
        panel.querySelectorAll('[data-cfg-w]').forEach(el => el.addEventListener('input', updateSum));
        updateSum();

        // 保存并重算：收集表单 → 规范化（数值钳制）→ 持久化 → 整tab重渲染
        panel.querySelector('[data-fp-cfg-save]').addEventListener('click', () => {
            const raw = { weights: {}, veto: {}, advice: {} };
            raw.effectiveDate = (panel.querySelector('[data-cfg-date]') || {}).value || dateStr;
            panel.querySelectorAll('[data-cfg-w]').forEach(el => raw.weights[el.dataset.cfgW] = el.value);
            panel.querySelectorAll('[data-cfg-v]').forEach(el => raw.veto[el.dataset.cfgV] = el.value);
            panel.querySelectorAll('[data-cfg-a]').forEach(el => raw.advice[el.dataset.cfgA] = el.value);
            FupanScoring.saveConfig(FupanScoring.normalizeConfig(raw));
            FupanData.setSetting('fupan_score_cfg_open', false);
            renderScore(container, day, dateStr);
        });

        // 恢复默认：清除本地配置（采集端数据不受影响）
        panel.querySelector('[data-fp-cfg-reset]').addEventListener('click', () => {
            if (!window.confirm('恢复默认将清除已保存的自定义阈值，确定？')) return;
            FupanScoring.clearConfig();
            FupanData.setSetting('fupan_score_cfg_open', false);
            renderScore(container, day, dateStr);
        });
    }

    /**
     * 渲染龙虎榜席位管理面板（TODO26.3：原黑名单面板升级为 tab 式，复用相同的席位增删/保存/重算骨架）
     * 三个 tab：
     *   blacklist  黑名单席位：净买入触发一票否决（TODO24.5）
     *   whitelist  白名单席位：净买入加分封顶4.5（TODO25.1）
     *   departments 营业部缓存：当日龙虎榜营业部 + 全部缓存分页（TODO26.3）
     * TODO29 优化（2026-09-25）：
     *   29.1/29.3 搜索改为"body 区局部重绘"——input 事件不再整块 innerHTML（旧实现每次击键销毁
     *          输入框：丢焦点/丢文字/IME中断，搜索基本不可用），只替换列表区并保留输入框 DOM
     *   29.2 营业部行内一键 加黑名单/加白名单（即时持久化+tab计数即时刷新+可再点移出）
     *   29.4 营业部自定义备注（localStorage fupan_dept_notes），列表显示 (备注)+名称，✎编辑
     * @param {HTMLElement} panel 面板容器
     * @param {HTMLElement} container score 根容器（保存后重渲染用）
     * @param {Object} day 单日复盘数据
     * @param {string} dateStr 当前交易日
     * @param {string} initialTab 'blacklist'/'whitelist'/'departments' 初始 tab
     */
    function renderSeatPanel(panel, container, day, dateStr, initialTab) {
        if (!panel) return;

        // 聚合当日全部上榜席位（黑名单/白名单 tab 共用，departments 不依赖）
        const seatAgg = {};
        (day.ztpool || []).forEach(s => {
            if (!s.lhb || !s.lhb.onList) return;
            (s.lhb.seats || []).forEach(seat => {
                if (!seat || !seat.name) return;
                const nm = String(seat.name);
                const a = seatAgg[nm] = seatAgg[nm] || { name: nm, cnt: 0, net: 0 };
                a.cnt += 1;
                const net = seat.net !== undefined && seat.net !== null
                    ? Number(seat.net) : (Number(seat.buy) || 0) - (Number(seat.sell) || 0);
                if (!isNaN(net)) a.net += net;
            });
        });
        const seats = Object.keys(seatAgg).map(k => seatAgg[k]).sort((a, b) => b.net - a.net);

        /**
         * TODO29.4：营业部名显示（有备注显示 (备注)+名称；title 保留完整名便于复制）
         * 黑/白名单"当日上榜席位"与营业部tab两处列表共用
         */
        const deptNameHtml = (name) => {
            const note = FupanScoring.getDeptNotes()[name];
            return note
                ? `<span class="fp-dept-note" title="备注：${esc(note)}">(${esc(note)})</span>${esc(name)}`
                : esc(name);
        };

        // 三个 tab 的元信息：参数化 paintSeatTab 共用骨架
        const TAB_META = {
            blacklist: {
                title: '龙虎榜黑名单席位管理',
                hint: '黑名单席位在某股票龙虎榜席位中<b>净买入</b>（净卖出不触发）时，该股票评分一票否决；按关键词匹配（如填"上塘路"可匹配所有含该词的席位）。仅本浏览器前端重算生效',
                chipsTitle: '当前黑名单',
                inputPh: '手动输入席位名/关键词',
                seatsTitle: `当日上榜席位（去重${seats.length}个，按净买额排序；点击右侧按钮加入/移出）`,
                btnOn: '移出黑名单', btnOff: '加入黑名单',
                clearConfirm: '确定清空全部黑名单席位？清空后相关股票不再被一票否决',
                getList: () => FupanScoring.getBlacklist().slice(),
                saveList: (arr) => { FupanScoring.saveBlacklist(arr); },
                getCount: () => FupanScoring.getBlacklist().length,
            },
            whitelist: {
                title: '龙虎榜白名单席位管理（TODO25.1）',
                hint: '白名单席位在某股票龙虎榜席位中<b>净买入</b>时，该股票评分加席位加分（每自定义白名单席位+1.5，与硬编码格局席位加分合并封顶4.5）。仅本浏览器前端重算生效',
                chipsTitle: '当前白名单',
                inputPh: '手动输入席位名/关键词',
                seatsTitle: `当日上榜席位（去重${seats.length}个，按净买额排序；点击右侧按钮加入/移出）`,
                btnOn: '移出白名单', btnOff: '加入白名单',
                clearConfirm: '确定清空全部白名单席位？清空后相关股票不再享受席位加分',
                getList: () => FupanScoring.getWhitelist().slice(),
                saveList: (arr) => { FupanScoring.saveWhitelist(arr); },
                getCount: () => FupanScoring.getWhitelist().length,
            },
        };

        // 面板结构：tab 栏 + 动态内容区
        panel.innerHTML = `
            <div class="fp-tab-bar" data-fp-seat-tabbar>
                <button class="fp-tab${initialTab === 'blacklist' ? ' active' : ''}" data-fp-seat-tab="blacklist">🚫 黑名单${TAB_META.blacklist.getCount() ? `(${TAB_META.blacklist.getCount()})` : ''}</button>
                <button class="fp-tab${initialTab === 'whitelist' ? ' active' : ''}" data-fp-seat-tab="whitelist">⭐ 白名单${TAB_META.whitelist.getCount() ? `(${TAB_META.whitelist.getCount()})` : ''}</button>
                <button class="fp-tab${initialTab === 'departments' ? ' active' : ''}" data-fp-seat-tab="departments">🏢 营业部</button>
            </div>
            <div data-fp-seat-content></div>`;

        const contentBox = panel.querySelector('[data-fp-seat-content]');
        const tabBar = panel.querySelector('[data-fp-seat-tabbar]');

        /** TODO29.2：黑/白名单计数变化后刷新 tab 栏按钮文案（营业部tab一键加入时调用） */
        const refreshTabCounts = () => {
            const blBtn = tabBar.querySelector('[data-fp-seat-tab="blacklist"]');
            const wlBtn = tabBar.querySelector('[data-fp-seat-tab="whitelist"]');
            const blN = TAB_META.blacklist.getCount();
            const wlN = TAB_META.whitelist.getCount();
            if (blBtn) blBtn.textContent = blN ? `🚫 黑名单(${blN})` : '🚫 黑名单';
            if (wlBtn) wlBtn.textContent = wlN ? `⭐ 白名单(${wlN})` : '⭐ 白名单';
        };

        // tab 切换
        const switchTab = (tab) => {
            FupanData.setSetting('fupan_seat_last_tab', tab);
            tabBar.querySelectorAll('[data-fp-seat-tab]').forEach(b =>
                b.classList.toggle('active', b.dataset.fpSeatTab === tab));
            if (tab === 'departments') {
                renderDeptTab(contentBox, seats);
            } else {
                paintSeatTab(contentBox, tab);
            }
        };
        tabBar.querySelectorAll('[data-fp-seat-tab]').forEach(b =>
            b.addEventListener('click', () => switchTab(b.dataset.fpSeatTab)));

        // 初始化渲染
        switchTab(initialTab);

        /**
         * 渲染黑名单/白名单 tab（共享骨架，meta 参数化差异点）
         * TODO29.1：搜索 input 事件只做"席位列表区"局部重绘（paintSeats），
         *          不再整块 innerHTML（旧实现每次击键销毁输入框→丢焦点丢文字，搜索不可用）；
         *          全量重绘（paint）时搜索词通过 value 属性回填，按钮增删后关键词不丢
         */
        function paintSeatTab(box, key) {
            const meta = TAB_META[key];
            // 工作副本：面板内的增删先改内存数组，保存时才持久化
            let arr = meta.getList();
            let kw = '';  // TODO29.1：搜索词状态（全量重绘时回填，局部重绘时从input实读）

            const inArr = nm => arr.some(b => String(nm).includes(b));

            /** 席位行HTML（TODO29.4：有备注显示 (备注)+名称） */
            const seatRowHtml = (s) => {
                const on = inArr(s.name);
                const netYi = FupanData.formatYi(s.net);
                return `
                    <div class="fp-bl-seat ${on ? 'fp-bl-on' : ''}">
                        <span class="fp-bl-seat-name" title="当日上榜${s.cnt}只股票">${deptNameHtml(s.name)}</span>
                        <span class="fp-bl-seat-net ${s.net >= 0 ? 'change-up' : 'change-down'}">${s.net >= 0 ? '+' : ''}${netYi}亿</span>
                        <span class="fp-bl-seat-cnt">${s.cnt}股</span>
                        <button class="fp-scheme-btn" data-fp-bl-seat="${esc(s.name)}">${on ? meta.btnOn : meta.btnOff}</button>
                    </div>`;
            };

            /** 席位行按钮绑定（paint 与 paintSeats 共用） */
            const bindSeatRows = (scope) => {
                scope.querySelectorAll('[data-fp-bl-seat]').forEach(el =>
                    el.addEventListener('click', () => {
                        const nm = el.dataset.fpBlSeat;
                        if (inArr(nm)) {
                            arr = arr.filter(b => !nm.includes(b));
                        } else if (arr.indexOf(nm) < 0) {
                            arr.push(nm);
                        }
                        paint();  // 增删涉及chips/行按钮态 → 全量重绘（点击场景无焦点保持需求）
                    }));
            };

            /** TODO29.1：席位列表区局部重绘（搜索输入时调用，输入框DOM不动） */
            const paintSeats = () => {
                const inp = box.querySelector('[data-fp-seat-search]');
                if (inp) kw = String(inp.value || '').trim();
                const seatsBox = box.querySelector('[data-fp-seats-box]');
                if (!seatsBox) return;
                const list = kw ? seats.filter(s => s.name.includes(kw)) : seats;
                seatsBox.innerHTML = list.length
                    ? list.map(seatRowHtml).join('')
                    : '<div class="fp-empty">无匹配席位</div>';
                bindSeatRows(seatsBox);
            };

            const paint = () => {
                const list = kw ? seats.filter(s => s.name.includes(kw)) : seats;
                const chips = arr.length
                    ? arr.map(b => `<span class="fp-bl-chip" title="${esc(b)}（点击移除）" data-fp-bl-remove="${esc(b)}">${esc(b)} ✕</span>`).join('')
                    : `<span class="fp-lhb-off">暂无${key === 'blacklist' ? '黑' : '白'}名单席位</span>`;
                box.innerHTML = `
                    <div class="fp-cfg-head">
                        <span class="fp-cfg-title">${meta.title}</span>
                        <span class="fp-cfg-hint">${meta.hint}</span>
                    </div>
                    <div class="fp-cfg-group">${meta.chipsTitle}（${arr.length}项，点击✕移除）</div>
                    <div class="fp-bl-chips">${chips}</div>
                    <div class="fp-cfg-grid">
                        <input type="text" class="fp-bl-input" data-fp-bl-input placeholder="${meta.inputPh}">
                        <button class="btn btn-secondary btn-sm" data-fp-bl-add>添加</button>
                    </div>
                    <div class="fp-cfg-group">${meta.seatsTitle}</div>
                    <div class="fp-cfg-grid">
                        <input type="text" class="fp-bl-input" data-fp-seat-search placeholder="搜索席位名过滤…" value="${esc(kw)}">
                    </div>
                    <div class="fp-bl-seats" data-fp-seats-box>${list.length
                        ? list.map(seatRowHtml).join('')
                        : '<div class="fp-empty">无匹配席位</div>'}</div>
                    <div class="fp-cfg-actions">
                        <button class="btn btn-primary" data-fp-bl-save>保存并重算</button>
                        <button class="btn btn-secondary" data-fp-bl-clear>清空${key === 'blacklist' ? '黑' : '白'}名单</button>
                    </div>`;

                // chips 移除
                box.querySelectorAll('[data-fp-bl-remove]').forEach(el =>
                    el.addEventListener('click', () => {
                        arr = arr.filter(b => b !== el.dataset.fpBlRemove);
                        paint();
                    }));
                // 席位行按钮
                bindSeatRows(box);
                // 手动输入添加
                const doAdd = () => {
                    const inp = box.querySelector('[data-fp-bl-input]');
                    const v = String(inp.value || '').trim();
                    if (!v) return;
                    if (arr.indexOf(v) < 0) arr.push(v);
                    paint();
                };
                box.querySelector('[data-fp-bl-add]').addEventListener('click', doAdd);
                box.querySelector('[data-fp-bl-input]').addEventListener('keydown', e => {
                    if (e.key === 'Enter') doAdd();
                });
                // TODO29.1：搜索过滤（局部重绘保焦点，不再整块innerHTML）
                box.querySelector('[data-fp-seat-search]').addEventListener('input', paintSeats);
                // 保存并重算
                box.querySelector('[data-fp-bl-save]').addEventListener('click', () => {
                    meta.saveList(arr);
                    FupanData.setSetting('fupan_score_bl_open', false);
                    renderScore(container, day, dateStr);
                });
                // 清空
                box.querySelector('[data-fp-bl-clear]').addEventListener('click', () => {
                    if (!arr.length) return;
                    if (!window.confirm(meta.clearConfirm)) return;
                    arr = [];
                    paint();
                });
            };
            paint();
        }

        /**
         * 渲染营业部缓存 tab（TODO26.3；TODO29.2/29.3/29.4 优化）
         * 子 tab：今日龙虎榜营业部 / 全部缓存（departments.json 分页）
         * 搜索优先从今日找，没找到在全部缓存里找
         * TODO29.2：行内 🚫黑/⭐白 一键加黑/白名单（即时持久化+可再点移出）+ ✎备注
         * TODO29.3：搜索/翻页只重绘 body 区（data-fp-dept-body），输入框焦点不丢
         */
        async function renderDeptTab(box, todaySeats) {
            const PAGE_SIZE = 30;
            let depts = null;     // 全缓存（departments.json 里的 depts 数组）
            let deptPage = 0;     // 当前页（从0起）
            let todayDeptTab = 'today';  // 'today' / 'all'
            let kw = '';

            box.innerHTML = `<div class="fp-empty">营业部缓存加载中...</div>`;

            // 加载 departments.json（GitHub Pages 静态文件同源直连：带 stock/ 前缀路径优先，本地路径兜底）
            try {
                let obj = null;
                for (const url of ['stock/data/fupan/departments.json', 'data/fupan/departments.json']) {
                    try {
                        const resp = await fetch(url + '?_=' + Date.now());
                        if (!resp.ok) throw new Error('HTTP ' + resp.status);
                        obj = await resp.json();
                        break;
                    } catch (e) { /* 尝试下一个路径 */ }
                }
                depts = (obj && obj.depts) || [];
            } catch (e) {
                depts = [];  // 无缓存时空数组，仍显示今日龙虎榜
            }

            /**
             * 行HTML：TODO29.4 备注显示（(备注)+名称）；TODO29.2 行尾三个操作按钮
             * 🚫黑/⭐白（命中名单显示"已黑/已白"，可再点移出）+ ✎备注编辑
             */
            const buildSeatRows = (list, fromCache) => list.map(s => {
                const name = s.name || s;
                const code = s.code || '';
                const val = (fromCache ? s.amount : s.net) || 0;
                const netYi = FupanData.formatYi(val);
                const amountCls = val >= 0 ? 'change-up' : 'change-down';
                const inBl = FupanScoring.getBlacklist().some(b => name.includes(b));
                const inWl = FupanScoring.getWhitelist().some(b => name.includes(b));
                return `
                    <div class="fp-bl-seat">
                        <span class="fp-bl-seat-name" title="${esc(name)}${code ? '（code=' + code + '）' : ''}">${deptNameHtml(name)}</span>
                        <span class="fp-bl-seat-net ${amountCls}">${fromCache ? '累计' : '今日'} ${netYi}亿</span>
                        ${fromCache ? '' : `<span class="fp-bl-seat-cnt">${s.cnt}股</span>`}
                        <button class="fp-scheme-btn${inBl ? ' fp-btn-on' : ''}" data-fp-dept-bl="${esc(name)}" title="${inBl ? '已在黑名单，点击移出' : '加入黑名单（净买入一票否决）'}">${inBl ? '已黑' : '🚫黑'}</button>
                        <button class="fp-scheme-btn${inWl ? ' fp-btn-on' : ''}" data-fp-dept-wl="${esc(name)}" title="${inWl ? '已在白名单，点击移出' : '加入白名单（净买入席位加分）'}">${inWl ? '已白' : '⭐白'}</button>
                        <button class="fp-scheme-btn" data-fp-dept-note="${esc(name)}" title="编辑自定义备注（显示为 (备注)+名称）">✎备注</button>
                    </div>`;
            }).join('');

            /**
             * TODO29.2：营业部一键加/移黑、白名单（即时持久化；与黑/白名单tab一致的包含匹配语义）
             * 命中已有条目（列表关键词被该营业部名包含）→ 移出该关键词；未命中 → 加入全名
             */
            const toggleSeatList = (key, name) => {
                if (!name) return;
                const meta = TAB_META[key];
                const cur = meta.getList();
                const hitIdx = cur.findIndex(b => name.includes(b));
                let msg;
                if (hitIdx >= 0) {
                    cur.splice(hitIdx, 1);
                    msg = `已将「${name}」移出${key === 'blacklist' ? '黑' : '白'}名单`;
                } else {
                    cur.push(name);
                    msg = `已将「${name}」加入${key === 'blacklist' ? '黑' : '白'}名单（点"保存并重算"使评分生效）`;
                }
                meta.saveList(cur);
                refreshTabCounts();
                paintBody();  // 局部刷新行按钮态（不动搜索框）
                const toast = box.querySelector('[data-fp-dept-toast]');
                if (toast) {
                    toast.textContent = msg;
                    toast.style.display = '';
                }
            };

            /** 行内按钮绑定（加黑/加白/备注编辑） */
            const bindDeptRows = (scope) => {
                scope.querySelectorAll('[data-fp-dept-bl]').forEach(el =>
                    el.addEventListener('click', () => toggleSeatList('blacklist', el.dataset.fpDeptBl)));
                scope.querySelectorAll('[data-fp-dept-wl]').forEach(el =>
                    el.addEventListener('click', () => toggleSeatList('whitelist', el.dataset.fpDeptWl)));
                scope.querySelectorAll('[data-fp-dept-note]').forEach(el =>
                    el.addEventListener('click', () => {
                        const nm = el.dataset.fpDeptNote;
                        const cur = FupanScoring.getDeptNotes()[nm] || '';
                        const v = window.prompt('编辑营业部备注（留空=删除备注）：', cur);
                        if (v === null) return;  // 取消不保存
                        FupanScoring.saveDeptNote(nm, v);
                        paintBody();  // 刷新 (备注)+名称 显示
                    }));
            };

            /** 分页按钮绑定 */
            const bindPager = (scope) => {
                scope.querySelectorAll('[data-fp-dept-prev]').forEach(b =>
                    b.addEventListener('click', () => { deptPage = Math.max(0, deptPage - 1); paintBody(); }));
                scope.querySelectorAll('[data-fp-dept-next]').forEach(b =>
                    b.addEventListener('click', () => { deptPage++; paintBody(); }));
            };

            /** 子tab内容HTML（今日 / 全部缓存分页） */
            const paintBodyHtml = () => {
                if (todayDeptTab === 'today') {
                    const filtered = kw
                        ? todaySeats.filter(s => s.name.includes(kw))
                        : todaySeats;
                    return `<div class="fp-bl-seats">${filtered.length
                        ? buildSeatRows(filtered, false)
                        : `<div class="fp-empty">${kw ? '今日龙虎榜营业部无匹配，可切"全部缓存"继续搜' : '当日无龙虎榜上榜营业部'}</div>`}</div>`;
                }
                if (!depts || !depts.length) {
                    return `<div class="fp-empty">本地无 departments.json 缓存，请到 设置 → 数据缓存 点击「刷新营业部缓存」手动触发采集（TODO50：每周定时已停用）</div>`;
                }
                const filtered = kw
                    ? depts.filter(s => (s.name || '').includes(kw))
                    : depts;
                const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
                if (deptPage >= totalPages) deptPage = totalPages - 1;
                if (deptPage < 0) deptPage = 0;
                const slice = filtered.slice(deptPage * PAGE_SIZE, (deptPage + 1) * PAGE_SIZE);
                const pager = totalPages > 1 ? `
                    <div class="fp-pager">
                        <button class="btn btn-sm" data-fp-dept-prev ${deptPage === 0 ? 'disabled' : ''}>上一页</button>
                        <span class="fp-pager-info">${deptPage + 1}/${totalPages} 共${filtered.length}个</span>
                        <button class="btn btn-sm" data-fp-dept-next ${deptPage >= totalPages - 1 ? 'disabled' : ''}>下一页</button>
                    </div>` : '';
                return `<div class="fp-bl-seats">${slice.length
                    ? buildSeatRows(slice, true)
                    : '<div class="fp-empty">无匹配营业部</div>'}</div>${pager}`;
            };

            /** TODO29.3：body 区局部重绘（搜索/翻页/行操作共用，只替换列表区不动输入框） */
            const paintBody = () => {
                const bodyBox = box.querySelector('[data-fp-dept-body]');
                if (!bodyBox) return;
                bodyBox.innerHTML = paintBodyHtml();
                bindDeptRows(bodyBox);
                bindPager(bodyBox);
            };

            const paint = () => {
                const allCount = (depts || []).length;
                box.innerHTML = `
                    <div class="fp-cfg-head">
                        <span class="fp-cfg-title">龙虎榜营业部数据缓存</span>
                        <span class="fp-cfg-hint">后端 GitHub Actions 每月定时采集并推送公开仓库缓存；行尾 🚫黑/⭐白 一键加入黑/白名单（即时保存，可再点移出），✎备注 自定义（列表显示 (备注)+名称）</span>
                    </div>
                    <div class="fp-cfg-grid">
                        <input type="text" class="fp-bl-input" data-fp-dept-search placeholder="搜索营业部名优先今日、未命中再全缓存…" value="${esc(kw)}">
                    </div>
                    <div class="fp-sub-tab-bar">
                        <button class="fp-sub-tab${todayDeptTab === 'today' ? ' active' : ''}" data-fp-dept-sub="today">今日龙虎榜营业部（${todaySeats.length}个）</button>
                        <button class="fp-sub-tab${todayDeptTab === 'all' ? ' active' : ''}" data-fp-dept-sub="all">全部缓存（${allCount}个）</button>
                    </div>
                    <div class="fp-dept-toast" data-fp-dept-toast style="display:none"></div>
                    <div data-fp-dept-body>${paintBodyHtml()}</div>
                    <div class="fp-cfg-actions">
                        <button class="btn btn-primary" data-fp-dept-save>保存并重算</button>
                    </div>`;

                // 子 tab 切换（按钮点击无焦点保持需求，全量重绘更新高亮）
                box.querySelectorAll('[data-fp-dept-sub]').forEach(b =>
                    b.addEventListener('click', () => {
                        todayDeptTab = b.dataset.fpDeptSub;
                        deptPage = 0;
                        paint();
                    }));
                // TODO29.3：搜索实时过滤（只重绘body区，输入框焦点/IME不丢）
                box.querySelector('[data-fp-dept-search]').addEventListener('input', e => {
                    kw = e.target.value.trim();
                    deptPage = 0;
                    paintBody();
                });
                // TODO29.2：保存并重算（黑/白名单生效入口；面板关闭+评分重渲染）
                box.querySelector('[data-fp-dept-save]').addEventListener('click', () => {
                    FupanData.setSetting('fupan_score_bl_open', false);
                    renderScore(container, day, dateStr);
                });
                // 初始body区按钮绑定
                bindDeptRows(box.querySelector('[data-fp-dept-body]'));
                bindPager(box.querySelector('[data-fp-dept-body]'));
            };

            paint();
        }
    }

    /**
     * 生成Top5卡片HTML（雷达图占位，渲染后挂载；上榜股附龙虎榜信息行）
     * @param {Object} s top5标的
     * @param {Object} weights 权重
     * @param {number} idx 序号（0起，data-fp-radar对应）
     * @param {Object|null} [lhb] 涨停股龙虎榜字段（ztpool关联，未上榜为null）
     * @returns {string} 卡片HTML
     */
    function top5Card(s, weights, idx, lhb) {
        const dims = s.score.dimensions || {};
        const probPct = s.probability !== null && s.probability !== undefined ? (s.probability * 100).toFixed(1) : '--';
        return `
            <div class="fp-top5-card">
                <div class="fp-top5-head">
                    <span class="fp-top5-rank">#${idx + 1}</span>
                    <span class="fp-top5-name">${stockLink(s.code, s.name)}</span>
                    ${s.dragon ? '<span class="fp-dragon-badge" title="高位断板日的1~3板接班候选：板块效应强或封板早+板型健康，下一轮主线龙头潜质（板块身位分已加成）">未来龙头</span>' : ''}
                    <span class="col-code">${esc(s.code)}</span>
                    <span class="fp-lb">${s.lbCount ?? '--'}板</span>
                </div>
                <div class="fp-top5-meta">
                    ${typeBadge(s.limitType)}
                    <span class="fp-industry">${esc(s.industry || '--')}</span>
                </div>
                ${top5LhbHtml(lhb, s.code)}
                <div class="fp-top5-score-row">
                    <div class="fp-top5-score">
                        <span class="fp-score-big ${scoreClass(s.score.total)}">${s.score.total}</span>
                        <span class="fp-score-label">总分</span>
                    </div>
                    <div class="fp-top5-prob">
                        <span class="fp-prob-big">${probPct}%</span>
                        <span class="fp-score-label">晋级概率</span>
                    </div>
                    <div class="fp-top5-radar" data-fp-radar="${idx}"></div>
                </div>
                <div class="fp-top5-advice">${esc(s.advice || '')}</div>
            </div>`;
    }

    /**
     * 生成评分雷达图（维度值/满分归一化，维度数随SCORE_DIM_LABELS动态）
     * @param {Object} s top5标的
     * @param {Object} weights 权重
     * @returns {SVGElement} 雷达图
     */
    function radarFor(s, weights) {
        const dims = (s.score && s.score.dimensions) || {};
        const dimList = Object.keys(SCORE_DIM_LABELS).map(k => ({
            label: SCORE_DIM_LABELS[k],
            value: dims[k] ?? 0,
            max: weights[k] || 10
        }));
        return FupanCharts.radarChart({ dims: dimList, size: 190 });
    }

    /**
     * 总分颜色分级：>=75金/60-75蓝/<60灰
     * @param {number} score 总分
     * @returns {string} class名
     */
    function scoreClass(score) {
        if (score === null || score === undefined) return '';
        if (score >= 75) return 'fp-score-high';
        if (score >= 60) return 'fp-score-mid';
        return 'fp-score-low';
    }

    return {
        renderMarket,
        renderSectors,
        renderZT,
        renderScore,
        // 供单元测试暴露内部纯逻辑（TODO36 分类粒度映射）
        _internals: {
            bigSectorOf,
            stockSector,
            sectorGranularity,
            INDUSTRY_TO_SECTOR,
            SECTOR_FINE,
            SECTOR_FINE_SPLIT,
            SECTOR_DEFAULT,
            SECTOR_GRANULARITY,
            SECTOR_GRAN_KEY,
            DEFAULT_SECTOR_GRAN
        }
    };
})();


