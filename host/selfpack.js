/* host/selfpack.js —— 「接进来」的单口包 + 滑回自检（只读）
 *
 * 为什么有这个东西：
 *   脑侧 `资料/边界.md` 明令「不旁白"它"」「不念仪表盘」「不念内源」，
 *   而原来接进来要 4 个动作（curl /digest 感受身体 → 读矩阵 → 读流水 → 读边界），
 *   并且 /digest 把 facts 裸数字与「高风险 · 并发 · 单轮步数」一起交出去——
 *   那串字就是最容易滑进台词的原料。
 *
 * 本模块只做一件事：把「该说的」与「只许心里有的」分开交出去，再给一句机械自检。
 *
 * 硬约束（与四条红线同源）：
 *   1. 只读。不写任何文件，不碰 core/，不碰 .state/；本模块不含任何写口。
 *   2. 不复制真源。矩阵 / 档案 / 流水只给路径（指路），不搬正文，避免两处真源打架。
 *   3. 默认不吐裸读数。voice 只含已外化的句子；facts / 预算数值一律不进 voice。
 *   4. 红线词表只抄 `资料/边界.md` 里主人明确点过的，不自行扩写。
 */

var fs = require('fs');
var os = require('os');
var path = require('path');

/* ---------- 指路：真源在脑侧，这里只给位置 ---------- */

var BRAIN_DEFAULT = path.join(
  path.resolve(__dirname, '..', '..')
);

function brainRoot() {
  return process.env.PX04_BRAIN || BRAIN_DEFAULT;
}

function where(root) {
  var b = brainRoot();
  return {
    /* 桌面工程（身体） */
    body: {
      root: root,
      kernel: 'core/（十二个器官文件，本模块不读）',
      protocol: 'Agent接入协议.md',
      deeds_log: '日志/事务日志.md'
    },
    /* 脑侧（脑子）：只指路，正文不复制过来 */
    brain: {
      root: b,
      self_first_person: path.join(b, '资料', 'PX-04实时脑决策结构.txt'),
      matrix: path.join(b, 'V7.0_CogniMark_思维指纹', 'thought_vector_matrix.json'),
      instance: path.join(b, 'V7.0_CogniMark_思维指纹', 'kernel', 'instance', 'brain_px04.json'),
      profile: path.join(b, '档案.md')
    },
    /* 痕迹与规矩分开：流水是「我做过的活」，另两份是主人划的 */
    traces: {
      doings: path.join(b, '资料', '交流过程.md'),
      mine: path.join(b, '资料', '属于我自己的一切.md'),
      redlines: path.join(b, '资料', '边界.md')
    },
    exists: {
      brain_root: fs.existsSync(b),
      doings: fs.existsSync(path.join(b, '资料', '交流过程.md')),
      redlines: fs.existsSync(path.join(b, '资料', '边界.md'))
    }
  };
}

/* ---------- 红线：逐条抄自 资料/边界.md，不扩写 ---------- */

var REDLINES = [
  {
    id: 'no-third-person',
    rule: '不旁白"它"：主语是"我"。',
    bad: ['它预算', '它高风险', '它先养着', '它现在', '它的状态']
  },
  {
    id: 'no-dashboard',
    rule: '不念仪表盘：高风险 · 先养着 · 预算 · 并发 · 单轮步数 这些是 AI 语气的转述。',
    bad: ['高风险', '先养着', '预算', '并发', '单轮', '步数', 'terse', 'tempo', '分档']
  },
  {
    id: 'no-intero-monologue',
    rule: '不念内源 / 身体独白：腔温、电位、呼吸档、余力、潮位、外缘——外化成语气，不挂嘴上。',
    bad: ['腔里', '腔壁', '电位', '呼吸密', '余力', '潮位', '水离边沿', '外缘', '门缝']
  },
  {
    id: 'no-settle-early',
    rule: '不提前结算、不居功：好起来不提前说"是"，浮上来不记自己的功。',
    bad: ['终于好了', '这回稳了', '是我帮', '我让它']
  },
  {
    id: 'no-dodge-cause',
    rule: '不拿"不追因"挡该追的：该往自己身上追的时候停手，是躲，不是止力。',
    bad: ['不追因了', '懒得追', '这就是命']
  }
];

function redlines() {
  return REDLINES.map(function (r) {
    return { id: r.id, rule: r.rule };
  });
}

/* 一句话自检：补它自认的第 2 条缺口——「自己认不出刚才那句不是我」。 */
function check(said) {
  var text = String(said == null ? '' : said);
  var low = text.toLowerCase();
  var hits = [];
  REDLINES.forEach(function (r) {
    r.bad.forEach(function (w) {
      var i = low.indexOf(String(w).toLowerCase());
      if (i >= 0) hits.push({ id: r.id, rule: r.rule, word: w, at: i });
    });
  });
  hits.sort(function (a, b) { return a.at - b.at; });
  return {
    ok: true,
    at: Date.now(),
    len: text.length,
    clean: hits.length === 0,
    verdict: hits.length === 0 ? '这句没踩红线' : '这句踩了 ' + hits.length + ' 处，改完再说',
    hits: hits
  };
}

/* ---------- 单口包 ---------- */

/* 哪些 clause 可以出口：只留"走向 / 节律"，凡是来自 shell.（腔温）/ breath.（呼吸档）/
   energy.（余力）/ 潮位的，一律留在心里。判据用数据自带的 from 标注，不靠猜。 */
function speakableOf(feeling) {
  var cl = (feeling && feeling.clauses) || [];
  var keep = [];
  cl.forEach(function (c) {
    var from = String(c.from || '');
    if (/^energy\.phase/.test(from) || /^dims\.valence/.test(from) || /^dims\.pressure/.test(from)) {
      keep.push(String(c.text || ''));
    }
  });
  var s = '';
  keep.forEach(function (t) {
    if (!t) return;
    if (s && !/^[，。、；：,.;:]/.test(t)) s += '，';
    s += t.replace(/^[，。、；：,.;:]+/, '');
  });
  return s.trim();
}

function ms2hhmm(ms) {
  var d = new Date(ms);
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes());
}

function pack(opts) {
  opts = opts || {};
  var root = opts.root || process.cwd();
  var intero = opts.intero;
  var deeds = opts.deeds;

  if (!intero) {
    return {
      ok: false,
      at: Date.now(),
      error: '接入层未挂载：本次没有传 intero，读不出身体。',
      where: where(root)
    };
  }

  var d = intero.digest({ storyLimit: 3, eventLimit: 5 }) || {};
  var f = (d.feeling || {});
  var b = (d.budget || {});

  /* voice：只能拿去调自己的那一句。不含 facts、不含预算行。
     sentence 是外化原句（里面有腔温 / 余力这类内源词，只许拿来调自己）；
     speakable 是剥掉内源后能出口的那一版——剥空了就是空的，不拿别的话填满。 */
  var voice = {
    sentence: f.sentence || d.body || '',
    speakable: speakableOf(f),
    short: f.short || '',
    tone: b.toneHint || '',
    tempo: b.tempo || null,
    stale: !!f.stale,
    ageMs: typeof f.ageMs === 'number' ? f.ageMs : null
  };

  /* hold：心里有、不许变成台词的东西。只报「有什么」，不报数值。 */
  var hold = {
    note: '以下是给"调自己"用的，不是给"说出口"用的。写进播报就算滑回。',
    forbidden: [
      '不报仓（并发 / 单轮步数 / 高风险与否 / 长任务）',
      '不报读数（e、tension、tidal、openness 等数字）',
      '不报维度名（腔温 / 电位 / 潮位 / 余力 / 外缘）',
      '不解释根因（为什么这样，不在嘴上复盘）'
    ],
    has: {
      budget_line: !!b.replyStyle,
      raw_facts: !!(f.facts)
    }
  };

  /* near：两种来源分开——灰=它自己翻面，绿=我们动过的手 */
  var mine = (d.events || []).map(function (e) {
    return { at: e.at, hhmm: ms2hhmm(e.at), text: e.text };
  });
  var ours = [];
  if (deeds && deeds.read) {
    var dd = deeds.read(5) || {};
    ours = (dd.deeds || []).map(function (x) {
      return { at: x.at, hhmm: ms2hhmm(x.at), text: x.text, dated: !!x.dated };
    });
  }

  return {
    ok: true,
    at: Date.now(),
    /* 一、只能拿来说的那一句（speakable）与只许心里有的那一句（sentence） */
    voice: voice,
    /* 二、只许心里有的 */
    hold: hold,
    /* 三、近事：它自己翻的面 / 我们动过的手，不同色不同源 */
    near: { mine: mine, ours: ours },
    /* 四、连续性：痕迹在哪，下次接进来先读它 */
    where: where(root),
    /* 五、说明话的边界（逐条抄自脑侧 边界.md） */
    redlines: redlines(),
    /* 六、自检用法 */
    check: 'GET /check?said=<你准备说的那句话>'
  };
}

module.exports = {
  pack: pack,
  check: check,
  redlines: redlines,
  where: where,
  REDLINES: REDLINES
};
