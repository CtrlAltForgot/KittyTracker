import SwiftUI

struct DiaryView: View {
    @EnvironmentObject private var session: Session
    let data: Dashboard
    @State private var draft = ""
    @State private var shareX = false
    @State private var confirm = false
    @State private var remove: DiaryPost?
    private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    var body: some View {
        List {
            Section {
                NavigationLink { SocialEditor(data: data) } label: {
                    HStack {
                        Label("Automation & X", systemImage: "slider.horizontal.3")
                        Spacer()
                        Text(data.settings.autoFeed ? "On" : "Off").foregroundStyle(.secondary)
                    }
                }
            }
            Section {
                TextField("Dear humans…", text: $draft, axis: .vertical).lineLimit(3...8)
                HStack {
                    Toggle("Also post to X", isOn: $shareX).tint(Color.burnt)
                        .disabled(!data.x.connected)
                    Spacer()
                    Text("\(text.count)/250").font(.footnote)
                        .foregroundStyle(text.count > 250 ? Color.red : Color.secondary)
                }
                Button("Publish") { confirm = true }
                    .buttonStyle(TangerineButton()).disabled(text.isEmpty || text.count > 250 || session.busy || (shareX && !data.x.connected))
            } header: { Text("Write as \(data.settings.displayName)") }
            footer: { Text("Manual posts are public. Avoid precise places, routines and live updates.") }
            Section("Recent entries") {
                if data.posts.isEmpty { Text("No posts yet.").foregroundStyle(.secondary) }
                ForEach(data.posts.sorted { $0.at > $1.at }) { post in
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Avatar(settings: data.settings, size: 36)
                            VStack(alignment: .leading) {
                                Text(data.settings.displayName).font(.headline)
                                Text(Date(ms: post.at).stamp).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Text(verbatim: post.text).textSelection(.enabled)
                        HStack {
                            Text(post.state).font(.caption).foregroundStyle(.secondary)
                            Spacer()
                            if let xid = post.xid, !xid.isEmpty, xid.allSatisfy({ $0.isNumber }),
                               let url = URL(string: "https://x.com/i/status/\(xid)") {
                                Link("View on X", destination: url).font(.footnote)
                            }
                            Button("Remove", systemImage: "trash", role: .destructive) { remove = post }
                                .labelStyle(.iconOnly).buttonStyle(.borderless)
                        }
                    }.padding(.vertical, 6)
                }
            }
        }
        .navigationTitle("Diary").scrollContentBackground(.hidden).background(Color.paper)
        .refreshable { await session.refresh() }
        .confirmationDialog(shareX ? "Post to your website and X?" : "Post to your website?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Publish now") {
                Task {
                    if await session.save("posts", ["text": text, "shareX": shareX]) { draft = ""; shareX = false }
                }
            }
        } message: { Text(verbatim: text) }
        .alert("Remove website entry?", isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), presenting: remove) { post in
            Button("Remove", role: .destructive) { Task { await session.save("posts/remove", ["id": post.id]) } }
            Button("Cancel", role: .cancel) { }
        } message: { _ in Text("A post already on X must be removed on X separately.") }
    }
}

struct SocialEditor: View {
    @EnvironmentObject private var session: Session
    let data: Dashboard
    @State private var feed: Bool
    @State private var sendX: Bool
    @State private var clientID = ""
    @State private var secret = ""
    @State private var confirm = false
    @State private var disconnect = false
    @State private var editKeys = false

    init(data: Dashboard) {
        self.data = data
        _feed = State(initialValue: data.settings.autoFeed)
        _sendX = State(initialValue: data.settings.autoX)
    }
    // Navigation destinations can outlive their initial parent value.
    private var live: Dashboard { session.dashboard ?? data }
    private var changed: Bool { feed != live.settings.autoFeed || sendX != live.settings.autoX }
    private var callback: String { Service.base.appendingPathComponent("api/x/callback").absoluteString }

    var body: some View {
        Form {
            Section {
                if live.x.connected {
                    Label(live.x.username.map { "Connected to @\($0)" } ?? "X connected", systemImage: "checkmark.circle.fill")
                    Button("Disconnect X", role: .destructive) { disconnect = true }.disabled(session.busy)
                } else if live.x.configured {
                    Button("Authorize on X", systemImage: "arrow.up.right.square") {
                        Task { await session.connectX() }
                    }.disabled(session.busy)
                    Text("Complete authorization in Safari, then return here.").font(.footnote)
                    Button("Check connection") { Task { await session.refresh() } }
                }
                if !live.x.connected && !live.x.configured { credentials }
                else if !live.x.connected { DisclosureGroup("Replace credentials", isExpanded: $editKeys) { credentials } }
            } header: { Text("X account") }
            footer: { Text("Use the dedicated cat account. X API charges may apply. Your X password belongs on X.") }
            Section {
                Toggle("Website diary", isOn: $feed).tint(Color.burnt)
                    .onChange(of: feed) { _, enabled in if !enabled { sendX = false } }
                Toggle("Cross-post to X", isOn: $sendX).tint(Color.burnt)
                    .disabled(!feed || !live.x.connected)
                if live.settings.home == nil {
                    Label("Set your home area to identify outings.", systemImage: "house")
                        .font(.footnote).foregroundStyle(Color.burnt)
                }
                if live.settings.lost { Text("Lost mode is on.").font(.footnote.bold()) }
                Button("Save automation") { confirm = true }.buttonStyle(TangerineButton())
                    .disabled(!changed || session.busy || (sendX && !live.x.connected))
            } header: { Text("Automatic posts") }
            footer: { Text("The server turns qualifying completed outings into delayed jokes. Captions are fictional and omit precise places.") }
        }
        .navigationTitle("Diary & X").scrollContentBackground(.hidden).background(Color.paper)
        .confirmationDialog("Apply automatic publishing settings?", isPresented: $confirm, titleVisibility: .visible) {
            Button(feed ? (sendX ? "Enable website and X" : "Enable website only") : "Turn off") {
                Task { await session.save("settings", ["autoFeed": feed, "autoX": feed && sendX]) }
            }
        }
        .alert("Disconnect X?", isPresented: $disconnect) {
            Button("Disconnect", role: .destructive) {
                Task {
                    if await session.save("x/disconnect", [:]) { sendX = false }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Your existing posts will stay on X.") }
    }

    @ViewBuilder private var credentials: some View {
        Text("Configure your X developer app for OAuth 2.0 with read and write access. Copy this callback URL to X.").font(.subheadline)
        Text(callback).font(.footnote.monospaced()).textSelection(.enabled)
        TextField("OAuth client ID", text: $clientID).autocorrectionDisabled().textInputAutocapitalization(.never)
        SecureField("OAuth client secret", text: $secret).textContentType(.password)
        Button("Save on server") {
            Task {
                if await session.save("x/config", [
                    "clientId": clientID.trimmingCharacters(in: .whitespacesAndNewlines),
                    "clientSecret": secret.trimmingCharacters(in: .whitespacesAndNewlines)
                ]) { clientID = ""; secret = ""; editKeys = false }
            }
        }.disabled(clientID.isEmpty || secret.isEmpty || session.busy)
    }
}
