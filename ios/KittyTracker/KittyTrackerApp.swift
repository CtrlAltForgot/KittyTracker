import SwiftUI

extension Color {
    static let paper = Color(red: 0.991, green: 0.97, blue: 0.919)
    static let ink = Color(red: 0.135, green: 0.148, blue: 0.153)
    static let marmalade = Color(red: 1.0, green: 0.53, blue: 0.18)
    static let burnt = Color(red: 0.66, green: 0.23, blue: 0.02)
    static let mint = Color(red: 0.79, green: 0.91, blue: 0.84)
}

struct TangerineButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).foregroundStyle(Color.ink)
            .frame(maxWidth: .infinity).padding(.vertical, 15)
            .background(Color.marmalade, in: Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.65 : 1) : 0.45)
    }
}

struct FailureBanner: View {
    @EnvironmentObject private var session: Session
    var body: some View {
        if let problem = session.problem {
            HStack {
                Text(problem).font(.callout).frame(maxWidth: .infinity, alignment: .leading)
                Button("Dismiss", systemImage: "xmark.circle.fill") { session.problem = nil }.labelStyle(.iconOnly)
            }.padding().foregroundStyle(Color.burnt).background(Color.paper)
        }
    }
}

struct Avatar: View {
    let settings: Settings
    var size: CGFloat = 52
    var body: some View {
        AsyncImage(url: settings.photoURL) { phase in
            if let image = phase.image { image.resizable().scaledToFill() }
            else { Image(systemName: "cat.fill").font(.system(size: size * 0.5)).foregroundStyle(Color.ink) }
        }
        .frame(width: size, height: size).background(Color.marmalade).clipShape(Circle())
        .overlay(Circle().stroke(.white, lineWidth: 2)).accessibilityHidden(true)
    }
}

struct SignInView: View {
    @EnvironmentObject private var session: Session
    @State private var address = ""
    @State private var password = ""
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Image(systemName: "cat.fill").font(.system(size: 54)).foregroundStyle(Color.ink)
                    .padding(25).background(Color.marmalade, in: Circle())
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: "lock.fill").foregroundStyle(.white).padding(10).background(Color.ink, in: Circle())
                    }
                Text("KittyTracker").font(.system(.largeTitle, design: .rounded, weight: .heavy))
                Text("Your private trail log, alerts and messages from neighbors.").font(.title3)
                Label("Your KittyTracker server", systemImage: "lock.shield").font(.callout).foregroundStyle(.secondary)
                TextField(Service.example.absoluteString, text: $address)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .padding().background(.white, in: RoundedRectangle(cornerRadius: 16))
                SecureField("Owner password", text: $password)
                    .textContentType(.password).textInputAutocapitalization(.never)
                    .padding().background(.white, in: RoundedRectangle(cornerRadius: 16))
                    .onSubmit(signIn)
                FailureBanner()
                Button(session.busy ? "Signing in…" : "Sign in", action: signIn)
                    .buttonStyle(TangerineButton()).disabled(address.isEmpty || password.isEmpty || session.busy)
                Text("Use the owner password from your server. Keep your Apple account password out of this app.")
                    .font(.footnote).foregroundStyle(.secondary)
            }.padding(24).padding(.top, 55)
        }.background(Color.paper).foregroundStyle(Color.ink)
    }
    func signIn() { if !password.isEmpty { Task { await session.login(address: address, password: password) } } }
}

@main
struct KittyTrackerApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @Environment(\.scenePhase) private var phase
    @StateObject private var session = Session()
    @StateObject private var shortcuts = ShortcutInbox.shared

    var body: some Scene {
        WindowGroup {
            Group {
                if session.token == nil { SignInView() }
                else if let dashboard = session.dashboard {
                    VStack(spacing: 0) {
                        if session.busy { ProgressView().progressViewStyle(.linear) }
                        if session.refreshError != nil {
                            Button {
                                Task { await session.refresh() }
                            } label: {
                                Label("Showing saved data · Retry", systemImage: "wifi.exclamationmark")
                                    .font(.footnote.bold()).frame(maxWidth: .infinity).padding(8).background(Color.paper)
                            }
                        }
                        FailureBanner()
                        TabView(selection: $session.tab) {
                            NavigationStack { TrailView(data: dashboard) }
                                .tabItem { Label("Trail", systemImage: "map.fill") }.tag(0)
                            NavigationStack { InboxView(data: dashboard) }
                                .tabItem { Label("Inbox", systemImage: "tray.fill") }.tag(1)
                                .badge(dashboard.analysis.alerts.count)
                            NavigationStack { DiaryView(data: dashboard) }
                                .tabItem { Label("Diary", systemImage: "text.bubble.fill") }.tag(2)
                            NavigationStack { ManageView(data: dashboard) }
                                .tabItem { Label("Manage", systemImage: "slider.horizontal.3") }.tag(3)
                        }
                    }
                } else if let error = session.refreshError {
                    ContentUnavailableView {
                        Label("Can’t reach your server", systemImage: "wifi.exclamationmark")
                    } description: { Text(error) } actions: {
                        Button("Retry") { Task { await session.refresh() } }
                        Button("Sign out") { Task { await session.logout() } }
                        FailureBanner()
                    }
                } else { ProgressView("Fetching sightings…") }
            }
            .overlay {
                if phase != .active {
                    Color.paper.ignoresSafeArea().overlay(Image(systemName: "cat.fill").font(.largeTitle).foregroundStyle(Color.ink))
                }
            }
            .sheet(item: Binding(get: { session.dashboard == nil ? nil : shortcuts.review }, set: { shortcuts.review = $0 })) { review in
                if let data = session.dashboard {
                    PinEditor(data: data, mode: .observation, prefilled: review.lines)
                }
            }
            .preferredColorScheme(.light).tint(Color.burnt).environmentObject(session)
            .task(id: session.token != nil && phase == .active) {
                guard session.token != nil, phase == .active else { return }
                while !Task.isCancelled {
                    await session.refresh()
                    await session.requestPush(prompt: false)
                    do { try await Task.sleep(for: .seconds(45)) } catch { break }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: AppDelegate.didGetToken)) { notice in
                if let value = notice.object as? String { Task { await session.register(value) } }
            }
            .onReceive(NotificationCenter.default.publisher(for: AppDelegate.failed)) { notice in
                session.pushStatus = notice.object as? String ?? "Apple registration failed."
            }
            .onReceive(NotificationCenter.default.publisher(for: AppDelegate.openInbox)) { _ in
                session.tab = 1
                Task { await session.refresh() }
            }
        }
    }
}
