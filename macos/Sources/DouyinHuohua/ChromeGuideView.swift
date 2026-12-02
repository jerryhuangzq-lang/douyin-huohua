import SwiftUI

/// Step-by-step picture of Chrome's menus for enabling "Allow JavaScript from Apple Events".
/// Drawn rather than screenshotted: real screenshots carry the user's tabs and contacts.
struct ChromeGuideView: View {
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("打开 Chrome 的 Apple 事件 JavaScript")
                    .font(.title3.weight(.semibold))
                Spacer()
                Button("完成", action: done)
                    .keyboardShortcut(.cancelAction)
            }

            step(1, "切换到 Chrome，点菜单栏里的「显示」") { MenuBarMock() }
            step(2, "把鼠标移到最下面的「开发者」") {
                MenuMock(items: GuideItems.viewMenu, pointAt: GuideItems.viewMenu.count - 1)
            }
            step(3, "点「允许 Apple 事件中的 JavaScript」，前面出现 ✓ 就好了") {
                MenuMock(items: GuideItems.developerMenu, pointAt: GuideItems.developerMenu.count - 1)
            }

            Text("只需要设置一次。英文版 Chrome：View → Developer → Allow JavaScript from Apple Events")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(20)
        .frame(width: 540)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func step<Picture: View>(
        _ number: Int, _ text: String, @ViewBuilder picture: () -> Picture
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("\(number)")
                    .font(.callout.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: 22, height: 22)
                    .background(.orange, in: Circle())
                    .accessibilityHidden(true)
                Text(text).font(.body.weight(.medium))
            }
            picture()
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)
        }
        .padding(14)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("第 \(number) 步：\(text)")
    }
}

struct GuideItem: Hashable {
    var title: String
    var shortcut: String = ""
    var checked = false
    var dimmed = false
    var submenu = false
    var separatorBefore = false
}

enum GuideItems {
    static let viewMenu: [GuideItem] = [
        .init(title: "总是显示书签栏", shortcut: "⇧⌘B", checked: true),
        .init(title: "在全屏模式下始终显示工具栏", shortcut: "⇧⌘F", checked: true),
        .init(title: "总是显示完整网址"),
        .init(title: "强制重新加载此页", shortcut: "⇧⌘R", separatorBefore: true),
        .init(title: "进入全屏幕", shortcut: "⌃⌘F", separatorBefore: true),
        .init(title: "放大", shortcut: "⌘+"),
        .init(title: "缩小", shortcut: "⌘−"),
        .init(title: "开发者", submenu: true, separatorBefore: true),
    ]

    static let developerMenu: [GuideItem] = [
        .init(title: "显示源代码", shortcut: "⌥⌘U"),
        .init(title: "开发者工具", shortcut: "⌥⌘I"),
        .init(title: "检查元素", shortcut: "⌥⌘C"),
        .init(title: "JavaScript 控制台", shortcut: "⌥⌘J"),
        .init(title: "允许 Apple 事件中的 JavaScript", checked: true),
    ]
}

private struct PointerArrow: View {
    var systemName: String

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: 20, weight: .bold))
            .foregroundStyle(.orange)
            .shadow(color: .black.opacity(0.25), radius: 1, y: 1)
    }
}

/// Chrome's menu bar with 「显示」 highlighted and an arrow pointing up at it.
private struct MenuBarMock: View {
    private let items = ["文件", "编辑", "显示", "历史记录", "书签", "窗口", "帮助"]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "apple.logo")
                Text("Chrome").fontWeight(.bold)
                ForEach(items, id: \.self) { item in
                    Text(item)
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background {
                            if item == "显示" {
                                Capsule().fill(.primary.opacity(0.16))
                            }
                        }
                        .overlay(alignment: .bottom) {
                            if item == "显示" {
                                PointerArrow(systemName: "arrowshape.up.fill")
                                    .offset(y: 28)
                            }
                        }
                }
            }
            .font(.system(size: 13))
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.bar, in: RoundedRectangle(cornerRadius: 6))
            Color.clear.frame(height: 20)
        }
    }
}

/// A macOS-style menu; the item at `pointAt` is highlighted with an arrow beside it.
private struct MenuMock: View {
    let items: [GuideItem]
    let pointAt: Int

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    if item.separatorBefore {
                        Divider().padding(.vertical, 3).padding(.horizontal, 8)
                    }
                    row(item, highlighted: index == pointAt)
                }
            }
            .padding(5)
            .frame(width: 330)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator))
            .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
            Spacer(minLength: 0)
        }
        .font(.system(size: 13))
    }

    private func row(_ item: GuideItem, highlighted: Bool) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark")
                .font(.system(size: 11, weight: .semibold))
                .opacity(item.checked ? 1 : 0)
                .frame(width: 14)
            Text(item.title)
            Spacer(minLength: 12)
            if item.submenu {
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
            } else if !item.shortcut.isEmpty {
                Text(item.shortcut).foregroundStyle(highlighted ? AnyShapeStyle(.white.opacity(0.85)) : AnyShapeStyle(.secondary))
            }
        }
        .foregroundStyle(highlighted ? AnyShapeStyle(.white) : AnyShapeStyle(.primary))
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background {
            if highlighted {
                RoundedRectangle(cornerRadius: 5).fill(Color.accentColorBlue)
            }
        }
        .overlay(alignment: .trailing) {
            if highlighted {
                // Sits just outside the menu's right edge, level with the row.
                PointerArrow(systemName: "arrowshape.left.fill").offset(x: 42)
            }
        }
    }
}

private extension Color {
    /// macOS menu selection blue, independent of the app's orange tint.
    static let accentColorBlue = Color(red: 0.0, green: 0.40, blue: 0.98)
}
