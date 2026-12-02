# douyin-huohua

自动在抖音网页版里为指定好友发送「续火花」贴纸的 macOS 小工具。

> 本项目基于你本机已登录的 Google Chrome 运行，**零第三方代码依赖**（不需要懂编程，不需要装 Git、Xcode 或运行 `npm install`）。  
> 如需作为 Claude Code Skill 使用，请查看 [`SKILL.md`](./SKILL.md)。

---

## 免责声明 / Disclaimer

**请在使用前阅读：**

* 本脚本会**代表你自动向其他用户发送消息**。这类自动化操作可能违反抖音（字节跳动）的用户协议或使用条款，存在账号被限制、警告甚至封禁的风险，是否使用及相关后果均由你自己承担。
* 本项目与抖音 / 字节跳动无任何关联，非官方工具，仅供个人学习与研究。请勿用于骚扰、营销或任何批量/商业用途。
* 脚本仅复用了你自己已登录的 Chrome 会话，**不会读取或保存你的账号密码**。若抖音网页改版导致脚本失效，请检查 `config.json` 中的页面选择器。
* 软件按「现状」提供，不附带任何担保。

---

## 一、开始前需要准备什么（依赖清单）

仅支持 **macOS（苹果电脑）**，不支持 Windows 和 Linux。你只需要准备好下面 **2 个软件**：

| 需要准备 | 说明 | 是否必装 |
| :--- | :--- | :--- |
| **Google Chrome** | 用来打开已登录的抖音网页版。**不支持** Safari、Edge、Arc 等其他浏览器。 | ✅ 必装 |
| **Node.js（16 及以上）** | 用来运行本工具的底层环境。Mac 出厂不自带，需下载官方安装包。 | ✅ 必装 |
| **Git / Xcode / Homebrew** | 本项目零第三方依赖，**不需要**装这些开发工具，也不用执行 `npm install`。 | ❌ 不需要 |

> 本工具用到的 AppleScript、`lockf`、`launchd` 均为 macOS 系统自带，无需额外安装。

---

## 二、保姆级安装与配置步骤

### 第 1 步：安装 Google Chrome 并登录抖音

1. 如果电脑里还没有 Chrome，前往 [google.com/chrome](https://www.google.com/chrome/) 下载并安装。
2. 打开 Chrome，访问 [抖音网页版](https://www.douyin.com) 并登录你的账号。
3. 登录成功后，在地址栏打开私信页：`https://www.douyin.com/chat?isPopup=1`，确认能正常看到你的聊天列表。

### 第 2 步：安装 Node.js（小白推荐官方 `.pkg` 安装包）

1. 前往 Node.js 官网：[nodejs.org](https://nodejs.org/)。
2. 下载标有 **LTS（长期支持版）** 的 **macOS 安装包（`.pkg` 格式）**。
3. 双击下载好的 `.pkg` 文件，一路点击「继续」完成安装。
   * *为什么推荐 `.pkg`？* 它会自动把 Node.js 安装到系统标准路径 `/usr/local/bin/node`，后续使用「快捷指令」和「定时任务」时都能直接找到，省去配置环境变量的麻烦。
4. **验证是否装好**：
   * 按 `Command (⌘) + 空格`，输入 `终端`（Terminal）并回车打开。
   * 输入下面这行命令并回车：
     ```bash
     node -v
     ```
   * 只要显示类似 `v20.x.x` 或 `v22.x.x`（数字大于等于 16），就说明安装成功了。

### 第 3 步：下载本项目

* **方式 A：直接下载压缩包（推荐，免装 Git）**
  1. 在本页面右上角点击绿色的 **`Code`** 按钮 → 点击 **`Download ZIP`**。
  2. 双击解压下载好的压缩包。
  3. **把解压后的文件夹移动到一个固定位置**（例如「文稿 / Documents」里），以后不要随意移动或删除它，否则定时任务和快捷指令会找不到路径。
* **方式 B：如果你会用 Git**
  ```bash
  git clone https://github.com/jerryhuangzq-lang/douyin-huohua.git
  ```

> 注意：如果是从另一台 Mac 直接拷贝文件夹，请勿附带旧电脑里的 `state/` 目录或 `~/.douyin-huohua/`。

### 第 4 步：开启 Chrome 与 macOS 权限（必做，最容易漏）

1. **开启 Chrome 的 Apple 事件 JS 权限**（默认关闭，不开无法自动点击页面）：
   * 打开 Chrome，点击屏幕最顶部菜单栏的：**`显示` → `开发者` → 勾选 `允许 Apple 事件中的 JavaScript`**。
   * *(英文系统路径：`View` → `Developer` → `Allow JavaScript from Apple Events`)*
2. **允许 macOS 自动化控制权限**：
   * 首次运行脚本时，系统会弹窗询问“是否允许「终端」（或「快捷指令」）控制 Google Chrome”，请务必点击 **「允许」**。
   * 如果不小心点了拒绝，请打开 **`系统设置 → 隐私与安全性 → 自动化`**，找到「终端」或「快捷指令」，把下面的 **Google Chrome** 开关打开。

### 第 5 步：首次运行并勾选好友名单

1. 打开「终端」，输入 `cd `（注意 `cd` 后面有一个空格），**直接把第 3 步解压好的项目文件夹拖进终端窗口里**，然后按回车进入项目目录。
2. 依次复制运行下面 4 条命令（每输一条按一次回车）：

```bash
# 1. 纯逻辑自检（不会动 Chrome，确认环境正常）
node scripts/huohua.js --self-test

# 2. 在 Chrome 中打开选人界面：勾选要续火花的好友、选择「手动」或「定时」并保存
node scripts/huohua.js --pick-ui

# 3. 预览今天将要发送的名单（只看不发）
node scripts/huohua.js --dry-run

# 4. 首次实际发送（确认弹出的权限窗口都点了「允许」）
node scripts/huohua.js --run
```

> 说明：`--pick-ui` 会列出最近 92 天聊过的会话供你勾选。勾选并保存后，如果以后想彻底停发，只需再次打开选人界面并**保存空名单**即可。

---

## 三、日常使用方式（选一种即可）

配置完成后，日常不需要再记命令，推荐下面两种最省心的方式：

### 方式一：用 Mac 自带「快捷指令」一键运行（手动触发）

适合习惯自己点一下再发的用户，以后不用开终端：

1. 打开 Mac 自带的 **「快捷指令」** App，点击顶部菜单栏 **`快捷指令 → 设置 → 高级`**，勾选 **「允许运行脚本」**。
2. 新建一个快捷指令，在右侧搜索并添加 **「运行 Shell 脚本」**。
3. 在脚本框里填入下面任意一行（把 `<项目路径>` 换成你实际放文件夹的路径）：
   ```bash
   <项目路径>/scripts/pick.command   # 修改好友名单（不发送）
   <项目路径>/scripts/run.command    # 按名单立即续火花
   ```
4. 首次运行时，弹窗询问是否允许控制 Chrome 请点「允许」。你也可以把它固定到菜单栏或程序坞，点一下就能跑。

> **如果双击 `.command` 文件被系统拦截或提示无权限**：  
> * 右键点击文件 → 选择「打开」一次即可绕过系统拦截；  
> * 如果通过 ZIP 下载后缺少执行权限，在终端进入项目目录运行一次：`chmod +x scripts/pick.command scripts/run.command`。

### 方式二：开启后台定时任务（全自动）

适合想让电脑每天自动续火的用户：

1. 先用 `--pick-ui`（或 `pick.command`）把模式设为 **「定时」** 并保存名单。
2. 在终端进入项目目录，运行一次安装命令：
   ```bash
   bash scripts/install.sh
   ```
3. **运行规则**：
   * 电脑**亮屏醒着**时每 10 分钟检查一次，按北京时间**每天最多自动尝试一次**。
   * 电脑合盖睡眠期间错过的检查，会在你唤醒亮屏后自动补跑。
   * 如果某天自动发送失败，可以随时手动运行一次 `--run`（或点 `run.command`）补发。
4. **卸载定时任务**：
   ```bash
   bash scripts/install.sh --uninstall
   ```

---

## 四、使用注意事项与常见问题（FAQ）

* **运行时需保持亮屏且不锁屏**：脚本需要把 Chrome 切到前台并获取页面焦点。锁屏、休眠或 Chrome 无法置前时，连续 3 个好友无焦点会自动中止运行。
* **保持抖音登录状态**：网页版如果掉登录或偶尔弹出滑块验证，需要在 Chrome 里手动重新登录或过一下验证。

| 遇到的问题 / 报错 | 原因与解决方法 |
| :--- | :--- |
| 终端提示 `command not found: node` | 还没安装 Node.js，或者不是用官网 `.pkg` 安装的。请按「第 2 步」下载官方 `.pkg` 重装，装完后**重开一个终端窗口**再试。 |
| 报错 `-1743` 或 `not authorized to send Apple events` | 没给 macOS 自动化权限。前往 **`系统设置 → 隐私与安全性 → 自动化`**，开启「终端」/「快捷指令」控制 Chrome 的权限。 |
| 脚本提示无法执行 JS 或控制不了 Chrome | Chrome 没开权限。检查 Chrome 顶部菜单栏 **`显示 → 开发者 → 允许 Apple 事件中的 JavaScript`** 是否已勾选。 |
| 双击 `.command` 提示「无法验证开发者」或无权限 | 右键文件选「打开」；若仍提示权限不足，在项目目录终端执行 `chmod +x scripts/pick.command scripts/run.command`。 |
| 定时任务装好了但没有自动发 | 检查两点：① 是否在 `--pick-ui` 里把模式保存为了 **「定时」**（手动模式下定时任务不会发）；② 电脑是否处于亮屏未锁屏状态。 |

---

<details>
<summary><b>五、进阶说明（完整命令、环境变量与运行机制，普通用户可忽略）</b></summary>

### 完整命令行参数

以下命令均在项目根目录执行：

```bash
node scripts/huohua.js --self-test            # 纯逻辑自检，不碰 Chrome
node scripts/huohua.js --pick-ui              # 在 Chrome 编辑名单和发送模式
node scripts/huohua.js --pick                 # 在终端编辑名单和发送模式
node scripts/huohua.js --dry-run              # 只列出目标，不发送
node scripts/huohua.js --run                  # 执行发送
node scripts/huohua.js --run --only "好友名"   # 仅对指定好友执行发送
node scripts/huohua.js --mark-sent "好友名"    # 将指定会话标记为今日已发（用于跳过）
node scripts/huohua.js --mark-failed          # 将本次运行中验证失败的会话标记为已发
node scripts/huohua.js --version              # 查看版本
```

### 名单与兜底规则

* **已有名单时**：后台定时任务仅在保存为「定时」模式后发送；保存空名单即可停发。
* **尚未配置名单时**：后台任务沿用「灰火花」和「重燃中」规则自动识别目标。

### 数据目录与环境变量

* **状态与日志目录**：默认保存在 `~/.douyin-huohua/`。可通过环境变量 `HUOHUA_HOME` 自定义路径（安装定时任务时会将该值写入 plist，手动与定时共用同一目录）。旧版位于包目录 `state/` 的记录会在首次运行时一次性复制迁移，旧文件不会被改动。
* **自定义 launchd 标签**：默认为 `com.<你的用户名>.douyin-huohua`，可通过 `HUOHUA_LABEL` 覆盖（安装和卸载必须使用同一个值）：
  ```bash
  HUOHUA_LABEL=com.example.douyin-huohua bash scripts/install.sh
  HUOHUA_LABEL=com.example.douyin-huohua bash scripts/install.sh --uninstall
  ```

### 并发锁与防重复发送机制

* 手动运行与定时任务共用一把锁：手动运行遇到占用会以退出码 `75` 退出；定时任务则等待下一次检查。
* 点击贴纸前会先写入「待核实」记录。若点击瞬间程序中断，当天重跑会列出并跳过该好友，避免重复发消息；人工确认已送达后可用 `--mark-sent "好友名"` 登记。
* 若发送记录文件损坏，程序会立即停止并输出文件路径。
* 当名单内所有好友当天均已处理完毕时，重跑会直接输出结果，跳过 Chrome 扫描。

</details>
