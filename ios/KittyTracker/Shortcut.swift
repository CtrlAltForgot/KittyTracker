import AppIntents
import SwiftUI

struct ScreenshotReview: Identifiable {
    let id = UUID()
    let lines: [String]
}

@MainActor
final class ShortcutInbox: ObservableObject {
    static let shared = ShortcutInbox()
    @Published var review: ScreenshotReview?
}

struct ReviewScreenshot: AppIntent {
    static var title: LocalizedStringResource = "Review a KittyTracker screenshot"
    static var description = IntentDescription("Read text locally, then verify the pin and observation time in KittyTracker.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Screenshot", supportedTypeIdentifiers: ["public.image"])
    var screenshot: IntentFile

    func perform() async throws -> some IntentResult {
        let lines = try ScreenshotText.read(screenshot.data)
        await MainActor.run {
            ShortcutInbox.shared.review = ScreenshotReview(lines: lines)
        }
        return .result()
    }
}

struct KittyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: ReviewScreenshot(), phrases: [
            "Review a screenshot in \(.applicationName)"
        ], shortTitle: "Review a screenshot", systemImageName: "text.viewfinder")
    }
}
