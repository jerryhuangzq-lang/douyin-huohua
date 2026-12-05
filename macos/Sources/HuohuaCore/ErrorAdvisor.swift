import Foundation

/// User-facing troubleshooting advice derived from `huohua.js` exit codes and output.
public struct Advice: Sendable, Equatable {
    public let title: String
    public let steps: [String]
    public let settingsURL: URL?

    public init(title: String, steps: [String], settingsURL: URL? = nil) {
        self.title = title
        self.steps = steps
        self.settingsURL = settingsURL
    }
}

/// Maps `huohua.js` exit codes and output lines to actionable Chinese guidance.
public enum ErrorAdvisor {
    public static let automationSettingsURL = URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
    )

    public static func advise(exitCode: Int32, lines: [OutputLine]) -> Advice? {
        advise(exitCode: exitCode, outputLines: lines.map(\.text))
    }

    public static func advise(exitCode: Int32, outputLines: [String]) -> Advice? {
        // Exit 0 covers normal completion and `--scheduled` silent BUSY exits.
        guard exitCode != 0 else {
            return nil
        }

        let output = outputLines.joined(separator: "\n")

        if output.contains("-1743")
            || output.localizedCaseInsensitiveContains("not authorized to send Apple events")
        {
            return Advice(
                title: "未获得控制 Google Chrome 的自动化权限（-1743）",
                steps: [
                    "打开「系统设置 → 隐私与安全性 → 自动化」。",
                    "找到「抖音续火花」，开启其下方「Google Chrome」的权限开关。",
                    "返回应用后重新执行续火花。",
                ],
                settingsURL: automationSettingsURL
            )
        }

        if output.localizedCaseInsensitiveContains("Executing JavaScript through AppleScript is turned off") {
            return Advice(
                title: "Chrome 未开启 Apple 事件中的 JavaScript",
                steps: [
                    "切换到 Google Chrome。",
                    "点击顶部菜单栏「显示 → 开发者 → 允许 Apple 事件中的 JavaScript」。",
                    "确认勾选后再重试。",
                ],
                settingsURL: nil
            )
        }

        if output.contains("-1719") {
            return Advice(
                title: "Google Chrome 当前没有打开的窗口（-1719）",
                steps: [
                    "打开 Google Chrome 并新建一个可见窗口。",
                    "打开并登录抖音网页版私信页面，保持该窗口存在后再重试。",
                ],
                settingsURL: nil
            )
        }

        if exitCode == 75 {
            return Advice(
                title: "另一个续火花任务正在运行",
                steps: [
                    "已有选人或续火花任务正在占用运行锁，本次操作已跳过。",
                    "请等待当前任务结束（或关闭已打开的选人页面）后再试。",
                ],
                settingsURL: nil
            )
        }

        if exitCode == 2 {
            let hasNoFocus = output.localizedCaseInsensitiveContains("page has no focus")
                || output.localizedCaseInsensitiveContains("no page focus")
            let notLoggedIn = output.localizedCaseInsensitiveContains("not logged in")

            if hasNoFocus {
                return Advice(
                    title: "抖音页面失去焦点，续火花已中止",
                    steps: [
                        "运行期间请保持屏幕亮屏，不要锁屏或将 Google Chrome 最小化/切走。",
                        "确保 Google Chrome 已登录抖音网页版并停留在私信页面后再重试。",
                    ],
                    settingsURL: nil
                )
            }

            if notLoggedIn {
                return Advice(
                    title: "未登录抖音网页版或页面未加载",
                    steps: [
                        "在 Google Chrome 中打开抖音网页版并确认已登录账号。",
                        "运行期间请保持屏幕亮屏且让 Chrome 窗口可见，然后再重试。",
                    ],
                    settingsURL: nil
                )
            }

            if output.localizedCaseInsensitiveContains("is unreadable; fix or re-save it with --pick-ui") {
                return Advice(
                    title: "续火花好友名单文件损坏",
                    steps: [
                        "点击「选择续火花好友」，重新勾选并保存一次名单。",
                        "若仍无法读取，可先备份并删除 ~/.douyin-huohua/list.json 后再重新选择保存。",
                    ],
                    settingsURL: nil
                )
            }

            if output.localizedCaseInsensitiveContains("Invalid send history in") {
                return Advice(
                    title: "发送记录文件损坏",
                    steps: [
                        "先备份再删除 ~/.douyin-huohua/last-run.json（如设置了自定义目录，以报错路径为准），然后重试。",
                        "注意：删除发送记录后，今天可能会重复发一轮。",
                    ],
                    settingsURL: nil
                )
            }

            if output.localizedCaseInsensitiveContains("conversation list scan timed out") {
                return Advice(
                    title: "扫描私信会话列表超时",
                    steps: [
                        "让 Google Chrome 保持在前台、屏幕亮着，再试一次。",
                        "确保抖音网页版私信页面已加载完成后再重试。",
                    ],
                    settingsURL: nil
                )
            }

            if output.localizedCaseInsensitiveContains("Invalid Beijing scheduled time") {
                return Advice(
                    title: "定时发送时间文件格式无效",
                    steps: [
                        "在主窗口重新设定发送时间（北京时间），或点击「恢复默认发送时间」。",
                        "若仍报错，可删除 ~/.douyin-huohua/schedule-time 后重试。",
                    ],
                    settingsURL: nil
                )
            }
        }

        return nil
    }
}
