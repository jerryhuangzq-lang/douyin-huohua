import AppKit
import HuohuaCore
import ServiceManagement
import SwiftUI

struct ContentView: View {
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject var model: AppModel
    @State private var showChromeGuide = false
    @State private var detailsExpanded = false
    @State private var dailySendTime: Date?
    @State private var timeSaveError = false
    @State private var automatic = AutomaticStatus(result: nil, ledger: nil)
    @State private var automaticStatusTime = Date.now
    @State private var automaticDetailsExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            if let advice = model.diagnostics { diagnostic(advice) }
            form
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 8)
        .frame(width: 420)
        .task {
            refreshAutomaticStatus()
            model.refreshOnLaunch()
            #if DEBUG
            model.showDiagnosticPreview()
            if CommandLine.arguments.contains("--preview-chrome-guide") { showChromeGuide = true }
            #endif
        }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(30))
                } catch {
                    return
                }
                refreshAutomaticStatus()
            }
        }
        .sheet(isPresented: $showChromeGuide) {
            ChromeGuideView { showChromeGuide = false }
        }
        .onChange(of: scenePhase) { phase in
            if phase == .active {
                refreshAutomaticStatus()
            }
        }
        .onChange(of: model.state) { state in
            if state == .idle { refreshAutomaticStatus() }
        }
        .onChange(of: model.lastDetails) { _ in
            detailsExpanded = false
        }
        .alert(
            model.prompt == .legacyTasks ? "发现旧的命令行定时任务" : "请先安装 App",
            isPresented: Binding(get: { model.prompt != nil }, set: { if !$0 { model.dismissPrompt() } }),
            presenting: model.prompt
        ) { prompt in
            if prompt == .legacyTasks {
                Button("移除旧的命令行定时任务", role: .destructive) {
                    model.confirmLegacyRemoval()
                }
                Button("取消", role: .cancel) { model.dismissPrompt() }
            } else {
                Button("好", role: .cancel) { model.dismissPrompt() }
            }
        } message: { prompt in
            Text(prompt == .legacyTasks
                ? "移除旧任务后，才能由这个 App 管理定时续火花。"
                : "先把 App 拖进「应用程序」再开启。")
        }
    }

    @ViewBuilder
    private var form: some View {
        let sections = Form {
            Section("准备") { chromeSetupHint }
            Section("续火") { streakControls }
            Section("自动") { scheduleControls }
            Section { logs }
        }
        .formStyle(.grouped)

        if #available(macOS 14, *) {
            sections.contentMargins(.vertical, 4, for: .scrollContent)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            sections.fixedSize(horizontal: false, vertical: true)
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "flame.fill")
                .font(.system(size: 28))
                .foregroundStyle(.orange)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("抖音续火花").font(.title2.weight(.semibold))
                    Spacer()
                    statusBadge
                }
                Text("保持 Chrome 已登录抖音网页版，并让屏幕亮着")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var statusBadge: some View {
        let running = model.state != .idle
        let color: Color = running ? .blue : model.needsAttention ? .orange : .secondary
        return HStack(spacing: 5) {
            if running {
                ProgressView().controlSize(.small).tint(.blue)
                    .accessibilityHidden(true)
            }
            Text(!running && model.needsAttention ? "需要处理" : model.state.label)
                .font(.caption.weight(.medium))
        }
        .foregroundStyle(color)
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(color.opacity(0.12), in: Capsule())
    }

    // Chrome exposes no API to flip this switch, so the app can only point at the menu item.
    private var chromeSetupHint: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "curlybraces")
                .frame(width: 23)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text("在 Chrome 里允许 Apple 事件中的 JavaScript")
                Text("Chrome 菜单栏：显示 → 开发者 → 允许 Apple 事件中的 JavaScript（只需打开一次）")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            Button("看图示") { showChromeGuide = true }
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
        .help("英文版 Chrome：View → Developer → Allow JavaScript from Apple Events")
    }

    @ViewBuilder
    private var streakControls: some View {
        actionRow(
            "立即续火花", icon: "paperplane.fill",
            subtitle: model.friendCount == 0 ? "还没选好友" : "名单中有 \(model.friendCount) 人"
        ) {
            Button("发送") { Task { await model.runNow() } }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(model.busy || model.friendCount == 0)
        }

        actionRow("选择续火花好友", icon: "person.2.fill", subtitle: "在 Chrome 里勾选名单") {
            Button(model.state == .picking ? "取消" : "选择好友", action: togglePicker)
                .buttonStyle(.bordered)
                .disabled(model.busy && model.state != .picking)
        }

        if let result = model.lastResult {
            HStack(spacing: 8) {
                Text(model.lastRunMessage ?? result.summaryText)
                    .foregroundStyle(result.failed > 0 ? Color.red : Color.secondary)
                Spacer(minLength: 0)
                Text(resultTime(result.date))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else if let message = model.lastRunMessage {
            Text(message).foregroundStyle(.secondary)
        }

        if let details = model.lastDetails, details.hasAny {
            detailsDisclosure(details)
        }
    }

    private func detailsDisclosure(_ details: RunDetails, expanded: Binding<Bool>? = nil) -> some View {
        let totalRows = details.failed.count + details.skipped.count + details.untried.count
        return DisclosureGroup("查看名单", isExpanded: expanded ?? $detailsExpanded) {
            let content = VStack(alignment: .leading, spacing: 8) {
                if !details.failed.isEmpty {
                    detailEntryGroup("失败", entries: details.failed, isFailure: true)
                }
                if !details.skipped.isEmpty {
                    detailEntryGroup("跳过", entries: details.skipped, isFailure: false)
                }
                if !details.untried.isEmpty {
                    detailNameGroup("未处理", names: details.untried)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 4)

            if totalRows > 8 {
                ScrollView { content }
                    .frame(height: 200)
            } else {
                content
            }
        }
        .foregroundStyle(.secondary)
    }

    private func detailEntryGroup(_ title: String, entries: [RunDetails.Entry], isFailure: Bool) -> some View {
        let color: Color = isFailure ? .red : .secondary
        return VStack(alignment: .leading, spacing: 4) {
            Text("\(title) (\(entries.count))")
                .font(.caption.weight(.medium))
                .foregroundStyle(color)
            ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(entry.name)
                        .font(.callout)
                        .foregroundStyle(color)
                        .textSelection(.enabled)
                    Spacer(minLength: 4)
                    Text(RunDetails.localizedReason(entry.reason))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.trailing)
                }
            }
        }
    }

    private func detailNameGroup(_ title: String, names: [String]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(title) (\(names.count))")
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
            ForEach(Array(names.enumerated()), id: \.offset) { _, name in
                Text(name)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
        }
    }

    @ViewBuilder
    private var scheduleControls: some View {
        Toggle(isOn: Binding(get: { model.scheduleOn }, set: model.setSchedule)) {
            rowTitle("每天自动续火花", subtitle: "每天自动续一次，需要 Mac 开机且已登录")
        }
        .toggleStyle(.switch)
        .disabled(model.busy)

        if let time = dailySendTime {
            DatePicker("发送时间（北京时间）", selection: Binding(
                get: { time },
                set: { saveDailySendTime($0) }
            ), displayedComponents: .hourAndMinute)
            .environment(\.calendar, DailySendTime.calendar)
            .environment(\.timeZone, DailySendTime.calendar.timeZone)
            .disabled(model.busy)
            Button("恢复默认发送时间") { saveDailySendTime(nil) }
                .disabled(model.busy)
        } else {
            Button("设定发送时间（北京时间）") { saveDailySendTime(DailySendTime.defaultValue) }
                .disabled(model.busy)
        }
        if timeSaveError {
            Text("发送时间未保存，请重试").foregroundStyle(.red)
        }

        automaticStatus
        if let warning = model.refreshWarning {
            Text(warning).foregroundStyle(.orange)
        }
    }

    private var automaticStatus: some View {
        let listPaused = model.scheduleMissingList || model.scheduleNeedsListMode
        return VStack(alignment: .leading, spacing: 4) {
            Text(automatic.message(
                at: automaticStatusTime, time: dailySendTime, list: model.friendList,
                enabled: model.scheduleOn, approval: model.needsApproval
            ))
            .foregroundStyle(model.needsApproval || listPaused ? Color.orange : Color.secondary)
            if model.needsApproval {
                Button("去登录项允许") { SMAppService.openSystemSettingsLoginItems() }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
            } else if listPaused {
                Button("选择好友", action: togglePicker)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(model.busy)
            }
            if let result = automatic.result {
                let started = AutomaticStatus.format(result.startedAt, as: "MM-dd HH:mm")
                Text("上次自动检查 · \(started)（北京时间）").font(.caption)
                if let summary = result.summary { Text(summary).font(.callout) }
                if let reason = result.reason { Text(reason).font(.callout) }
                if let hint = result.hint { Text(hint).font(.callout) }
                if let details = result.details, details.hasAny {
                    detailsDisclosure(details, expanded: $automaticDetailsExpanded)
                }
                if result.needsAutomationPermission == true, let url = ErrorAdvisor.automationSettingsURL {
                    Button("打开自动化设置") { NSWorkspace.shared.open(url) }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                }
                if result.reason == "Chrome 未开启 Apple 事件中的 JavaScript" {
                    Button("看图示") { showChromeGuide = true }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                }
                if result.exitCode != 0 {
                    Button("查看自动运行日志") {
                        NSWorkspace.shared.open(ScheduledRun.logDirectory().appendingPathComponent("scheduled.log"))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
        .foregroundStyle(.secondary)
    }

    private func refreshAutomaticStatus() {
        model.updateScheduleStatus()
        model.refreshFriendList()
        dailySendTime = DailySendTime.load()
        let next = AutomaticStatus.load()
        if next.result != automatic.result { automaticDetailsExpanded = false }
        automatic = next
        automaticStatusTime = .now
    }

    private func saveDailySendTime(_ date: Date?) {
        do {
            try DailySendTime.save(date)
            refreshAutomaticStatus()
            timeSaveError = false
        } catch {
            timeSaveError = true
        }
    }

    private func actionRow<Action: View>(
        _ title: String, icon: String, subtitle: String, @ViewBuilder action: () -> Action
    ) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .frame(width: 23)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            rowTitle(title, subtitle: subtitle)
            Spacer(minLength: 4)
            action()
        }
    }

    private func rowTitle(_ title: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
            Text(subtitle).font(.callout).foregroundStyle(.secondary)
        }
    }

    private func diagnostic(_ advice: HuohuaCore.Advice) -> some View {
        let color: Color = model.diagnosticIsError ? .red : .orange
        return HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(advice.title).bold()
                ForEach(advice.steps.indices, id: \.self) { index in
                    Text("\(index + 1). \(advice.steps[index])").font(.callout)
                }
                if let url = advice.settingsURL {
                    Button("打开系统设置") { NSWorkspace.shared.open(url) }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                } else if advice.title.contains("Apple 事件中的 JavaScript") {
                    Button("看图示") { showChromeGuide = true }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(10)
        .background(color.opacity(model.diagnosticIsError ? 0.10 : 0.12), in: RoundedRectangle(cornerRadius: 8))
    }

    private var logs: some View {
        DisclosureGroup(isExpanded: $model.logsExpanded) {
            ScrollViewReader { scroll in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(model.logs.isEmpty ? "暂无日志" : model.logs.joined(separator: "\n"))
                            .font(.system(.caption, design: .monospaced))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Color.clear.frame(height: 1).id("log-bottom")
                    }
                }
                .frame(height: min(160, max(52, CGFloat(model.logs.count) * 16 + 2)))
                .onAppear { scroll.scrollTo("log-bottom", anchor: .bottom) }
                .onChange(of: model.logs) { _ in scroll.scrollTo("log-bottom", anchor: .bottom) }
            }
            .padding(.top, 6)
        } label: {
            HStack {
                Text("运行日志")
                Spacer()
                Button {
                    let pasteboard = NSPasteboard.general
                    pasteboard.clearContents()
                    pasteboard.setString(model.logs.joined(separator: "\n"), forType: .string)
                } label: {
                    Image(systemName: "doc.on.doc")
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .help("复制日志")
                .accessibilityLabel("复制日志")
                .disabled(model.logs.isEmpty)
            }
        }
    }

    private func togglePicker() {
        if model.state == .picking {
            model.cancelPicker()
        } else {
            Task { await model.pick() }
        }
    }

    private func resultTime(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        let isToday = Calendar.current.isDateInToday(date)
        formatter.dateFormat = isToday ? "HH:mm" : "M月d日 HH:mm"
        return (isToday ? "今天 " : "") + formatter.string(from: date)
    }
}
