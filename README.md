# Enter 换行 / Enter newline

一个配置 DeepSeek Harness (DSH) 输入框的发送键的插件：启用后默认 Enter 不再发送，而是插入换行；发送交给 Ctrl/Cmd+Enter (插话) 与 Shift+Enter (排队)。它不替换输入框、不读写草稿、也不直接调用发送按钮，只把按键重放成 composer 原本认识的手势，所以附件、引用、命令 chip (详情请查看[斜杠命令](#斜杠命令（`/`）什么时候执行)一节)、撤销历史和输入法组合态都沿用原实现

插件的核心是两套整体配置：

- 插件配置 (默认)：Enter 换行，Ctrl/Cmd+Enter 插话发送，Shift+Enter 排队发送；三个键还可以在独立设置页里逐键改成任一动作，保存时校验“至少一个换行、至少一个发送”
- 默认配置：热关闭插件，三个键全部交还给 DSH、插件完全不拦截

在插件配置之上，每一行还可以**录制任意组合键**（一行可挂多个等价键），以及把该行的原键**设为停用**（在输入框内彻底无作用，既不发送也不换行）。可绑的键不再有白名单，只有冲突检测：浏览器/系统保留键、无修饰的可打印键、`Esc` 会被当场拒绝。

设置页顶部会读取 DSH「繁忙时 Enter」的当前值，显示每个键现在实际会做什么

两套配置切换即生效、即写盘，不需要保存或重启。在此之上，当前版本把这些细节做成了默认行为：

- **绝对动作**：换行、插话、排队三个语义彼此独立，由插件决定重放哪个手势；用户改 DSH「繁忙时 Enter」不会让 Ctrl/Cmd+Enter 与 Shift+Enter 的含义漂移
- **任意键位 + 录制**：三行各有一个「录制」按钮，按下的组合键成为该行的等价键；原键与等价键共用这一行的动作，等价键可以随时用 chip 上的 `×` 移除。同样的动作可以绑在多个键上，也可以只留等价键、把原键停用
- **冲突检测**：一个键只能归一行；已被占用的组合、浏览器/系统先处理的组合（`Ctrl+W`、`F5`、`Ctrl+Shift+J` 等）、没有修饰键的可打印键（`q`、空格、方向键）以及 `Esc` 都会被拒绝并说明原因；`Ctrl+Alt+字母` 允许但提示 Windows 上等同 AltGr
- **输入法安全**：组合中的 Enter 归输入法；DSH 在 `compositionend` 后还有 10ms 的组合判定，这段窗口里的“发送”会延后重放而不是被宿主吞掉，中文选词后立刻发送不丢键 (换行重放不受影响)；这段等待中被 `Esc` 叫停的发送不会再发出去
- **补全菜单三态**：有高亮候选时让给菜单；菜单打开但没有高亮时，宿主会把它误判成提交，插件直接吞掉（不发、不换行）；没有菜单才按映射执行。页面别处的 listbox 不会让当前输入框失效
- **改版失败安全**：`[data-composer-input]` 不存在时只告警一次，并在输入框卡片内吞掉发送类 Enter（含 Ctrl/Cmd+Enter）——宁可“回车没反应”，也不把半截草稿发出去；Shift+Enter 仍由宿主换行
- **全 composer 生效**：主输入框和右侧边栏的子智能体会话一视同仁；只改前端按键映射，不改变 Host 的投递语义。
- **侧边对话联动（可选，仅旧版侧边栏）**：`dsh-better-sidebar` 0.33 及更早版本仍自带侧边对话的独立输入框与发送键；装了这类版本时，设置页会以只读方式显示它侧边对话当前的发送键，并可打开「跟随本插件的映射」——打开后本插件的 Enter 语义会被投影写入侧边栏自己的设置（Enter 换行 → 侧边栏改用 Ctrl/Cmd+Enter 发送），全程走它自己的按键实现，不抢键、不替换输入框。`dsh-better-sidebar` 0.34+ 已改用官方侧边对话的 Host composer，本插件的主输入框映射会直接生效，旧联动自动停用
- **可观测和迁移**：`window.__dshEnterNewline` 暴露预设、映射、停用开关、等价键、`busyEnter`、锚点状态、持久化位置、最近一次按键决策与菜单拦截计数；设置页「复制诊断」一键取快照。配置可导出/导入同一份 JSON 文档；浏览器存储写失败时页面会明说“只在本次会话生效”，不谎报已保存，恢复写入后提示自动撤掉
- **配置跟着 profile 走**：整份配置写进 Host 的用户设置文档（一条插件行一份），桌面端和任何打开同一 profile 的浏览器共用同一份；`localStorage` 是离线缓存与回退。1.6 不再做版本迁移，只保留一条只读的种子：新存储键缺失时把 1.5 的两个旧键读一次，保证升级后首启显示的是你原来的配置而不是默认值
- **轻量**：只有一个直接依赖 `@deepseek-ai/schemastery`（Host 用它声明可写入的设置 schema，DSH 0.2.2 与 0.3.0-rc.3 自带 3.19.0）；键位逻辑仍在浏览器半件 `client.js` (约 112 KB，含注释)，无构建步骤，用 `link:` 安装时改完保存约半秒热加载

## 安装

```sh
# npm
dsh plugin --profile web add dsh-enter-newline

# GitHub 源码（pnpm 第一次会要求放行构建脚本，按提示重试；建议钉定 commit）
dsh plugin --profile web add github:Librorum545/Enter_Newline#<commit>
```

桌面端的 profile 由应用自己的插件管理器管理：在 **设置 → 插件** 的安装入口填入 `dsh-enter-newline`。首次安装（新增了一条 Host 插件行）需要重启桌面端；只是更新本仓库的 `client.js` 时不用——DSH 0.2.x 与 0.3.x 的 client-hmr 会热加载（见「热加载」一节）。

要求 DSH `>=0.2.2-rc.5 <0.5.0-0`：同时支持 0.2.x、0.3.x 与 0.4.x（含 0.4.x 预发布版，如 `0.4.0-alpha.1`），见 `package.json` 的 `engines.dsh`。

DSH 0.3.0-rc.3 本身要求 Node `^24.22.3 || >=26.13.1`，但插件不依赖新的 Node API，`engines.node` 仍保留 `>=20`。

本插件唯一的直接依赖是 `@deepseek-ai/schemastery`（Host 声明可写入设置 schema 用的就是它，DSH 0.2.2 与 0.3.0-rc.3 自带 3.19.0）。npm 安装会一并装上；用 `link:` 把本仓库挂进 profile 时不装依赖，插件会去 profile 的 `node_modules` 里找（DSH 自己的包通常已经把它带进来）。万一找不到，插件照常工作，只是退回浏览器本地配置：设置页会显示「仅本浏览器」，控制台会有一条告警。

## 两套配置

| 配置 | Enter | Ctrl/Cmd+Enter | Shift+Enter |
|---|---|---|---|
| 插件配置（默认） | 换行 | 插话发送 | 排队发送 |
| 默认配置 | DSH 繁忙时的 Enter 行为（排队或插话） | 相反的那个投递方式 | 换行 |

- 切换配置**立即生效**、立即写盘，不需要保存，也不需要重启；「默认配置」就是最轻的关闭方式（热关闭插件），此时停用键与等价键也一并交还宿主。
- 空闲时「插话」和「排队」都只是正常发送，两者只在智能体运行时不同：插话立即进入当前回合，排队等本轮结束。
- 插件配置下，三个键可以分别改成「换行 / 插话发送 / 排队发送」；保存时会校验「至少一个换行、至少一个发送」。
- 每一行 = 原键 + 停用开关 + 若干等价键，三者共用这一行的动作：
  - 等价键来自录制，可以一次录一个、重复录多个，录制顺序就是 chip 的显示顺序；`×` 移除。
  - 停用只影响原键：它在输入框内**什么都不做**——不发送、不换行，也不回退 DSH 原生发送。等价键照常工作。
  - 停用 + 没有等价键，只要其他行还能换行/发送，就允许保存；所有可用键都变成同一种动作时才会被拒（「至少要有一个键换行」「所有可用键都设为换行」）。
  - 补全菜单（`/` 命令、`@` 引用）有高亮候选时，停用的 Enter **仍然归菜单**——这个例外从 1.3.1 起就存在，停用不推翻它。
- 任一键被改动后，「恢复插件预设」可一键回到 Enter 换行 / Ctrl/Cmd+Enter 插话发送 / Shift+Enter 排队发送（同时清掉停用与等价键），点击后立即写盘。

## 任意键位与录制

| 你想做的 | 操作 |
|---|---|
| 用 Alt+Enter 也排队 | 在「排队」那一行点「录制」，按 `Alt+Enter`；`Alt+Enter` 出现在 chip 里，点保存后生效 |
| 同一行再加一个 | 再点一次「录制」，按新的组合；一行可以挂任意多个 |
| 让 Enter 彻底不发送也不换行 | 勾选 Enter 那一行的「停用」；`Alt+Enter` 之类的等价键仍然工作 |
| 取消录制 | 按 `Esc`，「录制」按钮回到未按下的样子，草稿不变 |
| 删掉一个等价键 | 点 chip 上的 `×` |

录制只是一笔草稿：和下拉框一样，点「保存」才写盘，改动未保存时顶部会多出一行黄色的「未保存」。录制期间的按键由录制器独占（`preventDefault + stopImmediatePropagation`），不会同时触发动作或插入字符。

**会被拒绝的组合**（当场报错并说明原因，录制态退出，草稿不变）：

- 已被占用：三行的原键与全部等价键一起算，一个键只能归一行；报错会指出是哪一行。
- 浏览器/系统保留：`Ctrl/Cmd + A C D F G H J L N O P Q R S T U V W X Y Z`、`Ctrl/Cmd + 1..9`、`Ctrl/Cmd + Tab`、`Ctrl+Shift + I J C T N W P Tab Delete`、`Alt + F4 Tab Space PrintScreen`、`F1 F3 F5 F6 F10 F11 F12`。这些键浏览器会先处理，插件拦不住，绑上也“看起来生效、实际没反应”。
- 无修饰的可打印键与编辑键：`q`、`空格`、`Tab`、`Backspace`、`Delete`、方向键、`Home/End/PageUp/PageDown`。裸键会吃掉正常输入。`Enter` 与 `Shift+Enter` 是例外（它们本来就不是可打印字符）。
- `Esc`：它是录制取消键，也用于取消输入法后那段待发送。

**允许但提示一次**：`Ctrl+Alt+字母`。Windows 上 `Ctrl+Alt` 就是 AltGr，部分键盘布局会因此打出字符（`@`、`€`）；提示不阻止保存。

录制按 `event.key` 记录（显示与按键一致）；换键盘布局后需要重录。`Cmd`/`Meta` 与 `Ctrl` 归一，所以 macOS 上显示为 `Cmd+…`、存储仍是 `Ctrl+…`。

## 设置页

插件在 **设置** 里注册一页「Enter 换行」（排在「通用设置」之后）：

- 顶部两行摘要。第一行「当前生效」是此刻按键真正会发生什么（默认配置下由 `ui-conversation` 的 `busyEnter` 换算）；第二行「未保存」只在草稿与已保存不同时出现，黄字并注明「(保存后生效)」。两行都**按动作聚合**，不是逐行翻译：

  `当前生效: Ctrl+Shift+Q = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter, Alt+Enter = 排队发送`

  也就是「哪些键做什么」：停用的原键直接不出现（不需要写「已停用」），多个键做同一件事时用半角逗号并列，组与组之间按「换行 → 插话发送 → 排队发送」排列；一个可用键都没有时显示「(没有可用按键)」。
- 状态框下一行说明配置存在哪里：`已同步到 Host 设置文档` / `正在读取 Host 设置` / `仅本浏览器` / `Host 未接受写入` / `连不上 Host 设置`。
- 两张配置卡片：「默认配置」热关闭插件、把三个键交还 DSH；「插件配置」是用户自定义配置。只有选中「插件配置」时才显示三行配置、恢复插件预设、放弃和保存。
- 三行配置，每行从左到右：本行的原键（停用后变灰并加删除线）、「停用」勾选框、已录制的等价键 chips、`录制` 按钮；右侧是本行的动作下拉。
- 行内错误就地显示：录制失败（保留键/已占用/无修饰可打印键/Esc）、AltGr 提示、保存校验失败（没有换行/没有发送）。错误不写存储，也不改动已保存的配置。
- 「输入框锚点: 已检测到 / 未检测到」：DSH 改版导致 `[data-composer-input]` 不存在时会提示，并在控制台告警一次。
- 「侧边对话（dsh-better-sidebar）」：旧版（0.33 及更早）检测到它已启用时，一行只读文案显示它当前的发送键（`Enter 发送` 或 `Ctrl/Cmd+Enter 发送`），无论跟随开关开不开都跟着它的设置实时变化；开关只决定「要不要把本插件的新映射写过去」。它只有两态，所以只同步**哪个键发送**：本插件 Enter 是换行时侧边栏用 Ctrl/Cmd+Enter 发送，Enter 是发送时侧边栏用 Enter 发送，Shift+Enter 在那边始终换行。开关状态存在 `composer-enter-newline:sidechat-sync`，不随导出/导入迁移。0.34+ 已改用官方侧边对话的 Host composer，不再有独立的发送键设置：这里只显示已停用的说明，不显示开关，也不写设置；官方侧边对话的输入框由本插件的主映射直接接管。
- 「导出 / 导入」：导出当前已保存的整份文档为 JSON；粘贴同一形状的 JSON 后点「导入」立即生效。

导出内容范例：

```json
{
  "preset": "plugin",
  "bindings": { "enter": "newline", "ctrlEnter": "steer", "shiftEnter": "queue" },
  "disabled": { "enter": false, "ctrlEnter": false, "shiftEnter": false },
  "extras": { "enter": [], "ctrlEnter": [], "shiftEnter": [] }
}
```

`extras` 里是录制下来的组合键，按录制顺序排列。导入**只认这一种形状**：四个字段必须齐全、类型正确、每个组合键合法且只用一次、映射仍能换行与发送；任何一项不满足都拒绝且不写存储。会自动识别修饰键大小写（例如 `alt+enter` 会被自动规范成 `Alt+Enter`）

插件旧版本 1.3–1.5 的 `{ plugin, format: 1, … }` 信封与裸 `{ enter, ctrlEnter, shiftEnter }` 映射**不再接受**，旧配置都需要重新导出。

映射与配置保存在 **Host 的用户设置文档**里（这条插件行的 `config`，即 profile 的 `cordis.patch.yml` 里那一块），所以同一个 profile 的桌面端与任何浏览器看到的是同一份配置；改一次，另一处刷新即跟上。

两层存储，优先级从高到低：

| 层 | 位置 | 作用 |
|---|---|---|
| Host 设置文档 | profile 的 patch 文件里 `composer-enter-newline` 这条的 `config`（`preset` + 三个动作字段 + `disabled` + `extras`） | 唯一事实源：同一个 profile 共用，可手改 YAML，随 profile 备份/迁移 |
| 浏览器本地 | `composer-enter-newline:config`（同一份文档，`bindings` 嵌一层） | 离线缓存与回退：Host 读不到时照常用；每次写入都会同步 |

- **写入是乐观的**：点保存/切预设会立刻按新配置生效并写本地缓存，随后写 Host；Host 接受就显示“已同步”，拒绝或连不上则保留本地值并在页面说明「Host 未接受写入 / 连不上 Host 设置」。不会出现“说已保存、其实没存”的情况。
- **Host 不可用时**（`@deepseek-ai/schemastery` 没解析到、或设置服务没挂载）完全退回浏览器本地：只用本地存储，页面显示「仅本浏览器」。Host 没就绪期间做的保存只落本地，等它可用后再补写进文档，不会被 Host 的旧值顶回去。
- **唯一保留的兼容读取（只读）**：`composer-enter-newline:config` 不存在、而 1.5 的两个旧键（`:bindings:v1`、`:preset`）有时，插件会用它们推导出整份文档并立刻写进新键。目的只有一个：升级后第一次启动时，即使 Host 设置服务还没就绪，页面显示的也是你原来的配置而不是默认值。它不写 Host、不打标记、不删旧键；此后旧键不再被读写。Host 可用但文档里没有任何用户字段时仍以 Host 为准（那属于跨版本直接安装，本版不做迁移）。

DSH 内置的「繁忙时的发送行为」说明文字（`设置 → 通用`）属于 `ui-conversation`，不是本插件的地盘：Client locale 注册表对每个命名空间与语言只允许一个所有者，重复注册会直接抛错，所以插件不能改写那段文案，只能自己提供一页说明与配置。

## 实现方式

浏览器端插件在 window 捕获阶段把每个 keydown 规范化成 chord（`Ctrl` → `Alt` → `Shift` 顺序 + `event.key`，字母大写、`Cmd`/`Meta` 归一为 `Ctrl`、AltGr 用物理键名），再查一张「chord → 动作」的表；命中时按当前配置重放成 composer 已经认识的手势：

- 插入换行 → 重放 Shift+Enter 的 keydown，由 composer 的 Lexical 键位在同一次按键里插入换行节点。
- 插话发送 / 排队发送 → 重放普通 Enter 或 Ctrl+Enter 的 keydown。composer 的 `resolveSubmitMode` 规定：普通 Enter 走「繁忙时的发送行为」，Ctrl/Cmd+Enter 走相反的那个；插件读取该设置的当前值（`ui-conversation` 命名空间里的 `busyEnter`），据此挑选手势，所以「插话/排队」的含义不受用户改设置影响。
- 停用键 → 什么都不派发，只 `preventDefault + stopImmediatePropagation`，让这个键在输入框内彻底失效。
- 没有命中的键完全不碰：不 `preventDefault`、不记录决策（否则每次打字都会刷诊断）。「默认配置」下这张表是空的。

这张表由三行的原键与全部等价键构成，任何一次保存、导入、切换预设或 Host 采纳都会重建它；合法性与去重由浏览器半件保证，Host 只保证类型。

每次按键只派发这一个事件：再补发一次 `beforeinput` 会插入第二个换行，因为 Lexical 的 DOM 提交发生在派发返回之后。插件不直接调用发送按钮，也不读写草稿内容；附件、引用、命令 chip、撤销历史、输入法组合态都沿用原代码。

**输入法结束后的 10ms 宽限**：DSH 自己的 keymap 在 `compositionend` 之后还会把 Enter 当作组合中处理（Safari 会在 `compositionend` 之后才发 closing keydown）。插件监听组合事件，在这 12ms 窗口内把「发送类」重放推迟到窗口结束再派发（换行重放不受影响，因为 composer 先判断 Shift+Enter）。这样中文选词确认后立刻按发送不会丢键。

**补全菜单的判定分三态**：只检查 `[data-composer-card]` 内可见的 `[data-trigger-menu]`（以及旧的 `[data-composer-overlay] [role="listbox"]`）。菜单里有高亮候选（listbox 带 `aria-activedescendant`）时 Enter 归菜单；菜单可见但**没有**高亮候选时，DSH 会把 Enter 判成提交，所以插件直接把 Enter 吞掉（不发、不换行）；没有菜单时才按映射执行。页面别处出现可见的 listbox 不再让当前输入框的三个键失效；找不到 composer 卡片时退回文档级判定。

**锚点失效时失败安全**：`[data-composer-input]` 不存在时（DSH 改版），插件只告警一次，并在“输入框卡片内的可编辑块”上吞掉会触达宿主发送路径的键——普通 Enter、Ctrl/Cmd+Enter，以及你停用的键；Shift+Enter 与等价键不会被吞（它们本身发不出草稿）。宁可“回车没反应”，也不把半截草稿发出去。

设置页走 Client 的 `settings.section` 与 `settings.section.icon` 槽位：分区页由插件注册（`order: 5`，紧跟「通用设置」），导航图标与分区同 id，文案注册在插件自己的 locale 命名空间里，切换语言时整页跟随。

## 边界

- 输入法组合中的 Enter 不拦截，由输入法选中候选词。
- 草稿只读（发送中、会话不可用）时不拦截。
- 补全菜单打开时 Enter 归菜单：有高亮候选就选中它；**菜单可见但没有高亮候选时 Enter 被吞掉**（不发、不换行），先 Esc 关菜单或选中候选再换行。Shift+Enter 不受影响，仍由宿主换行。带高亮候选时，非 Enter 系的等价键也放行给菜单。
- 停用的原键在输入框内不产生任何行为；唯一例外是补全菜单有高亮候选时它仍归菜单（见上一条）。
- 命令 chip 阶段（`/命令` 已选中、`data-phase="claimed"`）仍按映射执行：插件配置下 Enter 仍然换行，提交命令请用 Ctrl/Cmd+Enter 或发送按钮（命令为什么会有这一阶段，见下方「斜杠命令什么时候执行」）。
- 同一页面内的所有 composer（含右侧边栏的子智能体会话）都生效；等价键只在这些输入框内生效，页面别处的按钮/输入框不受影响。
- 只改前端按键映射，不改变 Host 的投递语义。

### 斜杠命令（`/`）什么时候执行

`/` 命令**不是**一律“回车就执行”。DSH 按命令类型分四类，另有一种“根本不是命令”的情况，按 Enter 的后果各不相同：

| 命令类型 | 例子 | 按 Enter 的后果 |
|---|---|---|
| 客户端动作（无参数） | `/file` | 立即执行：从草稿里吃掉 `/file`，打开文件选择器，不产生模型回合 |
| 弹出选择器 | `/model` | 打开选择浮层，不执行；选完才生效 |
| 宿主裸命令（无参数） | `/compact` | 立即执行（由 DSH 在会话里运行），不产生模型回合 |
| 需要参数的命令 | `/goal`、`/feedback` | 不执行：`/goal` 变成命令 chip（`data-phase="claimed"`），补完参数后再提交才执行 |
| 未注册的名字 | `/zzz` | 不匹配任何命令，按普通文本消息发给模型 |

命令目录按会话和代理预设解析，能用的命令随环境不同；上表的名字取自默认安装。

四个影响判断的细节：

- **两条 Enter 路径**：菜单里有高亮候选时，Enter 是“选中这个候选”；菜单可见但没有高亮时，Enter 是“提交这一整行”，由 DSH 再判断它是不是命令。
- **只有行首的 `/`** 才算命令；行中间出现的 `/xxx` 是普通文本。
- **需要参数的命令按空格就会变成 chip**，不用等 Enter；变成 chip 后，在本插件配置下 Enter 仍然是换行，提交命令要用 Ctrl/Cmd+Enter 或发送按钮。
- **打错的命令**（如 `/zzz`）在 DSH 原生行为里会被当普通消息发出去；本插件配置下 Enter 本来就不是发送键，所以不会因为按 Enter 发出半截内容，如果此时补全菜单还开着且没有高亮候选，这个 Enter 会被直接吞掉（不发、不换行）。

切到「默认配置」时，以上行为全部由 DSH 决定，插件不介入。

## 诊断

插件启用期间暴露一个只读的诊断入口（与 `window.__dshMobileKeys` 同一风格）：

```js
window.__dshEnterNewline.getStatus()      // 当前状态快照
window.__dshEnterNewline.getBindings()    // 当前映射、停用开关与等价键的副本
window.__dshEnterNewline.inspect()        // 快照的格式化 JSON
```

`getStatus()` 返回：

| 字段 | 说明 |
|---|---|
| `version` | 插件版本（与 `package.json` 一致） |
| `preset` | `plugin`（插件配置）或 `dsh`（默认配置） |
| `bindings` | `{ enter, ctrlEnter, shiftEnter }` 当前映射（停用的键仍保留动作，方便恢复） |
| `disabled` | `{ enter, ctrlEnter, shiftEnter }` 原键停用开关 |
| `extras` | `{ enter, ctrlEnter, shiftEnter }` 每行录制下来的等价键（按录制顺序） |
| `busyEnter` | `ui-conversation` 的「繁忙时 Enter」：`steer` / `queue` / `unknown` |
| `anchor` | `found` / `missing` / `unknown`：是否还找得到 `[data-composer-input]` |
| `composers` | 页面上当前匹配到的 composer 数量 |
| `lastKey` | 最近一次命中这张表的按键：`{ at, chord, gesture, decision }`。`chord` 是实际按下的组合，`gesture` 是它所属的行（`enter` / `ctrlEnter` / `shiftEnter` / `null`），`decision` 说明这次为什么换行/为什么让路/为什么被吞 |
| `menuBlocks` | 被“菜单无高亮”吞掉的次数 |
| `host` | Host 持久化状态：`synced`（已同步）/ `local`（Host 还没答复，先用本地）/ `rejected`（Host 拒绝写入）/ `offline`（连不上 Host）/ `unavailable`（没有 Host 设置服务） |
| `hostRevision` | 最近一次 Host 快照的 revision（诊断并发写入用），未读到时为 `null` |
| `storage` | `host`（配置在 Host 文档里）/ `local`（只在本浏览器）/ `volatile`（浏览器存储也不可用，仅本次会话） |
| `sideChat` | 侧边对话联动：`{ present, mode, follow, namespaces, unsupported, sync }`。`present` = 检测到 `dsh-better-sidebar`；`mode` = 它当前的发送键（`enter` / `mod-enter` / `null`）；`follow` = 跟随开关；`namespaces` = 设置文档报告的命名空间条数（排查“未检测到”用，`null` 表示还没读到）；`unsupported` = 检测到 0.34+ 已移除独立的发送键设置（旧联动停用，`mode` 为 `null`）；`sync` = `off` / `on` / `rejected` / `conflict` |

`lastKey.decision` 取值：`preset-dsh`、`composing`、`readonly`、`menu-pick`、`menu-blocked`、`newline`、`native-newline`、`steer`、`queue`、`disabled`、`ime-deferred`、`anchor-missing-blocked`。没有命中的键不记录（`lastKey` 保持上一次的值）。

`getBindings()` 返回 `{ bindings, disabled, extras }` 三个部分（都是副本）。1.5 的形状是裸的三键映射，读旧形状的排障脚本需要改一行。

设置页锚点那一行右侧有「复制诊断」：把 `inspect()` 的结果复制到剪贴板，提 issue 时直接粘贴即可；剪贴板不可用时会把这段落进下方的导出文本框，手动全选复制。

## 关闭与移除

- 临时关闭：设置页切到「默认配置」，所有键（含停用键与等价键）立即恢复原生，不需要重启。
- 彻底移除：在 **插件** 面板禁用或移除本插件。禁用会立刻撤掉按键拦截和设置页；重新启用会重新加载浏览器半件。

### 热加载

本插件只有浏览器半件。DSH 的 `client-hmr` 默认每 500ms `stat` 轮询每个已加载插件行的 `client.js`，发现 mtime/ctime/size 变化就发布新的 artifact rev，并通过 `/plugins/events` 的 SSE 通知页面；页面收到 `rebuilt` 后由模块表重新装载该插件（旧实例 dispose、新实例 apply）。所以用 `link:` 安装时，改完 `client.js` 保存，约半秒后当前页面就会用新代码，**不需要禁用再启用，也不需要重启**。

需要重启的只有 Host 半件（`index.js`、`cordis.patch.yml`、新安装的插件行）：那部分在进程启动时加载。禁用/启用插件仍然是可用的手动兜底。

## 已知限制

- 依赖 composer 的 `[data-composer-input]`、卡片的 `[data-composer-card]` 与菜单的 `[data-trigger-menu]`；DSH 改版后需要同步更新（设置页的锚点自检 + `getStatus().anchor` 会提示）。锚点失效时会退化为“只告警 + 吞掉发送”，不会把半截草稿发出去。
- 「任意组合」的代价：Host 只把等价键当字符串存（不校验语义），合法性、去重、保留键全部由浏览器半件把关；手改 YAML 时写错、重复或用了保留键的条目会被静默忽略，不会让按键路径坏掉，但也**不会提示你**。改完可以用设置页确认 chip 是否还在。
- 浏览器与系统先处理的组合拦不住（`Ctrl+W`、`F5`、`Ctrl+Shift+J`、`Alt+F4` 等），录制时会直接拒绝并说明；`Ctrl+Alt+字母` 在 Windows 上等同 AltGr，允许但会提示一次，部分布局会因此打出字符。
- 录制按 `event.key` 记录（显示与按键一致），换键盘布局后需要重录。
- 1.3–1.5 导出的 `{ plugin, format: 1, … }` 文件不再被接受：本版只认单一文档形状，没有兼容解析分支。旧的导出 JSON 重新导出一次即可。
- 与其他改键插件（`keyboard-shortcut`、`composer-shortcuts` 等）不互相感知：同一个键谁先 `preventDefault` 谁生效。录之前先确认该组合在 DSH 里没被占用。
- 重放的是合成键盘事件（`isTrusted=false`）。DSH 目前不检查这个标记；插件用 `WeakSet` 忽略自己派发的事件，不会自激。
- 「插话/排队」依赖读取 `ui-conversation` 的 `busyEnter`；读不到时按 `queue` 处理。
- 会话不支持插话时，「插话发送」由 composer 自行退化为排队，与 DSH 原生行为一致。
- 输入框为空、且队列里已有消息时，走 Ctrl/Cmd 通道的动作按 DSH 原生语义变成「插话全部排队消息」。
- 配置存在 Host 设置文档里，所以同一 profile 的桌面端与浏览器共用一份；不同 profile（不同 `$DSH_HOME` 或不同 profile 名）各有各的一份。要跨 profile / 跨机器搬，仍用导出/导入。
- 浏览器存储不可用时（隐私模式、配额满）设置只对本次会话生效：设置页会明确提示，`getStatus().storage` 显示 `volatile`；之后只要有一次写入成功，提示会自动撤掉、`storage` 回到 `local`/`host`，不会一直挂着过期警告。
- Host 写入被拒或连不上时，页面会保留本地值并提示「Host 未接受写入 / 连不上 Host 设置」，`getStatus().host` 变成 `rejected` / `offline`；下一次成功保存会把文档补上。这期间不会用 Host 的旧值把你的改动顶回去。
- Host 半件声明了 `Config` schema（`preset` + 三个动作字段 + `disabled` + `extras`，全部 volatile）；装了 `link:` 又解析不到 `@deepseek-ai/schemastery` 时它会退化为“没有 Host 持久化”——插件不受影响，页面显示「仅本浏览器」。
- 侧边对话联动只适用于 `dsh-better-sidebar` 0.33 及更早版本（依赖 `pluginSettings.sidechat.submitKey`，它声明为开放字段）。它只有「发送 / 换行」两态，所以只同步 Enter 的语义，第三个键（Shift+Enter）在侧边对话里始终是换行；「停用」只作用于本插件的 composer，侧边栏的投影仍按 Enter 那一行的动作计算。它的客户端只在启动时读一次设置，写入后可能要刷新页面或重开面板才生效（它自己改设置是即时生效的）。0.34+ 已把侧边对话移到官方 Host composer 并移除这个设置，插件会按 `betterSidebar.version` 自动停用旧联动（`sideChat.unsupported: true`），不再显示或写入该设置；官方侧边对话的输入框就是主 composer，由本插件的按键映射直接接管。
- 跟随开关打开期间，如果你在侧边栏自己的设置页改了发送键，本插件会把手动改动认作「你另有选择」，自动关掉跟随并提示——它不会两个方向互相覆盖。开关关掉时本插件不写它的设置，只读显示。
- 内置的「繁忙时的发送行为」说明文字由 `ui-conversation` 拥有，插件无法替换（同一 locale 命名空间与语言只允许一个所有者）；想改那段文字只能走 DSH 上游。
- 浏览器半件由 client-hmr 热加载（见「热加载」）；Host 半件与插件行的增删仍需要重启桌面端。

## 测试

`npm test` 用最小的 React 与 window 打桩直接运行 `client.js`，再用隔离副本跑一遍 Host 半件，覆盖：

- 默认映射、已保存映射、`busyEnter` 变化时手势的翻转；
- 默认配置完全不拦截（含停用键与等价键）；
- chord 规范化（修饰键顺序、`Cmd`≡`Ctrl`、字母大写、`Space`/物理键回退）、合法性规则（保留键、无修饰可打印键、`Esc`、AltGr 警告）与归属判定；
- 等价键触发（重放的是行的手势而不是它自己）、`lastKey.chord` 与 `lastKey.gesture`；
- 停用原键（不派发、`preventDefault + stopImmediatePropagation`、等价键仍工作、菜单高亮时仍让路）；
- 录制器：录制态锁定插件自身的 keydown、`Esc` 静默取消、保留键/打印键/已占用键当场报错且不改草稿、AltGr 提示一次、chip 移除、未保存状态、卸载时撤掉捕获监听；
- 输入法组合与结束后 12ms 窗口内发送重放的延迟、换行重放的即时性，以及窗口内按 `Esc` 取消待发送（其它按键不取消）；
- 补全菜单三态（有高亮让路、无高亮吞键、页面别处的 listbox 不影响、卡片消失后的兜底）；
- 锚点缺失只告警一次，以及失败安全吞键、只读/Composition/菜单高亮的豁免；
- 诊断 API（安装、字段、映射/开关/等价键副本、`lastKey` 决策、禁用后移除、版本与 `package.json` 一致）与设置页「复制诊断」；
- 设置页两张配置卡、两行状态摘要（按动作聚合、停用键不出现、同功能多键用半角逗号、无可用键时明示；改草稿后多出一行黄色的「未保存」）、锚点显示；
- 三行动作下拉、停用勾选框、等价键 chip、保存校验（没有换行/没有发送）、保存按钮脏/净状态、恢复插件预设（同时清掉停用与等价键）、放弃恢复；
- 配置切换立即写盘并立即生效；
- 导出内容 = 存储文档、导入单一形状（缺字段/多字段/类型错/非法 chord/重复 chord/无换行/无发送/1.5 信封/裸映射），拒绝时不写存储；
- 浏览器存储写入失败时页面明确提示且不谎报“已保存”，之后写入成功时提示自动消失；
- Host 持久化：Host 有值时以它为准并镜像进本地缓存（含 `disabled`/`extras`）、只有四个旧字段的文档取默认值且不写入、Host 不可用时完全退回本地、保存/切预设/导入各写入一次（导入合并成一次，op 形状为 `preset` + 三动作 + `disabled` + `extras`）、被拒与离线的两种状态、别处改动实时采纳且不冲掉未保存草稿、`loading → ready` 的过渡与“先保存后补写”；
- 唯一保留的兼容读取：`:config` 缺失 + 旧键存在时推导出整份文档、立刻回写新键、不写 Host；`:config` 存在或损坏时的行为；旧键不再被写入；
- Host 半件：`Config` 六个字段都是 volatile、嵌套 volatile 的默认值、1.5 四字段文档照常解析、枚举与类型校验拒绝非法动作/非数组 extras/非布尔开关、`settings.configure({auto:false})` 绑定到本插件实例、拿不到 schema 工具时 `Config` 退化为 `undefined` 且模块照常加载；
- 侧边对话联动：没有 `dsh-better-sidebar` 时的说明文案、只读显示它的发送键（开关关闭时也跟随变化）、打开开关后按投影写入、写入被拒、我们自己的映射/预设变更触发的重新投影、写入进行中的旧快照不被误判为用户改动、用户手动改动导致自动关闭、`"on"` 状态重启后重新投影、命名空间按 schema 形状识别、按 `dsh-better-sidebar` 版本停用 0.34+ 已移除的旧联动（不显示开关、不写入、关闭跟随）且旧版 0.33 仍可用；
- 中英文案键齐全且「换行」文案统一。

## 许可证

[MIT](LICENSE) © 2026 Librorum
