# douyin-huohua

自动在抖音网页版里为需要的会话发送「续火花」贴纸。Drives your logged-in Chrome (macOS) to keep Douyin chat streaks alive. Also usable as a Claude Code skill (see `SKILL.md`).

## 免责声明 / Disclaimer

**请在使用前阅读。**

- 本脚本会**代表你自动向其他用户发送消息**。这类自动化可能违反抖音（字节跳动）的用户协议或使用条款，可能导致账号被限制、警告甚至封禁。是否使用、风险与后果均由你自己承担。
- 本项目与抖音/字节跳动无任何关联，非官方工具。
- 仅供个人学习与研究。请勿用于骚扰、营销或任何批量/商业用途，请勿修改后向不知情的人群发送消息。
- 脚本使用你自己已登录的浏览器会话，不读取、不保存你的账号密码。页面结构变化后脚本可能失效，请自行检查 `config.json` 里的选择器。
- 软件按「现状」提供，不附带任何担保。

This script **automatically sends messages to other people on your behalf**. Such automation may violate Douyin's (ByteDance's) Terms of Service and could lead to warnings, restrictions or a ban on your account. Use at your own risk. This is an unofficial project, not affiliated with Douyin/ByteDance, intended for personal use only — not for spam, marketing or bulk/commercial use. Provided "as is", without warranty of any kind.

## 安装与准备 / Setup & Install

> **系统要求**：仅支持 **macOS**（Windows / Linux 不支持，脚本依赖 macOS 的 AppleScript、`lockf` 与 `launchd`）。
> 本项目**零第三方依赖**，无需 `npm install`，也无需安装 Git 或 Xcode。

### 1. 安装必备软件

1. **Google Chrome**：必须使用 Chrome（不支持 Safari / Edge / Arc）。安装后打开 `https://www.douyin.com` 并登录你的抖音账号，确认能正常打开私信页 `https://www.douyin.com/chat?isPopup=1`。
2. **Node.js（≥ 16）**：macOS 出厂不带 Node.js。前往 [nodejs.org](https://nodejs.org/) 下载 macOS `.pkg` 安装包直接安装即可（会安装到 `/usr/local/bin/node`，可被快捷指令和定时任务直接找到）。

### 2. 获取项目

- **方式 A（免装 Git，推荐零开发背景用户）**：打开 GitHub 仓库页面，点击 `Code` → `Download ZIP`，解压到一个固定目录（如「文稿」下）。
- **方式 B（使用 Git）**：
  ```bash
  git clone https://github.com/jerryhuangzq-lang/douyin-huohua.git
  ```
  > 如从其他电脑直接拷贝文件夹，请勿附带旧机器的 `state/` 目录或 `~/.douyin-huohua/`。

### 3. 开启 Chrome 与 macOS 权限（必做）

1. **开启 Chrome 的 Apple 事件 JS 权限**（默认关闭，不开无法控制页面）：
   - 打开 Chrome 顶部菜单栏：**`显示 (View)` → `开发者 (Developer)` → 勾选 `允许 Apple 事件中的 JavaScript`（`Allow JavaScript from Apple Events`）**。
2. **允许 macOS 自动化控制权限**：
   - 首次运行时系统会弹窗询问是否允许「终端」（或「快捷指令」）控制 **Google Chrome**，请务必点击**允许**。
   - 如不慎拒绝（报错 `-1743` 或 `not authorized to send Apple events`），请前往 **`系统设置 → 隐私与安全性 → 自动化`** 中开启对应权限。

### 4. 首次初始化

打开「终端」，进入项目目录后依次执行：

```bash
cd <项目目录>
node scripts/huohua.js --self-test   # 1. 纯逻辑自检，不碰 Chrome
node scripts/huohua.js --pick-ui     # 2. 在 Chrome 勾选名单与发送模式（手动/定时）并保存
node scripts/huohua.js --dry-run     # 3. 预览待发送名单，不发送
node scripts/huohua.js --run         # 4. 首次实发，确认权限弹窗均已允许
```

## 使用 / Usage

以下命令在仓库目录执行：

```bash
node scripts/huohua.js --self-test   # 纯逻辑自检，不碰 Chrome
node scripts/huohua.js --pick-ui     # 在 Chrome 编辑名单和发送模式
node scripts/huohua.js --pick        # 在终端编辑名单和发送模式
node scripts/huohua.js --dry-run     # 只列出目标，不发送
node scripts/huohua.js --run         # 发送
node scripts/huohua.js --run --only "好友名"
node scripts/huohua.js --mark-sent "好友名"   # 把指定会话标记为今天已发送（不发送，用于跳过）
node scripts/huohua.js --mark-failed          # 把本次运行里验证失败的会话标记为已发送
node scripts/huohua.js --version
```

用 `--pick-ui` 在 Chrome 勾选最近 92 天聊过的会话，选择「手动」或「定时」后保存。页面只编辑名单。用 `--dry-run` 查看待发送名单，或用 `--run` 发给勾选会话。已有名单时，后台任务只在保存为定时模式后发送；还没有名单时，后台任务沿用灰火花和「重燃中」规则。保存空名单即可停发。

在 macOS「快捷指令」中，添加「运行 Shell 脚本」并填入下面任一行（`<repo>` 换成本仓库路径；首次使用需在「快捷指令」设置中开启允许运行脚本，并在弹窗时允许控制 Chrome）。无需打开终端。

```sh
<repo>/scripts/pick.command   # 改名单，不发送
<repo>/scripts/run.command    # 按名单立即续火
```

> 通过 ZIP 下载时若 `.command` 文件缺少执行权限，可在终端运行一次 `chmod +x scripts/pick.command scripts/run.command`；直接双击如被系统拦截，右键选择「打开」一次即可。

### 运行注意事项

- **保持亮屏且不锁屏**：脚本需要把 Chrome 置前并让页面获得焦点（`document.hasFocus()`）；锁屏、休眠或 Chrome 无法置前时，连续 3 个目标无焦点会中止运行。
- **保持抖音登录态**：网页版掉登录或偶尔触发验证时，需在 Chrome 中手动重新登录或过一下验证。

## 定时任务 / Scheduled job

```bash
bash scripts/install.sh              # launchd 任务：醒着时每 10 分钟检查，按北京时间每天最多尝试一次
bash scripts/install.sh --uninstall
```

机器睡眠期间错过的检查会在唤醒时合并触发；定时任务开始时即记录当天的尝试，失败后可以用 `--run` 手动重试。launchd 标签默认为 `com.<你的用户名>.douyin-huohua`，可用环境变量覆盖（安装和卸载时要使用同一个值）：

```bash
HUOHUA_LABEL=com.example.douyin-huohua bash scripts/install.sh
HUOHUA_LABEL=com.example.douyin-huohua bash scripts/install.sh --uninstall
```

运行记录与日志保存在 `~/.douyin-huohua/`（可用环境变量 `HUOHUA_HOME` 改位置；定时任务安装时会把该值写入 plist，手动运行与定时任务共用同一目录）。旧版放在包目录 `state/` 里的记录会在首次运行时一次性复制过来，之后只读新位置，旧文件不会被改动。

手动与定时任务共用一把锁。手动运行遇到占用会以 75 退出；定时任务等下一次检查。点击贴纸前会先保存待核实记录。如果点击时程序中断，当天重跑会列出并跳过该好友。核实已经送达后可用 `--mark-sent "好友名"` 登记。发送记录损坏时会停止并报告文件路径。名单中所有人当天都已处理时，重跑会直接显示结果，省去 Chrome 扫描。
