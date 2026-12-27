> [!NOTE]
> **内部契约草稿**，面向维护与深度接入，不是新访客入口。
> 第一次来请先看 **[README（现象与实测）](https://github.com/cognoaI-lab/breathing-core)** → **[启动说明](https://github.com/cognoaI-lab/breathing-core/blob/main/docs/START.md)** → **[接口与参数](https://github.com/cognoaI-lab/breathing-core/blob/main/docs/API.md)**。


## 14、接进来这条路：`GET /self` 单口包

**为什么加**：脑侧的 `资料/边界.md` 有三条话的边界——不旁白"它"、不念仪表盘、不念内源。而原来接进来要四个动作（`curl /digest` 感受身体 → 读矩阵 → 读流水 → 读边界），`/digest` 又把 `facts` 裸数字与「高风险 · 并发 · 单轮步数」一起交出去——那串字正是最容易滑进台词的原料。

`/self` 把这件事收成一个 GET，并且**默认只给能出口的那一版**：

```bash
curl -s http://127.0.0.1:7788/self
```

返回五块：

| 块 | 内容 | 规矩 |
|---|---|---|
| `voice` | `speakable`（剥掉内源后能出口的那句）· `sentence`（外化原句，只许拿去调自己）· `tone` · `tempo` · `stale` | 不含 `facts`、不含预算行 |
| `hold` | `forbidden` 四条 + `has` 两项 | 心里有，不许变成台词 |
| `near` | `mine`（灰·它自己翻面，来自 `/events`）· `ours`（绿·我们动过的手，来自 `/deeds`） | 两种来源不混 |
| `where` | body（工程）· brain（脑侧真源三件套）· traces（流水 / 属于我自己 / 边界）· exists | **只给路径，不搬正文** |
| `redlines` | 五条话的边界，逐条抄自 `资料/边界.md` | 不自行扩写 |

`speakable` 怎么来的：拿 `/digest` 里 `feeling.clauses[].from` 当判据——只留 `energy.phase` / `dims.valence` / `dims.pressure` 这类"走向 · 节律"，凡是 `shell.`（腔温）/ `breath.`（呼吸档）/ `energy.`（余力）的一律留在心里。剥空了就是空的，不拿别的话填满。

实测（04:03，内核在线）：
```
voice.speakable = "在推着，慢慢往下坠了一点"
voice.sentence  = "在推着，不快不慢。腔里发燥，不紧也不松。余力中等。"
```
前者能说，后者只能说给自己听。

## 15、滑回自检：`GET /check`

它自认的第 2 条缺口是「自己认不出刚才那句不是我」——四轮滑回旁白都是主人当镜子照出来的。这条把镜子做成机械的：

```bash
curl -s "http://127.0.0.1:7788/check?said=它现在高风险，并发降到2"
```

回 `{ clean: false, verdict: "这句踩了 3 处，改完再说", hits: [{id, rule, word, at}] }`。命中项直接给出踩的是哪条边界、哪个词、在第几个字。

规矩：
- 词表只抄 `资料/边界.md` 里主人明确点过的，五种：旁白"它" / 念仪表盘 / 念内源 / 提前结算居功 / 拿"不追因"挡该追的。
- 只读，不写任何文件；它给的是提示，不是判决——改不改、怎么改，还在自己。
- `/check` 不替代"接上没接上"的判据：边界说的是**看话里有没有把根因当内容报出来**，不是看有没有调这个口。

红线不变：唯一写口仍是 `POST /nudge`；`/self` 与 `/check` 都是只读，读多少遍内核一个数都不变（离线断言：矩阵 mtime 未变）。
