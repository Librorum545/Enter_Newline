# Enter 换行 / Enter newline

一个配置 DeepSeek Harness（DSH）输入框发送键的插件：启用后 Enter 插入换行，Ctrl/Cmd+Enter 插话发送，Shift+Enter 排队发送。它不替换输入框、不读写草稿，也不直接调用发送按钮，只把按键重放成 composer 原本认识的手势，因此附件、引用、命令 chip（见[斜杠命令](#斜杠命令什么时候执行)）、撤销历史和输入法组合态都沿用原实现。

- **两套配置**：默认的「插件配置」按上面的键位工作；「默认配置」热关闭插件，把全部按键交还 DSH。两者都可以在设置页即时切换。
- **逐键定制**：三个键可分别改成换行、插话发送或排队发送；每行可录制任意多个等价键，也可停用原键。保存时要求至少有一个键换行、一个键发送。
- **冲突检测**：拒绝浏览器/系统保留键、无修饰的可打印键、`Esc` 和已被占用的组合；新录制的等价键还会与 DSH 自身的快捷键查重。
- **不抢输入法与菜单**：组合中的 Enter 归输入法；补全菜单有高亮候选时让给菜单。DSH 改版导致输入框锚点缺失时，宁可吞掉发送键，也不发出半截草稿。
- **官方快捷键速查**：在 DSH 自带的快捷键速查里显示当前生效的只读键位摘要，并提供一条跳转到本插件设置页的入口。
- **配置跟着 profile 走**：配置存入 Host 设置文档，同一 profile 的桌面端和浏览器共用；浏览器本地存储作为离线缓存与回退，支持导出/导入 JSON。
- **界面语言**：设置页可选跟随系统、中文或 English，只影响本插件，不改 DSH 的全局语言。
- **命名方案库**：在当前设置页保存最多 8 套键位方案，可另存、重命名、覆盖、删除并一键应用；方案随同一 profile 的 Host 设置行共享，Host 无法保存时可在明确标注的本机模式下使用。

## 安装

```sh
# npm
dsh plugin --profile web add dsh-enter-newline

# GitHub 源码（pnpm 首次可能要求放行构建脚本，按提示重试；建议钉定 commit）
dsh plugin --profile web add github:Librorum545/Enter_Newline#<commit>
```

桌面端在 **设置 → 插件** 的安装入口填入 `dsh-enter-newline`。首次安装需要重启桌面端；仅更新浏览器半件 `client.js` 时由 client-hmr 热加载，无需重启（见[热加载](#热加载)一节）。

要求 DSH `>=0.2.2-rc.5 <0.5.0-0`（见 `package.json` 的 `engines.dsh`），支持 0.2.x、0.3.x、0.4.x；Node `>=20`。唯一运行时依赖是 `@deepseek-ai/schemastery`，npm 安装会自动装上。用 `link:` 挂载时若找不到它，插件仍可使用，只是退回浏览器本地配置，设置页会显示「仅本浏览器」。

## 两套配置

| 配置 | Enter | Ctrl/Cmd+Enter | Shift+Enter |
|---|---|---|---|
| 插件配置（默认） | 换行 | 插话发送 | 排队发送 |
| 默认配置 | DSH 繁忙时的 Enter 行为（排队或插话） | 相反的那个投递方式 | 换行 |

- 「默认配置」就是热关闭插件：切换立即生效并写盘，停用键与等价键也一并交还 DSH，见[关闭与移除](#关闭与移除)一节。空闲时「插话」和「排队」都只是正常发送，两者只在智能体运行时不同。
- 「插件配置」下，三个键可分别设为「换行 / 插话发送 / 排队发送」；保存时校验「至少一个换行、至少一个发送」。
- 每一行 = 原键 + 停用开关 + 若干等价键，三者共用这一行的动作：
  - 等价键来自录制，可重复录制，顺序就是 chip 的显示顺序；点 `×` 移除。
  - 停用只影响原键：它在输入框内什么都不做，不发送、不换行，也不回退为 DSH 原生发送；等价键照常工作。
  - 停用原键且不挂等价键也行，只要其他行还能换行、发送；所有可用键都变成同一种动作时才会被拒。
  - 补全菜单有高亮候选时，停用的 Enter 仍然归菜单。
- 「恢复插件预设」一键回到 Enter 换行、Ctrl/Cmd+Enter 插话发送、Shift+Enter 排队发送，同时清掉停用与等价键，点击后立即写盘。

## 任意键位与录制

| 你想做的 | 操作 |
|---|---|
| 用 Alt+Enter 也排队 | 在「排队」那一行点「录制」，按 `Alt+Enter`，再点「保存」 |
| 同一行再加一个 | 再点一次「录制」，按新的组合；一行可挂任意多个 |
| 让 Enter 彻底不发送也不换行 | 勾选 Enter 那一行的「停用」；`Alt+Enter` 等等价键仍然工作 |
| 取消录制 | 按 `Esc`，录制态退出，草稿不变 |
| 删掉一个等价键 | 点 chip 上的 `×` |

录制只是草稿：和下拉框一样，点「保存」才写盘；顶部出现黄色「未保存」表示还有改动没保存。录制期间按键由录制器独占，不会同时触发动作或插入字符。

以下组合会被当场拒绝（说明原因，退出录制，草稿不变）：

- 已被占用：三行的原键与全部等价键一起算，一个键只能归一行。
- 浏览器/系统保留：`Ctrl/Cmd + A C D F G H J L N O P Q R S T U V W X Y Z`、`Ctrl/Cmd + 1..9`、`Ctrl/Cmd + Tab`、`Ctrl+Shift + I J C T N W P Tab Delete`、`Alt + F4 Tab Space PrintScreen`，以及 `F1 F3 F5 F6 F10 F11 F12`。这些键浏览器会先处理，插件拦不住。
- 无修饰的可打印键与编辑键：`q`、空格、`Tab`、`Backspace`、`Delete`、方向键、`Home/End/PageUp/PageDown`。`Enter` 与 `Shift+Enter` 例外。
- `Esc`：录制取消键，也用于取消输入法后的待发送。

**允许但提示一次**：`Ctrl+Alt+字母`。Windows 上它等同 AltGr，部分键盘布局会因此打出字符（如 `@`、`€`），提示不阻止保存。

**与 DSH 快捷键查重**：录制新等价键时，会按物理键比对 DSH 官方可编辑命令的生效绑定（含通过官方 `shortcuts` 服务注册的其他插件命令）和固定键位；命中即拒绝并指出占用者，例如 `Ctrl+Shift+B — 展开／收起右侧栏`。旧等价键不会自动回溯检查，可移除后重新录制。`shortcuts` 服务不可用或平台无法识别时退回基本校验。

## 键位方案库

设置页「按键方案」下方有「键位方案库」区域，显示已保存数量（最多 8 套）和保存的条目；尚未保存任何方案时不显示占位提示。名称去掉首尾空白后必须非空且不超过 24 个 Unicode 字符，同名（不区分大小写并按 NFC 归一）会被拒绝。

- **另存当前配置**：保存当前已生效的四块配置（`preset`、`bindings`、`disabled`、`extras`），不会读取输入框里未保存的草稿，也不会取「导出 / 导入」文本框里的内容。每套方案有稳定的随机 id，只写库字段，不改变当前生效键位。
- **应用**：把该套方案的完整四块配置复制为当前生效配置，立即影响键盘行为、当前匹配、Host 当前配置写入和官方快捷键摘要。应用不会再次写库。`preset: dsh` 的热关闭方案可以保存并在之后应用，切回插件配置的方案即可恢复原来的插件键位。
- **未保存草稿**：当前手工编辑还有未保存改动时点「应用」会先出现一次点名该方案的确认；确认后当前键位和手工草稿都替换为该方案，取消则全部保留。确认框可用 `Esc` 取消，Tab 焦点限制在确认框内；确认后不会再次要求保存。
- **重命名**：只改名称，保留 id、文档内容与顺序；失败时保留输入并给出原因。
- **覆盖**：先确认覆盖目标，再选择「当前生效配置」或「按当前未保存草稿的值」作为来源。覆盖只修改目标方案，不改变当前生效配置，也不改变方案名称和位置。
- **删除**：确认后只删除指定方案；当前生效键位不会改变。
- **当前匹配**：按完整四块配置逐项比较（包含 `preset`、停用开关和等价键的顺序）；相同文档的不同方案可以同时显示为当前匹配，这只是一个派生标签，不是当前选中方案或数据库指针。手工编辑并保存、导入、切换预设或恢复预设后都会重新计算。
- **共享与写入保护**：有 Host `schemes` 字段时，库的增删改通过只含 `schemes` 路径的单个受保护写入提交，并带读取时的 revision 作为期望版本（同一套 Host 的版本栅栏）；应用方案只写当前四块，不写库也不写界面语言。每次写入完成并读回确认后才更新确认镜像。另一窗口修改库后会刷新列表与匹配，但不会自动把方案应用到本机当前键位。写入结果无法确认时会暂停库写入并显示原因，不会自动重试。
- **本机回退**：Host 不提供方案库或尚未就绪时，原键位保存、草稿和导出不受影响。可以在方案区点击「改用本机方案库」进入明确标注的「本机模式」：方案仅保存在当前浏览器的 `composer-enter-newline:schemes-local`（带版本信封），条目带「本机模式」标签；应用会立即生效并显示「仅本机 / Host 未确认」。本机模式不会把方案推送到 Host，也不会与其他窗口共享。
- **导出 / 导入不变**：导出的 JSON 仍然只有 `preset / bindings / disabled / extras` 四个字段，不含方案库、名称、id 或界面语言；带额外字段的导入仍会被拒绝，且不改变当前配置和方案库。
- **存储键**：方案库确认镜像使用 `composer-enter-newline:schemes`（`{ version: 1, schemes: [...] }`），与当前键位缓存和旧版键位迁移键分开；Host 不可写或读回不合法时不会清掉已有方案。

## 官方快捷键弹层

当前生效的键位摘要会显示在 DSH 自带的快捷键速查里（默认 `Ctrl+/`，也可从 **设置 → 通用设置 → 交互与快捷键 → 编辑快捷键** 打开）：

```text
换行设置 (Enter-Newline)
换行                    Enter
                        Alt + Enter
插话发送                Ctrl/Cmd + Enter
排队发送                Shift + Enter
点击跳转到插件设置页    暂无快捷键
```

- 摘要使用官方只读快捷键行的样式，按功能归组：同一功能有多个键时都列在右侧，每个组合各占一行；没有生效键位的动作不显示。停用的原键在末尾单独显示为「已停用（不换行、不发送）」，它所在行录制的等价键仍正常显示。
- 插件只注册一条可编辑的跳转行「点击跳转到插件设置页」，没有默认快捷键。点击它不会进入录制，而是关闭速查并打开本插件的「Enter 换行」设置页；设置已打开时直接切过去。导航项迟迟未出现时只打开设置页并给出提示。其他命令和官方快捷键配置不受影响。
- 速查的搜索框有内容时摘要隐藏，清空后恢复；切到「默认配置」时跳转行与摘要一并撤掉，切回「插件配置」后恢复。

## 设置页

插件在 **设置** 中注册一页「Enter 换行」（排在「通用设置」之后）：

- 页面标题右边是常驻的项目信息组，顺序为 **GitHub → npm → 灰色版本号 → 分段式「变更日志」入口**；窄面板下在标题栏内部换行并保持右对齐。**GitHub** 指向[仓库首页](https://github.com/Librorum545/Enter_Newline)，**npm** 指向[公开包页面](https://www.npmjs.com/package/dsh-enter-newline)；「变更日志」文字按钮指向 `CHANGELOG.md`，调用 DSH 官方文件预览 `sidebarRight.openResource` 打开；文件夹图标按钮负责打开文件资源管理器并选中 `CHANGELOG.md`
  
- 顶部「当前生效」按动作汇总此刻按键真正会发生什么，例如 `当前生效: Ctrl+Shift+Q = 换行 · Ctrl/Cmd+Enter = 插话发送 · Shift+Enter, Alt+Enter = 排队发送`。停用的原键不出现，同一动作的键用逗号并列，按「换行 → 插话发送 → 排队发送」排列；没有可用键时显示「(没有可用按键)」。「未保存」只在草稿与已保存配置不同时出现，提示保存后生效。

- 配置位置一行会显示 `已同步到 Host 设置文档` / `正在读取 Host 设置` / `仅本浏览器` / `Host 未接受写入` / `连不上 Host 设置`。

- 两张配置卡：「默认配置」热关闭插件；「插件配置」显示三行配置、恢复插件预设、放弃和保存。每行从左到右是原键（停用后置灰并加删除线）、「停用」勾选框、等价键 chip、`录制` 按钮，右侧是该行动作的下拉框。

- 错误就地显示在行内：录制失败、AltGr 提示，以及保存校验失败（没有换行/没有发送）。失败不会写存储，也不改动已保存的配置。

- 「输入框锚点：已检测到 / 未检测到」用于提示 DSH 改版后 `[data-composer-input]` 是否仍存在。

- 「导出 / 导入」：导出当前已保存的整份配置为 JSON；粘贴同样形状的 JSON 后点「导入」立即生效。导出内容即存储文档：

    ```json
    {
      "preset": "plugin",
      "bindings": { "enter": "newline", "ctrlEnter": "steer", "shiftEnter": "queue" },
      "disabled": { "enter": false, "ctrlEnter": false, "shiftEnter": false },
      "extras": { "enter": [], "ctrlEnter": [], "shiftEnter": [] }
    }
    ```

    `extras` 是各行录制下来的组合键，按录制顺序排列。导入只接受这一种四字段文档：字段必须齐全且类型正确，每个组合键合法且只用一次，映射仍能换行和发送；任一项不满足都拒绝且不写存储。修饰键大小写会自动规范（如 `alt+enter` → `Alt+Enter`）。旧版的 `{ plugin, format: 1, … }` 信封和裸三键映射不再接受。

- 「界面语言」位于「导出 / 导入」下方，可选「跟随系统 / 中文 / English」，默认跟随系统（系统语言为中文时显示中文，否则英文）。选择立即生效并保存，重载后保持，并只通过 `language` 字段写入同一 profile 的 Host 文档。它只影响本插件的设置页、导航项、快捷键速查中的摘要与跳转行、方案库文案及提示，不改变 DSH 自身的语言；语言偏好独立于键位和方案库，不写进导出的 JSON，切换语言不会改键位草稿、方案名称、库顺序或当前匹配，也不影响恢复预设或导入。

- 「侧边对话（dsh-better-sidebar）」：旧版（0.33 及更早）启用时，只读显示它当前的发送键（`Enter 发送` 或 `Ctrl/Cmd+Enter 发送`），可打开「跟随本插件的映射」。两态下只同步“哪个键发送”：本插件 Enter 是换行时侧边栏用 Ctrl/Cmd+Enter 发送，Enter 是发送时侧边栏用 Enter 发送。0.34+ 已改用官方侧边对话的 Host composer，不再显示开关，由本插件的主映射直接接管。

映射与配置保存在 Host 用户设置文档的 `composer-enter-newline` 插件行（profile 的 `cordis.patch.yml` 中那一块），同一 profile 的桌面端和任何浏览器共用一份，改一次另一处刷新即跟上。两层存储：

| 层 | 位置 | 作用 |
|---|---|---|
| Host 设置文档 | `composer-enter-newline` 行的 `config`：`preset` + 三个动作字段 + `disabled` + `extras`；界面语言为 `language`；方案库为可选的 `schemes` 数组（每项 `{ id, name, doc }`，`doc` 为完整四块配置） | 唯一事实源，同一 profile 共用，可手改 YAML，随 profile 备份或迁移；旧文档缺少 `schemes` 时读取为空库 |
| 浏览器本地 | `composer-enter-newline:config`（键位文档，`bindings` 嵌一层）、`composer-enter-newline:language`、`composer-enter-newline:schemes`（Host 确认库的镜像）；本机模式另用 `composer-enter-newline:schemes-local` | 离线缓存与回退，Host 读不到时照常用，每次写入同步；两种方案存储分开，本机模式不会被误当 Host 已确认 |

- 写入是乐观的：保存或切预设会立刻按新配置生效并写本地缓存，随后只写当前四块的 Host 路径；Host 接受就显示「已同步」，拒绝或连不上则保留本地值并提示「Host 未接受写入 / 连不上 Host 设置」。下一次成功保存会把文档补上，不会用旧值把改动顶回去；方案库与界面语言各自使用单独的写入意图，不会被当前配置写入覆盖。
- Host 不可用（`@deepseek-ai/schemastery` 没解析到或设置服务没挂载）时完全退回浏览器本地，页面显示「仅本浏览器」。Host 尚未就绪时做的保存只落本地，等它可用后再补写。
- 浏览器存储也不可用时（如隐私模式、配额满），改动只在本次会话生效，页面会明说；之后只要有一次写入成功，提示自动撤掉。
- 旧版浏览器存储只在新存储键缺失时读取一次，用来还原原来的配置并写入新键；不写 Host，也不删除旧键。

## 关闭与移除

- 临时关闭：设置页切到「默认配置」，所有键（含停用键与等价键）立即恢复原生，不需要重启；快捷键速查中的摘要与跳转行也立即撤掉。
- 彻底移除：在 **插件** 面板禁用或移除本插件。禁用会立刻撤掉按键拦截和设置页；重新启用会重新加载浏览器半件。

## 边界

- 输入法组合中的 Enter 不拦截，由输入法选中候选词。
- 草稿只读（发送中、会话不可用）时不拦截。
- 补全菜单打开时 Enter 归菜单：有高亮候选就选中；菜单可见但没有高亮候选时 Enter 被吞掉（不发、不换行），先按 Esc 关菜单或选中候选再换行。Shift+Enter 不受影响；有高亮候选时，非 Enter 系的等价键也放行给菜单。
- 停用的原键在输入框内不产生任何行为；唯一例外是补全菜单有高亮候选时仍归菜单。
- 命令 chip 阶段（`/命令` 已选中、`data-phase="claimed"`）仍按映射执行：插件配置下 Enter 仍换行，提交命令请用 Ctrl/Cmd+Enter 或发送按钮。
- 同一页面内所有 composer（含右侧边栏的子智能体会话）都生效；等价键只在输入框内生效，页面其他按钮和输入框不受影响。
- 只改前端按键映射，不改变 Host 的投递语义。

### 斜杠命令（`/`）什么时候执行

`/` 命令并非一律回车就执行。DSH 按命令类型区分，按 Enter 的后果如下（名称取自默认安装，实际可用命令随会话与代理预设而变）：

| 命令类型 | 例子 | 按 Enter 的后果 |
|---|---|---|
| 客户端动作（无参数） | `/file` | 立即执行：从草稿里吃掉 `/file` 并打开文件选择器，不产生模型回合 |
| 弹出选择器 | `/model` | 打开选择浮层，不执行；选完才生效 |
| 宿主裸命令（无参数） | `/compact` | 立即执行（由 DSH 在会话里运行），不产生模型回合 |
| 需要参数的命令 | `/goal`、`/feedback` | 不执行：`/goal` 变成命令 chip（`data-phase="claimed"`），补完参数提交后才执行 |
| 未注册的名字 | `/zzz` | 不匹配任何命令，按普通文本消息发给模型 |

- 菜单有高亮候选时，Enter 是「选中这个候选」；菜单可见但没有高亮时，Enter 是「提交这一整行」，由 DSH 判断它是不是命令。
- 只有行首的 `/` 才算命令；行中间出现的 `/xxx` 是普通文本。
- 需要参数的命令按空格就会变成 chip，不用等 Enter；变成 chip 后，插件配置下 Enter 仍是换行，提交命令要用 Ctrl/Cmd+Enter 或发送按钮。
- 打错的命令（如 `/zzz`）在 DSH 原生行为里会被当普通消息发出去；插件配置下 Enter 本就不发送，如果此时补全菜单还开着且没有高亮候选，这个 Enter 会被直接吞掉（不发、不换行）。

切到「默认配置」时，以上行为全部由 DSH 决定，插件不介入。

## 已知限制

- 依赖 composer 的 `[data-composer-input]`、`[data-composer-card]` 与 `[data-trigger-menu]`；DSH 改版后需要同步更新。锚点失效时只告警一次并吞掉发送，不会把半截草稿发出去（见 `getStatus().anchor` 与设置页的锚点自检）。
- 「任意组合」只在浏览器半件校验，Host 只把等价键当字符串存。手改 YAML 写错、重复或用了保留键的条目会被静默忽略，不会破坏按键路径，但也不会提示；可在设置页确认 chip 是否还在。
- 浏览器或系统先处理的组合（`Ctrl+W`、`F5`、`Ctrl+Shift+J`、`Alt+F4` 等）插件拦不住，录制时会直接拒绝并说明。
- 录制按 `event.key` 记录，换键盘布局后需要重录。
- 第三方改键插件（`keyboard-shortcut`、`composer-shortcuts` 等）不在检查范围内，同一个键谁先 `preventDefault` 谁生效。
- 官方快捷键速查的摘要注入与跳转依赖官方弹层结构（行标签、搜索区、设置导航等）。DSH 改版后若找不到锚点，会安静地不显示摘要、不拦截点击，主按键映射与设置页不受影响；此时仍可在官方弹层里录制官方快捷键，或直接在本插件设置页改键。`shortcuts` 服务不可用时仍会尝试显示只读摘要，但不提供跳转行与冲突检查。
- 插件界面语言只覆盖本插件自己的界面与提示，不改变 DSH 的全局语言；只内置简体中文与英文，跟随系统时其他语言显示英文。快捷键冲突提示中的占用者名称由宿主按 DSH 自己的语言提供。
- 标题栏的两个变更日志动作依赖较新的 DSH 可选能力（右侧栏 `sidebarRight.openResource` 与已挂载会话、设置页 `close` 回调、Host 认证只读路由、`remote.desktopFiles`）及随包交付的实际文件。本版按 DSH `0.3.0-rc.3` 核对接口并在隔离开发 web profile 验证，不外推为 `engines.dsh` 范围内每个旧版都具有同样能力；旧版缺少哪一项就只禁用对应段并说明原因，GitHub／npm／版本号与原有设置功能仍可使用。
- 方案库的 Host 共享写入依赖 DSH 0.3.0-rc.3 的 `ConfigForm.mutate(ops, expectedRevision)` 版本栅栏与更新后的 Host 业务校验；旧 Host 未提供可写的 `schemes` 字段时只读显示原因，可显式改用本机模式，不冒充已跨窗口同步。已验证范围与隔离环境以 `tmp/compare/改进方案-1.8.0-验证记录.md` 的实际记录为准；Windows 桌面端独立 profile 和旧版 Host 组合未宣称通过。
- 「插话/排队」依赖读取 `ui-conversation` 的 `busyEnter`，读不到时按 `queue` 处理；会话不支持插话时，「插话发送」由 composer 自行退化为排队；输入框为空且队列里已有消息时，走 Ctrl/Cmd 通道的动作会按 DSH 原生语义变成「插话全部排队消息」。
- 配置随 profile 走，不同 profile（不同 `$DSH_HOME` 或 profile 名）各存一份；跨 profile 或跨机器请用导出/导入。
- 侧边对话联动只适用于 `dsh-better-sidebar` 0.33 及更早版本，只同步“哪个键发送”：Shift+Enter 在侧边对话里始终换行，「停用」只作用于本插件的 composer，投影仍按 Enter 那一行的动作。它的客户端只在启动时读一次设置，写入后可能要刷新页面或重开面板；跟随期间若在侧边栏自己的设置里改发送键，本插件会视为你另有选择并自动关闭跟随。0.34+ 请直接依赖主映射。
- DSH 内置的「繁忙时的发送行为」说明由 `ui-conversation` 所有，插件无法改写那段文案，只能提供自己的设置页与配置。

## 实现方式

浏览器半件在 window 捕获阶段把 keydown 规范化为 chord（`Ctrl` → `Alt` → `Shift` 顺序 + `event.key`，字母大写，`Cmd`/`Meta` 归一为 `Ctrl`，AltGr 用物理键名），再查「chord → 动作」表；命中后只重放一个 composer 原本认识的合成键盘事件：

- 换行 → 重放 Shift+Enter 的 keydown，由 Lexical 键位在同一次按键里插入换行节点。
- 插话发送 / 排队发送 → 重放普通 Enter 或 Ctrl+Enter。composer 的 `resolveSubmitMode` 让普通 Enter 走 `busyEnter`、Ctrl/Cmd+Enter 走相反的那个；插件按当前 `busyEnter` 挑选，所以这两个动作的含义不随用户改设置而漂移。
- 停用键 → 不派发任何事件，只 `preventDefault + stopImmediatePropagation`。
- 没命中的键完全不碰；「默认配置」下映射表为空。

映射表由三行的原键与全部等价键构成，保存、导入、切换预设或 Host 采纳时重建；合法性与去重由浏览器半件保证，Host 只保证类型。每次按键只派发一个事件，不再补发 `beforeinput`（否则 Lexical 会插入第二个换行）。插件不调用发送按钮，也不读写草稿。重放事件带 `isTrusted=false`，DSH 目前不检查；插件用 `WeakSet` 忽略自己派发的事件，不会自激。

**输入法宽限**：DSH 的 keymap 在 `compositionend` 后约 10ms 内仍把 Enter 当作组合中处理；插件在这段时间把发送类重放延后约 12ms（留 2ms 余量），换行重放不受影响。等待期间按 `Esc` 会取消待发送，其它按键不取消。

**补全菜单三态**：只检查 `[data-composer-card]` 内可见的 `[data-trigger-menu]`（兼容旧的 `[data-composer-overlay] [role="listbox"]`）。有高亮候选（`aria-activedescendant`）时让给菜单；菜单可见但没有高亮时，宿主会把 Enter 判成提交，所以插件直接吞掉；没有菜单才按映射执行。页面别处的 listbox 不影响当前输入框；找不到卡片时退回文档级判定。

**锚点失效**：`[data-composer-input]` 不存在时只告警一次，并在输入框卡片内的可编辑块上吞掉会触达宿主发送路径的键（普通 Enter、Ctrl/Cmd+Enter 及停用键），Shift+Enter 仍由宿主换行，宁可无响应也不发出半截草稿。

设置页通过 Client 的 `settings.section` / `settings.section.icon` 槽位注册（`order: 5`，紧跟「通用设置」）。界面语言按插件自己的 `language` 偏好解析：`system` 取 `navigator.languages` 中首个受支持的语言，其余回退英文；切换时重算导航标签、快捷键跳转命令与摘要，DSH 自身界面不变。官方快捷键速查里，插件通过官方 `shortcuts.register` 只注册一条无默认键的跳转行，只读摘要克隆官方只读行的结构与 class，紧贴跳转行上方；不修改官方节点或快捷键配置。

枚举方案库通过同一 profile 的 Host 设置行 `schemes` 字段共享：每次库操作以读取时的 revision 作版本栅栏，仅提交 `schemes` 这一条路径；应用方案只走原有当前配置写入，不写库、不改界面语言。其他窗口的库修改会刷新列表和当前匹配，不自动改变当前生效键位。

## 诊断

插件启用期间暴露只读的诊断入口：

```js
window.__dshEnterNewline.getStatus()      // 当前状态快照
window.__dshEnterNewline.getBindings()    // 当前映射、停用开关与等价键的副本
window.__dshEnterNewline.inspect()        // 快照的格式化 JSON
```

`getStatus()` 的主要字段：

| 字段 | 说明 |
|---|---|
| `plugin` / `version` | 插件包名与版本（版本与 `package.json` 一致） |
| `preset` | `plugin`（插件配置）或 `dsh`（默认配置） |
| `bindings` / `disabled` / `extras` | 三行的动作映射、原键停用开关、录制下来的等价键 |
| `busyEnter` | `ui-conversation` 的「繁忙时 Enter」：`steer` / `queue` / `unknown` |
| `anchor` / `composers` | `found` / `missing` / `unknown`，以及页面上当前匹配到的 composer 数量 |
| `lastKey` | 最近一次命中的按键：`{ at, chord, gesture, decision }`；未命中的键不记录 |
| `menuBlocks` | 被“菜单无高亮”吞掉的次数 |
| `host` / `hostRevision` | Host 持久化状态（`synced` / `local` / `rejected` / `offline` / `unavailable`）及最近读到的 revision |
| `schemes` | 命名方案库状态：`status`（`host` / `local` / `loading` / `invalid` / `unavailable`）、`count`、`matching`（与当前生效配置完全相同的方案 id）、`writable`、`pending`、`unknown` 以及最近一次具名应用的 `apply` 同步状态；只放状态与计数，不暴露库正文 |
| `language` | `{ preference, resolved, system }`，分别是保存的偏好（`system` / `zh` / `en`）、当前实际使用的语言、按系统语言解析出的语言 |
| `storage` | `host`（配置在 Host 文档里）/ `local`（只在本浏览器）/ `volatile`（浏览器存储也不可用，仅本次会话） |
| `sideChat` | 侧边对话联动：`{ present, mode, follow, namespaces, unsupported, sync }`；`mode` 为 `enter` / `mod-enter` / `null`，`sync` 为 `off` / `on` / `rejected` / `conflict`，`unsupported` 表示检测到 0.34+ 已移除独立发送键设置 |

`lastKey.decision` 取值：`preset-dsh`、`composing`、`readonly`、`menu-pick`、`menu-blocked`、`newline`、`native-newline`、`steer`、`queue`、`disabled`、`ime-deferred`、`anchor-missing-blocked`。`lastKey.chord` 是实际按下的组合，`gesture` 是它所属的行（`enter` / `ctrlEnter` / `shiftEnter` / `null`）。

`getBindings()` 返回 `{ bindings, disabled, extras }` 三个部分的副本。设置页锚点一行右侧的「复制诊断」会把 `inspect()` 的结果复制到剪贴板，提 issue 时直接粘贴即可；剪贴板不可用时内容会落入下方文本框供手动复制。

## 热加载

本插件的按键逻辑全在浏览器半件 `client.js`，没有构建步骤。DSH 的 `client-hmr` 默认每 500ms 检查已加载插件行的 `client.js`，有变化时通知页面重新装载（旧实例 dispose、新实例 apply）。用 `link:` 安装时，改完保存约半秒后当前页面就会用新代码，不需要禁用再启用或重启。

Host 半件（`index.js`、`cordis.patch.yml`、新增插件行）在进程启动时加载，改动后需要重启；手动禁用/启用可作兜底。

## 测试

`npm test` 依次运行以下测试：

- `test/client.test.mjs`：用最小的 React 与 window 打桩运行 `client.js`，覆盖默认与自定义映射、`busyEnter` 变化、停用与等价键、chord 规范化与校验、录制器、输入法宽限、补全菜单三态、锚点失败安全、诊断 API、设置页交互与校验、设置页标题栏与分段「变更日志」入口、官方预览/桌面定位的能力降级与失败路径、导出/导入、配置切换、浏览器存储失败、Host 同步与回退、旧存储兼容、侧边对话联动、界面语言与中英文案。
- `test/shortcut-reference.test.mjs`：用 happy-dom 的真实 DOM、事件与 `MutationObserver` 覆盖官方快捷键速查：摘要分组与停用行、搜索隐藏与恢复、跳转点击与退路、生命周期清理，以及录制时对官方可编辑命令、固定键位和平台修饰键的冲突检测。
- `test/host.test.mjs`：验证 Host 半件 `Config` 的字段顺序与全部 volatile（含 1.8.0 的 `schemes`）、默认值与类型/业务校验、旧文档兼容、`settings.configure({ auto: false })` 绑定、认证只读 `CHANGELOG.md` 位置查询（仅报告自身安装旁的真实文件、缺失/无 webServer/路由冲突时安全降级），以及 `schemastery` 不可解析时隔离副本的降级加载。
- `test/schemes.test.mjs`：让 Host 的 `schemes.js` 与浏览器半件内置的等价纯校验在同一语料上对照（名称边界、emoji/组合字符、id、重名规则、严格四块解析、非法/多余字段、8 套上限、四块相等才匹配），并验证 reducer 不改变输入、深拷贝、顺序与新 id。
- `scripts/verify-180-dom.mjs`：在 happy-dom 真实 DOM 上加载 `client.js` 的真实设置页，驱动方案库的创建、名称校验、重命名、未保存草稿确认/取消（Esc）、应用、覆盖（手动草稿来源）、删除、`dsh` 与插件预设互切、界面语言隔离、导出/导入拒绝、外部 Host 刷新、拒绝后的输入保留、本机回退警告及双页面共享 Host 场景。

真实浏览器（Edge）验证、隔离 dev-web profile 以及能力边界详情记录在 [1.8.0 验证记录](tmp/compare/改进方案-1.8.0-验证记录.md)。打桩与 DOM 驱动不能替代真实输入法、补全菜单和 HMR；这些能力的真实浏览器验证状态在记录中逐项标明。

## 许可证

[MIT](LICENSE) © 2026 Librorum
