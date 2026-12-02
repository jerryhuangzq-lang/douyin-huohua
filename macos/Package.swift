// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "DouyinHuohua",
    platforms: [
        .macOS(.v13),
    ],
    products: [
        .library(
            name: "HuohuaCore",
            targets: ["HuohuaCore"]
        ),
        .executable(
            name: "DouyinHuohua",
            targets: ["DouyinHuohua"]
        ),
    ],
    targets: [
        .target(
            name: "HuohuaCore",
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        .executableTarget(
            name: "DouyinHuohua",
            dependencies: ["HuohuaCore"],
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        .testTarget(name: "DouyinHuohuaTests", dependencies: ["DouyinHuohua", "HuohuaCore"]),
        .testTarget(
            name: "HuohuaCoreTests",
            dependencies: ["HuohuaCore"],
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
    ]
)
