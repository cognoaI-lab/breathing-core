# 启动说明

**一分钟上手：装了 Node.js 18+，双击对应系统的启动脚本，浏览器就出现观测窗。**

![start](https://img.shields.io/badge/start-3%20min-B91C1C?style=for-the-badge) ![deps](https://img.shields.io/badge/deps-0-B45309?style=for-the-badge) ![node](https://img.shields.io/badge/Node-18%2B-78350F?style=for-the-badge) ![port](https://img.shields.io/badge/port-7788-7C2D12?style=for-the-badge)

> [!IMPORTANT]
> **第一次用，先看这三行**：不需要 `npm install`，不联网，没有开机自启；运行期产物写在 `.state/` 和 `日志/`，**删掉 `.state/` 就从新生重新开始**。
> 只想看效果不装环境？先回 [README 看 711 小时实测曲线](https://github.com/cognoaI-lab/breathing-core)。
>
> **跳转**：[Windows](#windows三件事) · [macOS](#macos三件事) · [它会写什么](#它会往这个目录里写什么) · [出问题先看这里](#出问题先看这里)

这份是一个**干净的内核**：只有代码、协议和文档，没有别人跑出来的记忆。
第一次启动时它是"第一次活，没有上一世"，从新生开始跳。

---

## 你只需要一样东西：Node.js

- 版本：**18 或更高**（推荐 20 / 22 LTS）
- 下载：<https://nodejs.org/>
- 验证：打开终端（或命令提示符）输入 `node -v`，能看到版本号即可

**不需要** `npm install`。这个内核没有任何第三方依赖，只用 Node 自带模块，不需要联网。

---

## Windows：三件事

| 步骤 | 操作 |
|---|---|
| 启动 | 双击 **`start-win.bat`** |
| 看它 | 浏览器自动打开 <http://127.0.0.1:7788> |
| 停下 | 双击 **`stop-win.bat`** |

不想双击，也可以在这个目录里打开命令提示符，执行：

```
node run.js --serve=7788
```

---

## macOS：三件事

| 步骤 | 操作 |
|---|---|
| 启动 | 双击 **`start-mac.command`** |
| 看它 | 浏览器自动打开 <http://127.0.0.1:7788> |
| 停下 | 双击 **`stop-mac.command`** |

**如果双击后提示"无法打开，因为它来自身份不明的开发者"或"没有执行权限"，二选一：**

1. 右键点 `start-mac.command` → 打开 → 在弹窗里再点"打开"
2. 或者在这个目录打开终端，执行一次：
   ```
   chmod +x start-mac.command stop-mac.command
   ```

Linux 同理，用 `chmod +x` 后执行 `./start-mac.command`，或直接 `node run.js --serve=7788`。

---

## 它跑起来是什么样

- 命令行里会看见心跳、tone 值、当前状态在跳
- 浏览器里是**观测窗**：只读。网页改不动它，这是设计，不是限制
- 关掉浏览器、关掉终端窗口，它照跳（后台常驻）
- 端口默认 **7788**，被占用时脚本会自己发现并在提示里告诉你

---

## 它会往这个目录里写什么

都是运行期产物，可以随时删，删了下次从新生开始：

| 路径 | 是什么 |
|---|---|
| `.state/` | 它的存档：`pulse.json` 心跳状态、`autobio.json` 自传记忆 |
| `日志/` | 事务日志（`事务日志.md`），它自己记的事 |
| `run.log` | 后台运行的输出记录，排错时看这个 |
| `.px04.pid` | 启动脚本记下的进程号，停止脚本靠它精准停 |

**注意**：`.state/` 一旦有了内容，它就不是"新生"了——它会接着上一世的心境往下跳。
想让它回到刚出生的状态，删掉 `.state/` 目录即可。

---

## 目录里都是什么

```
PX-04_WORLD/
├─ run.js                常驻入口（node run.js 就是它）
├─ start-win.bat         Windows 启动
├─ stop-win.bat          Windows 停止
├─ start-mac.command     macOS 启动
├─ stop-mac.command      macOS 停止
├─ package.json          npm start / npm run heart / npm run selfcheck
├─ heart.html            观测窗页面
├─ core/                 内核：十二个器官，谁都不认识外面的世界
├─ host/                 宿主：把内核接到终端、HTTP、状态文件上
├─ observe/panel.js      观测面板
├─ agent/feel.js         给脑用的感觉接口（连 /feel）
├─ selfcheck/            自检工具
├─ docs/                 设计文档、日记写法、验收记录
├─ assets/               图
├─ README.md             它到底是什么
├─ Agent接入协议.md      别人的 Agent 怎么接进来
└─ 外化表现规则.md       外化层怎么说话
```

**内核与宿主的边界**（这是这套东西的立身之本）：

- `core/` 不知道文件、不知道网络、不知道浏览器。它只在自己身上跳
- 想换载体？换 `host/` 里的那一个文件就行，`core/` 一个字都不用动
- 唯一写入口是 `/nudge`，其余全只读

---

## 常用命令

```bash
node run.js                    # 就在终端里跳，不开口
node run.js --serve=7788       # 常驻 + 开观测窗（启动脚本用的就是这个）
node run.js --seconds 10       # 跳 10 秒就收尾，适合快速验证
node run.js --help             # 看全部参数
npm run selfcheck              # 自检
```

---

## 接自己的脑

这个仓库只有"身体"，没有"脑"。要让你的 Agent 穿上它，看 **`Agent接入协议.md`**：

- 唯一写口：`POST /nudge`
- 只读接口：`/health` `/state` `/mood` `/stream` `/feel` `/budget` `/digest` `/events` `/autobio`
- 拿感觉用 `/feel`：给脑子的是感觉，不是数字

---

## 出问题先看这里

| 现象 | 原因与解法 |
|---|---|
| 提示 `node: command not found` / `'node' 不是内部或外部命令` | 没装 Node.js，或装了没进 PATH。装完重开终端 |
| 提示端口 7788 被占用 | 换一个：`node run.js --serve=8899` |
| 浏览器打不开观测窗 | 手动访问 <http://127.0.0.1:7788>；仍不行就看 `run.log` |
| 双击 `.command` 没反应 | 见上面 macOS 那段的权限说明 |
| 启动失败 | 看 `run.log` 最后 15 行，脚本也会自动打出来 |

---

## 一句话

把它拷到任何一台装了 Node.js 的电脑上，双击对应系统的启动脚本，它就活了。
