import Foundation
import HuohuaCore
import XCTest

final class ErrorAdvisorTests: XCTestCase {
    func testExit75BusyManualRunReturnsAdvice() {
        // Real string from scripts/lib/state.js:96
        let advice = ErrorAdvisor.advise(
            exitCode: 75,
            outputLines: ["Another streak operation is in progress"]
        )

        XCTAssertNotNil(advice)
        XCTAssertTrue(advice?.title.contains("正在运行") == true)
        XCTAssertNil(advice?.settingsURL)
    }

    func testScheduledBusyExitsZeroSilentlyWithNoAdvice() {
        // Real behavior in scripts/huohua.js:657-662 (--scheduled + BUSY exits 0 silently)
        let advice = ErrorAdvisor.advise(exitCode: 0, outputLines: [])
        XCTAssertNil(advice)
    }

    func testAutomationDenied1743ReturnsPrivacyAutomationURL() {
        // Real error format from osascript + scripts/huohua.js:666
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: Command failed: osascript /app/scripts/chrome-js.applescript douyin.com ...",
                "execution error: Not authorized to send Apple events to Google Chrome. (-1743)",
            ]
        )

        XCTAssertNotNil(advice)
        XCTAssertEqual(
            advice?.settingsURL,
            URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
        )

        let localizedAdvice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: 40:43: execution error: 未被授权向“Google Chrome”发送 Apple 事件。 (-1743)",
            ]
        )
        XCTAssertEqual(localizedAdvice, advice)
    }

    func testChromeAppleScriptJavaScriptDisabledReturnsMenuPathWithoutURL() {
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: Command failed: osascript /app/scripts/chrome-js.applescript",
                "execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. To turn it on, from the menu bar, go to View > Developer > Allow JavaScript from Apple Events. (-12)",
            ]
        )

        XCTAssertNotNil(advice)
        XCTAssertNil(advice?.settingsURL)
        XCTAssertTrue(
            advice?.steps.joined(separator: "\n").contains("显示 → 开发者 → 允许 Apple 事件中的 JavaScript") == true
        )
        // ContentView shows the 「看图示」 button by matching this substring of the title.
        XCTAssertTrue(advice?.title.contains("Apple 事件中的 JavaScript") == true)
    }

    func testExit2NoFocusReturnsKeepAwakeAndChromeAdvice() {
        // Real strings from scripts/lib/chrome.js:20 and scripts/huohua.js:640, 646, 648
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "续火花: sent 0, skipped 0, failed 3, not tried 1 (aborted: no page focus)",
                "  FAIL Alice: open chat: page has no focus (Chrome in background, tab hidden or screen locked)",
                "中止: 连续 3 个目标页面没有焦点（Chrome 在后台、标签被切走或锁屏）。未处理 (1): Bob",
            ]
        )

        XCTAssertNotNil(advice)
        XCTAssertNil(advice?.settingsURL)
        let joinedSteps = advice?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("亮屏"))
        XCTAssertTrue(joinedSteps.contains("登录"))
    }

    func testExit2NotLoggedInReturnsLoginAdvice() {
        // Real strings from scripts/lib/chrome.js:252 and :262 wrapped by scripts/huohua.js:666
        let adviceNoSearch = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: ["fatal: douyin chat page not loaded or not logged in (no search box)"]
        )
        let adviceEmptyList = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: ["fatal: private message list is empty (not logged in or failed to load)"]
        )

        XCTAssertNotNil(adviceNoSearch)
        XCTAssertEqual(adviceEmptyList, adviceNoSearch)
        XCTAssertNil(adviceNoSearch?.settingsURL)
        let joinedSteps = adviceNoSearch?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("登录"))
        XCTAssertTrue(joinedSteps.contains("亮屏"))
    }

    func testChromeNoWindow1719ReturnsOpenWindowAdvice() {
        // Real string captured in stage0-spike/REPORT.md
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "40:43: execution error: “Google Chrome”遇到一个错误：不能获得“window 1”。无效的索引。 (-1719)",
            ]
        )

        XCTAssertNotNil(advice)
        XCTAssertNil(advice?.settingsURL)
        let joinedSteps = advice?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("Chrome"))
        XCTAssertTrue(joinedSteps.contains("抖音"))
    }

    func testUnknownErrorReturnsNil() {
        let advice = ErrorAdvisor.advise(
            exitCode: 1,
            outputLines: ["FAIL Bob: emoji button: NO_BUTTON"]
        )
        XCTAssertNil(advice)
    }

    func testOutputLineOverloadMatchesStderrLines() {
        let advice = ErrorAdvisor.advise(
            exitCode: 75,
            lines: [OutputLine(stream: .stderr, text: "Another streak operation is in progress")]
        )
        XCTAssertNotNil(advice)
        XCTAssertTrue(advice?.title.contains("正在运行") == true)
    }

    func testExit2UnreadableSendListReturnsResaveAdvice() {
        // Real string from scripts/huohua.js:512 wrapped by :666
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: send list /Users/jerryhuang/.douyin-huohua/list.json is unreadable; fix or re-save it with --pick-ui",
            ]
        )

        XCTAssertNotNil(advice)
        XCTAssertNil(advice?.settingsURL)
        let joinedSteps = advice?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("选择续火花好友"))
        XCTAssertTrue(joinedSteps.contains("重新") && joinedSteps.contains("保存"))
    }

    func testExit2InvalidSendHistoryReturnsBackupDeleteAndResendWarningAdvice() {
        // Real strings from scripts/lib/state.js:142 and :151 wrapped by scripts/huohua.js:666
        let adviceParseError = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: Invalid send history in /Users/jerryhuang/.douyin-huohua/last-run.json: Unexpected token } in JSON at position 10",
            ]
        )
        let adviceSchemaError = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: Invalid send history in /Users/jerryhuang/.douyin-huohua/last-run.json; restore it before retrying",
            ]
        )

        XCTAssertNotNil(adviceParseError)
        XCTAssertEqual(adviceSchemaError, adviceParseError)
        XCTAssertNil(adviceParseError?.settingsURL)
        let joinedSteps = adviceParseError?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("备份"))
        XCTAssertTrue(joinedSteps.contains("删除"))
        XCTAssertTrue(joinedSteps.contains("~/.douyin-huohua/last-run.json"))
        XCTAssertTrue(joinedSteps.contains("重复发一轮"))
    }

    func testExit2ConversationScanTimedOutReturnsForegroundChromeAdvice() {
        // Real string from scripts/lib/chrome.js:219 wrapped by scripts/huohua.js:666
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: [
                "fatal: conversation list scan timed out",
            ]
        )

        XCTAssertNotNil(advice)
        XCTAssertNil(advice?.settingsURL)
        let joinedSteps = advice?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("Chrome"))
        XCTAssertTrue(joinedSteps.contains("前台"))
        XCTAssertTrue(joinedSteps.contains("亮"))
    }

    func testExit2InvalidScheduledTimeReturnsResetAdvice() {
        let advice = ErrorAdvisor.advise(
            exitCode: 2,
            outputLines: ["fatal: Invalid Beijing scheduled time"]
        )

        XCTAssertNotNil(advice)
        XCTAssertNil(advice?.settingsURL)
        XCTAssertTrue(advice?.title.contains("发送时间") == true)
        let joinedSteps = advice?.steps.joined(separator: "\n") ?? ""
        XCTAssertTrue(joinedSteps.contains("北京时间"))
        XCTAssertTrue(joinedSteps.contains("schedule-time"))
    }
}
