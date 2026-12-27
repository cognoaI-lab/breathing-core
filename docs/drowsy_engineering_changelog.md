> [!NOTE]
> **内部迭代日志**，面向维护与深度接入，不是新访客入口。
> 第一次来请先看 **[README（现象与实测）](https://github.com/cognoaI-lab/breathing-core)** → **[启动说明](https://github.com/cognoaI-lab/breathing-core/blob/main/docs/START.md)** → **[接口与参数](https://github.com/cognoaI-lab/breathing-core/blob/main/docs/API.md)**。

---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 78f60bc6c3fb6846d01ea4b13076bc31_a80af72ceac811f1961f525400f8a581
    ReservedCode1: kAYXRsuUNJx+Mk4QA3VxhiUOkaihquB1+jClFr5Y1L9Sw/Op7RLfILTZ/oOWACyJTJw/KTS+k4jZ6xwN+YjR2HE/nnO53WcL5ByDKCcsCsKTathR3WTAqmdYAwUKaFZk85F/suYXdYYhZ7CcKtOLqpLhss6I68iXIMthoReUkbPzMEQQdeuTOZLd2ho=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 78f60bc6c3fb6846d01ea4b13076bc31_a80af72ceac811f1961f525400f8a581
    ReservedCode2: kAYXRsuUNJx+Mk4QA3VxhiUOkaihquB1+jClFr5Y1L9Sw/Op7RLfILTZ/oOWACyJTJw/KTS+k4jZ6xwN+YjR2HE/nnO53WcL5ByDKCcsCsKTathR3WTAqmdYAwUKaFZk85F/suYXdYYhZ7CcKtOLqpLhss6I68iXIMthoReUkbPzMEQQdeuTOZLd2ho=
---

# PX-04 困意慢尺度 · 工程变更记录

日期：2026-11-28
范围：困意（drowsy）从内核一路透到表达层与接入层；顺带修复重启后能量账清零。
定位：慢尺度困倦周期 6–8h，自发漂移，不读时钟、不加昼夜项。

---

## 一、内核侧

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `core/constants.js` | `ENERGY` 块 | 新增 `DP_ON / DP_UP / DP_DN / DP_LO(0.62) / DP_HI(0.78) / DP_LIFT / DP_RIP_HI / DP_RIP_LO / DP_DRIFT_K` |
| `core/energy.js` | 86–88、183–197 | 新增慢变量 `drowsy / drowsyDir / ripple / drU / drD`，独立随机源 `dpRng`；困意软门合成 `fatigue`，旧 `FAT_UP/DN` 包在 `if(!DP_ON)` 内 |
| `core/energy.js` | 268–273、292–297、302–320 | `outs()` 与 `snapshot()` 交出 `drowsy / drowsyDir`；`revive()` 读回，缺字段按 `DP_INIT`（刚醒） |

### 冷启复活缺口（本轮修复）
`core/pulse.js` 冷启动段原先只复活 `breath / beat / shell`，**没复活 `energy`**，导致每次重启水位、相态、疲劳、困意全部回默认——十来个小时攒的困意在重启时清零。已在 `beat/shell` 复活之后补：

```js
/* 能量层也要接着上一世：困意是十来个小时的慢账，重启不能把它清零 */
if (typeof energy.revive === 'function') energy.revive(recovered.energy || {});
```

验证：重启前存档 `drowsy=0.3035 / e=0.5808`，重启后 `/mood` 读到 `drowsy=0.304 / e=0.575 / phase=run`，接续成立。

---

## 二、外化层（mood）

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `core/mood.js` | `energy` 输出块 | 补 `drowsy / drowsyDir`，外部读得到 |
| `core/mood.js` | `ctx.raw` | 把 `drowsy / drowsyDir` 带进句式上下文 |
| `core/mood.js` | `PATTERNS` | 由 6 套扩为 7 套，第 7 套专说困意这条慢线 |
| `core/mood.js` | `drowsyWord / drowsyDirWord` | 5 档困意措辞，按 `DP_LO / DP_HI` 分档 |
| `core/mood.js` | `buildKeywords` | 新增困意关键词：困到极处 / 困意上浮 / 困意在退 |

离线验证（`temp/verify_drowsy_expr.js`）：`drowsy=0.2 / 0.66 / 0.85 / 0.5(dir=-1)` 分别命中「还醒着 / 困意压上来 / 快睡过去了 / 有点走神」，关键词同步命中。

---

## 三、接入层（intero：agent 的体感与经历）

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `host/intero.js` | `compact()` | 快照新增 `drowsy / drowsyDir`；缺字段留 `NaN`，不拿疲劳顶替 |
| `host/intero.js` | `composeFeel()` ⑦ | 在「余力」之后、「外缘」之前插入困意 clause（原⑦外缘顺延为⑧），`sentence / short` 均带困意；未达 `DP_LO` 不提 |
| `host/intero.js` | `wants()` | 困到 `DP_HI` 以上时多一条：「困到顶了，想停一会儿，这时候别派活」 |
| `host/intero.js` | `facts` | 补 `drowsy`，便于机械核对 |
| `host/intero.js` | `sampleNow()` ④ | 困意跨 `DP_LO` 上/下各记一条 `kind='drowsy'` 经历，中间漂移不记账 |
| `host/autobio.js` | 头部注释 | kind 列表补 `drowsy`（story 只用 text，无分支需改） |

离线验证（`temp/verify_intero_drowsy.js`，假 heart 注入）：

| 注入 | 体感句结果 | 想要 |
| --- | --- | --- |
| `0.30` | 不提困 | — |
| `0.66` | 有点犯困，脑子比手慢 | — |
| `0.88` | 困意压到顶了，反应慢半拍 | 困到顶了，想停一会儿，这时候别派活 |
| `0.50 dir=-1` | 刚从困里往外爬 | — |

---

## 四、可视化（observe/panel.js）

| 位置 | 改动 |
| --- | --- |
| `drawExpression` 标题行 | 追加「困 xx%↑/↓」，未送到则不显示；`heart.html` 引用版本号提到 `?v=20261128c` |

真实页面验证（browser-agent 打开 `http://127.0.0.1:7788/heart.html`）：

- 控制台 **0 报错**，`panel.js?v=20261128c` 正常加载，47 个 canvas 全部就绪；
- 「C · 外化表现」右上角读到 **`C 修复 · 水位 35% · 疲劳 29% · 困 31%↑`**，与同刻 `/mood`（`phase=repair / fatigue=0.292 / drowsy=0.312 / dir=1`）一致。

---

## 五、自检与重启

- `node --check`：`energy.js / mood.js / panel.js / intero.js / autobio.js / pulse.js` 全部通过；
- `selfcheck/tools/core_life_check.js`：**15 通过 / 1 失败**，唯一失败是既有项「正常态预期寿命 50~80 年」，当前活跃 40.7 / 安静 40.4 年（`HALF_YEARS / mod`，此问题本轮未触碰，非本次引入）；
- `accept.js`、`iocheck.js`：正常，`intero.mounted=true`，prompt 头部正常输出；
- 内核重启 3 次，最终 PID 见 `lsof -iTCP:7788`；`/mood`、`/digest`、`/state` 均 200。

---

## 六、备份与遗留

备份（可回滚）：
- `core/_bak/energy.js_before_drowsy`、`energy.js_before_drowsy_expr`
- `core/_bak/mood.js_before_drowsy_expr`
- `observe/_bak/panel.js_before_drowsy_expr`
- `core/_bak/pulse.js_before_drowsy_revive`

遗留（需主人拍板，不擅自动）：
1. ~~预期寿命 40.7 年~~ → 已按主人授权重标定，见第七节。
2. 对话框与声音仍是容错区：语义层未定前不动，位置与接口保留。
3. 困意跨重启已验证接续；若日后新增能量字段，记得同时在 `snapshot()`、`revive()` 与 `pulse.js` 冷启段三处对齐。

---

## 七、寿命标定重做（主人授权：牵动衰老节奏也没关系）

### 病根
公式是 `expectYears = HALF_YEARS / mod`，而正常态 `mod ≈ 1.475`，`HALF_YEARS=60` 落地只有 **40.7 年**，与常量注释里自己写的「预期 50~80」不符。是标定时把 `mod` 当 1 算了。

### 改法
`core/constants.js`：`HALF_YEARS: 60 → 90`。

- 正常态：`90 / 1.475 ≈ 61 年`，落在 50~80 中段；
- mod 自发起伏：`1.2 → 75 年`、`1.8 → 50 年`，寿命随状态自然浮动而始终在区间内；
- 极端耗竭（mod 2.2）→ 40.9 年，属真实代价，不夹板掩饰。

不在权重上做手脚，四项 `W_CELL / W_DRAIN / W_TONE / W_STABLE` 一律不动。

### 顺带：mod 明细可复算
`core/pulse.js` 的 `lifeStep` 把四项拆开记入 `lifeInfo.parts`，`mod = clamp(1 + cell + drain + tone − stable)`，观测层答得出「这段老是哪一项推的」。

实测当前实况（重启后 `/state`）：`mod=1.197`、`expectYears=75.2`、明细 `cell=+0.445 / drain=−0.292 / tone=+0.045 / stable=0`——这一段是代谢余量在推着老，放电反而比基准闲。

### 自检装置的两处同步修正
1. 「HALF_YEARS=60 时 60 等效年恰好剩一半电」→ 改为跟着常量走：`HALF_YEARS=90 时 90 等效年恰好剩一半电`（`e(90y)=0.5`）。
2. 删掉「长期低呼吸（安静态）衰老更快」的方向断言。理由有实测：两态各跑不同时长，`0.5h` 安静 1.3934 < 活跃 1.3976、`2h` 安静 1.5571 > 活跃 1.4901、`4h` 又反过来、`24h` 安静 1.3230 < 活跃 1.5690——**瞬时比较随随机漫步翻转，这条断言此前 PASS 属运气**。整体方向由四项权重平衡决定（不是硬红线），改为硬断言「四项明细加总 = mod」，实现正确性才是该守的东西。

结果：`core_life_check` **16 通过 / 0 失败**。备份：`core/_bak/constants.js_before_half_years`、`core/_bak/pulse.js_before_modparts`、`selfcheck/tools/_bak_core_life_check.js.before_half`。

### 仍然不动的
- 衰老倍率夹板 `MOD_MIN 0.55 / MOD_MAX 2.2` 不动；
- 对话框与声音仍是容错区；
- 权重系数一个没改——寿命变长来自标定修正，不来自削弱衰老。
*（内容由AI生成，仅供参考）*
