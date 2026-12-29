import SwiftUI
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    static let didGetToken = Notification.Name("kitty.registered")
    static let failed = Notification.Name("kitty.pushError")
    static let openInbox = Notification.Name("kitty.openInbox")

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let value = deviceToken.map { String(format: "%02x", $0) }.joined()
        NotificationCenter.default.post(name: Self.didGetToken, object: value)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: Self.failed, object: error.localizedDescription)
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async { NotificationCenter.default.post(name: Self.openInbox, object: nil) }
        completionHandler()
    }
}

@MainActor
final class Session: ObservableObject {
    @Published private(set) var token = Keychain.read()?.token
    @Published private(set) var dashboard: Dashboard?
    @Published private(set) var lastRefresh: Date?
    @Published private(set) var refreshError: String?
    @Published var problem: String?
    @Published private(set) var busy = false
    @Published var pushStatus = ""
    @Published var tab = 0
    private var version = 0
    private var acceptedToken: String?
    private let pushKey = "kitten.pushOptIn"

    func login(address: String, password: String) async {
        guard !busy else { return }
        busy = true; problem = nil
        defer { busy = false }
        do {
            let server = try Service.validate(address)
            let login = try await Service.get(Service.Login.self, "login", ["password": password], loginServer: server)
            try Keychain.save(Credential(server: server, token: login.token))
            token = login.token
        } catch { problem = error.localizedDescription }
    }

    private func reset() {
        version += 1
        token = nil; dashboard = nil; acceptedToken = nil
        tab = 0; problem = nil; refreshError = nil; lastRefresh = nil
        pushStatus = ""
        UserDefaults.standard.removeObject(forKey: pushKey)
        Keychain.remove()
        ShortcutInbox.shared.review = nil
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    func logout() async {
        guard let token, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await Service.request("logout", [:], token: token)
            reset()
        } catch let e as AppFailure where e.status == 401 { reset() }
        catch { problem = "Still signed in. \(error.localizedDescription)" }
    }

    private func failed(_ error: Error, reading: Bool = false) {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if (error as? AppFailure)?.status == 401 {
            reset()
            problem = "Your session expired. Sign in again."
        } else if reading { refreshError = error.localizedDescription }
        else { problem = error.localizedDescription }
    }

    func refresh() async {
        guard let token else { return }
        version += 1
        let current = version
        do {
            let result = try await Service.get(Dashboard.self, "dashboard", token: token)
            guard current == version else { return }
            dashboard = result; lastRefresh = Date(); refreshError = nil
        } catch {
            if current == version { failed(error, reading: true) }
        }
    }

    @discardableResult
    func save(_ path: String, _ values: [String: Any]) async -> Bool {
        guard !busy, let token else { return false }
        busy = true; problem = nil
        defer { busy = false }
        do {
            _ = try await Service.request(path, values, token: token)
            guard token == self.token else { return false }
            await refresh()
            return true
        } catch { failed(error); return false }
    }

    func connectX() async {
        guard let token, !busy else { return }
        busy = true; problem = nil
        defer { busy = false }
        do {
            let result = try await Service.get(Service.Redirect.self, "x/connect", [:], token: token)
            let url = result.url
            guard url.scheme == "https", ["x.com", "twitter.com", "api.x.com", "api.twitter.com"].contains(url.host ?? ""),
                  url.user == nil, url.password == nil else { throw AppFailure("Unexpected X authorization address.") }
            if !(await UIApplication.shared.open(url)) { problem = "Couldn’t open the authorization page." }
        } catch { failed(error) }
    }

    func requestPush(prompt: Bool) async {
        guard dashboard?.pushReady == true, token != nil else { return }
        if !prompt && (!UserDefaults.standard.bool(forKey: pushKey) || acceptedToken != nil) { return }
        let center = UNUserNotificationCenter.current()
        do {
            if prompt {
                guard try await center.requestAuthorization(options: [.alert, .sound, .badge]) else {
                    pushStatus = "Allow notifications in iPhone Settings."; return
                }
                UserDefaults.standard.set(true, forKey: pushKey)
            }
            let settings = await center.notificationSettings()
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
                pushStatus = "Notifications are disabled in iPhone Settings."; return
            }
            pushStatus = "Registering with Apple…"
            UIApplication.shared.registerForRemoteNotifications()
        } catch { pushStatus = error.localizedDescription }
    }

    func register(_ device: String) async {
        guard let token, UserDefaults.standard.bool(forKey: pushKey) else { return }
        do {
            _ = try await Service.request("push", ["deviceToken": device], token: token)
            guard self.token == token else { return }
            acceptedToken = device; pushStatus = "This iPhone is registered."
        } catch { pushStatus = error.localizedDescription }
    }
}
