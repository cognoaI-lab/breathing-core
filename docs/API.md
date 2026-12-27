# 呼吸之芯 · 接口与参数

**一条本地 HTTP 服务，9 个只读口 + 1 个推不坏的写口。**

![api](https://img.shields.io/badge/API-9%20read%20%2B%201%20write-B91C1C?style=for-the-badge) ![live](https://img.shields.io/badge/711h-实测-B45309?style=for-the-badge) ![nudge](https://img.shields.io/badge/nudge-%2B%2F-%200.35-78350F?style=for-the-badge) ![base](https://img.shields.io/badge/base-127.0.0.1%3A7788-7C2D12?style=for-the-badge)

> [!IMPORTANT]
> **最小可用**：`node run.js --serve=7788` 后直接 `curl http://127.0.0.1:7788/feel` 拿一句体感话，`curl http://127.0.0.1:7788/budget` 拿可执行配额。
> 想先跑起来 → [启动说明](START.md)；想看 711 小时实测 → [体检记录](LIVE-RECORD.md)。
>
> **跳转**：[核心参数](#核心参数) · [端点](#端点) · [budget 映射](#budget-的真实映射) · [运行参数](#运行参数)

默认地址：`http://127.0.0.1:7788`。启动见 [`START.md`](START.md)。

## 核心参数

| 参数 | 取值 | 711 小时实测 |
|---|---|---|
| 水位域 | 0.000 – 1.000 | 0.186 – 0.749 |
| 水位均值 | — | 0.4666 |
| 见底阈值 | 0.250 | 跌破 2,174 次 |
| 高位线 | 0.650 | — |
| 形态种类 | 7 | 切换 22,200 次 |
| 相位 | run / repair | 翻转 17,518 次 · 各 50.0% |
| 刺激上限 | ±0.350 / 次 | 600 ms 节流 · 30 次/分 |
| 水固有周期 | ≈ 3.72 s | `SEC_AMP 1.0` · 抖动 3 ms |
| 采样密度 | — | 中位 27.4 次/h |
| 种子 | `--seed` 可指定 | 同种子逐点可复现 |

手感数值的唯一出口是 `core/constants.js`，算法文件里没有硬编码数值。

## 端点

**只读是默认：** 除了 `POST /nudge`，其它接口都改不动它。

**只读是默认：** 除了 `POST /nudge`，其它接口都改不动它。

| 路径 | 方法 | 作用 | 性质 |
|---|---|---|---|
| `/` | GET | 观测窗 `heart.html` | 页面 |
| `/health` | GET | 存活探活 | 只读 |
| `/state` | GET | 当前水位、相位、形态、节律快照；`?frames=1` 附带最近 600 帧波形 | 只读 |
| `/stream` | GET | SSE 实时帧；关掉网页，进程照跳 | 流 |
| `/mood` | GET | 七维、原型、反馈、`history`；定时任务应读 `history` 而非瞬时原型 | 只读 |
| `/feel` | GET | 一句体感话 + 可核短语 + 此刻想要的（句子里没有数字） | 只读 |
| `/budget` | GET | 内态换算为可执行预算 | 只读 |
| `/digest` | GET | 一次取齐，含可直接塞进 system prompt 的整段 `body` / `wants` | 只读 |
| `/events` | GET | 最近事件流 | 只读 |
| `/autobio` | GET | 自传体记忆（跨重启） | 只读 |
| `/nudge` | POST | 唯一写口：`{"amp":0.1}`，封顶 ±0.35、600 ms 节流、30 次/分 | 写 |

## `/budget` 的真实映射

| 状态 | 输出的配额 | 人话 |
|---|---|---|
| 水位低 · 沉坠 | 并发量下调、`maxSteps` 收紧 | 不派重活，先修 |
| 水位低 · 紧绷 | `allowHighRisk` 关、`allowLongTask` 关 | 不做不可逆动作 |
| 水位回升 · 回暖 | `tempo` 加快、`replyStyle` 转向外扩 | 可以接新任务 |
| 高位震荡 · 躁动 | 并发放开、steps 分段 | 适合发散，不适合收口 |

配额字段：`concurrency`、`maxSteps`、`allowHighRisk`、`allowLongTask`、`tempo`、`replyStyle`、`toneHint`，并附 `reasons` 说明每个字段由哪个内态量触发。

## 运行参数

`node run.js` 支持：`--serve[=端口]`、`--state=路径`、`--seconds=N`、`--fps=N`、`--seed=N`、`--every=N`、`--quiet`、`--help`。

自检：`node selfcheck/run.js`。完整接入协议见 [`Agent接入协议.md`](../Agent接入协议.md)。
