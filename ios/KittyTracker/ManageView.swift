import SwiftUI
import PhotosUI

struct InboxView: View {
    @EnvironmentObject private var session: Session
    let data: Dashboard
    var body: some View {
        List {
            Section("Active alerts") {
                if data.analysis.alerts.isEmpty {
                    Label("No current alerts", systemImage: "bell").foregroundStyle(.secondary)
                }
                ForEach(data.analysis.alerts) { alert in
                    VStack(alignment: .leading, spacing: 8) {
                        Label(alert.title, systemImage: "bell.badge.fill").font(.headline).foregroundStyle(Color.burnt)
                        Text(alert.body).font(.subheadline)
                    }.padding(.vertical, 6)
                }
            }
            Section {
                if data.messages.isEmpty {
                    ContentUnavailableView("No messages yet", systemImage: "envelope.open",
                        description: Text("Finder messages sent through your website appear here."))
                }
                ForEach(data.messages.sorted { $0.at > $1.at }) { note in
                    VStack(alignment: .leading, spacing: 10) {
                        Text(Date(ms: note.at).stamp).font(.footnote).foregroundStyle(.secondary)
                        Text(verbatim: note.message).textSelection(.enabled)
                        if !note.reply.isEmpty {
                            Label { Text(verbatim: note.reply).textSelection(.enabled) } icon: {
                                Image(systemName: "person.crop.circle")
                            }.font(.subheadline.bold())
                        }
                    }.padding(.vertical, 6)
                }
            } header: { Text("Finder messages") }
            footer: { Text("These messages come from the public form. Verify the sender before sharing personal information.") }
            Section { NavigationLink("Alerts & notifications") { NotificationsView(data: data) } }
        }.navigationTitle("Inbox").scrollContentBackground(.hidden).background(Color.paper)
            .refreshable { await session.refresh() }
    }
}

struct ManageView: View {
    @EnvironmentObject private var session: Session
    @State private var editHome = false
    @State private var signingOut = false
    let data: Dashboard
    var body: some View {
        List {
            Section {
                NavigationLink {
                    ProfileEditor(settings: data.settings)
                } label: {
                    HStack(spacing: 14) {
                        Avatar(settings: data.settings, size: 64)
                        VStack(alignment: .leading) {
                            Text(data.settings.displayName).font(.title3.bold())
                            Text("Public profile & photo").font(.footnote).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 6)
                }
                Toggle("Lost mode", systemImage: "exclamationmark.triangle", isOn: Binding(
                    get: { data.settings.lost },
                    set: { value in Task { await session.save("settings", ["lost": value]) } }
                )).tint(Color.burnt).disabled(session.busy)
                Link(destination: Service.base) { Label("View public site", systemImage: "arrow.up.right.square") }
            } footer: { Text("Lost mode changes your public profile immediately. Verify your finder instructions and contact details.") }
            Section("Tracking") {
                Button { editHome = true } label: {
                    LabeledContent {
                        Text(data.settings.home.map { "\(Int($0.radius)) m" } ?? "Set up")
                    } label: { Label("Home area", systemImage: "house") }
                }
                NavigationLink { NotificationsView(data: data) } label: { Label("Alerts & notifications", systemImage: "bell") }
                NavigationLink { SocialEditor(data: data) } label: { Label("Diary & X", systemImage: "bubble.left.and.bubble.right") }
            }
            Section {
                LabeledContent("Server", value: Service.base.host ?? "")
                if let sync = session.lastRefresh {
                    LabeledContent("Last sync", value: sync.stamp)
                }
                Button("Sign out", role: .destructive) { signingOut = true }
                    .disabled(session.busy)
            } footer: {
                Text("KittyTracker reads the sightings on your server. It has no direct access to Find My or your iPhone’s location.")
            }
        }.navigationTitle("Manage")
        .scrollContentBackground(.hidden).background(Color.paper)
        .sheet(isPresented: $editHome) { PinEditor(data: data, mode: .home) }
        .confirmationDialog("Sign out and unregister notifications?", isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await session.logout() } }
        }
        .refreshable { await session.refresh() }
    }
}

private struct ProfileEditor: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var settings: Settings
    @State private var item: PhotosPickerItem?
    @State private var photo: Data?
    @State private var removePhoto = false
    @State private var reading = false
    @State private var error = ""
    @State private var confirm = false

    init(settings: Settings) { _settings = State(initialValue: settings) }
    var valid: Bool {
        !settings.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        settings.name.count <= 40 && settings.bio.count <= 400 && settings.description.count <= 200 &&
        settings.finder.count <= 600 && settings.contact.count <= 160 && settings.handle.count <= 15 &&
        settings.handle.range(of: "[^A-Za-z0-9_]", options: .regularExpression) == nil
    }

    var body: some View {
        Form {
            Section {
                HStack(spacing: 15) {
                    if let photo, let image = UIImage(data: photo) {
                        Image(uiImage: image).resizable().scaledToFill().frame(width: 78, height: 78).clipShape(Circle())
                    } else if removePhoto { Image(systemName: "cat.fill").font(.largeTitle) }
                    else { Avatar(settings: settings, size: 78) }
                    PhotosPicker(selection: $item, matching: .images) { Label("Choose photo", systemImage: "photo") }
                        .disabled(reading)
                }
                if reading { ProgressView() }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                if !removePhoto && (photo != nil || !settings.photo.isEmpty) {
                    Button("Remove photo", role: .destructive) { item = nil; photo = nil; removePhoto = true }
                }
            } footer: { Text("Your new photo is resized and re-encoded on the phone to remove original camera metadata.") }
            Section("Public profile") {
                field("Name", $settings.name, 40)
                field("Bio", $settings.bio, 400)
                field("Identifying features", $settings.description, 200)
                field("X handle without @", $settings.handle, 15)
            }
            Section {
                field("Instructions for finders", $settings.finder, 600)
                field("Public contact details", $settings.contact, 160)
            } header: { Text("If someone finds him") }
            footer: { Text("Anyone can read these fields. Leave contact details empty to use only the private finder form. Avoid a home address.") }
            Section {
                Toggle("Share activity summaries", isOn: $settings.shareStats).tint(Color.burnt)
            }
            Section {
                Button("Review & publish") { confirm = true }
                    .buttonStyle(TangerineButton()).disabled(!valid || reading || session.busy)
                if !valid { Text("Provide a name, check the text limits, and use only letters, numbers or underscores in the X handle.").font(.footnote) }
            }
        }
        .navigationTitle("Public profile").navigationBarTitleDisplayMode(.inline)
        .scrollContentBackground(.hidden).background(Color.paper)
        .task(id: item) { await readPhoto() }
        .confirmationDialog("Publish these details and photo to your public website?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Publish changes") { Task { await publish() } }
        }
    }

    private func field(_ title: String, _ value: Binding<String>, _ limit: Int) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(title).font(.subheadline.bold())
                Spacer()
                Text("\(value.wrappedValue.count)/\(limit)").font(.caption)
                    .foregroundStyle(value.wrappedValue.count > limit ? Color.red : Color.secondary)
            }
            TextField(title, text: value, axis: .vertical).lineLimit(1...9)
        }.padding(.vertical, 4)
    }

    @MainActor private func readPhoto() async {
        guard let item else { return }
        reading = true; error = ""
        defer { reading = false }
        do {
            guard let bytes = try await item.loadTransferable(type: Data.self),
                  let source = UIImage(data: bytes), source.size.width > 0, source.size.height > 0 else {
                throw AppFailure("Couldn’t read this photo.")
            }
            let scale = min(1, 1400 / max(source.size.width, source.size.height))
            let size = CGSize(width: source.size.width * scale, height: source.size.height * scale)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1; format.opaque = true
            let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
                UIColor.white.setFill()
                context.fill(CGRect(origin: .zero, size: size))
                source.draw(in: CGRect(origin: .zero, size: size))
            }
            guard let jpeg = image.jpegData(compressionQuality: 0.82), jpeg.count <= 4_000_000 else {
                throw AppFailure("Choose a smaller image.")
            }
            photo = jpeg; removePhoto = false
        } catch { self.error = error.localizedDescription }
    }

    private func publish() async {
        guard valid else { return }
        let fields: [String: Any] = [
            "name": settings.name, "bio": settings.bio, "description": settings.description,
            "finder": settings.finder, "contact": settings.contact, "handle": settings.handle,
            "shareStats": settings.shareStats
        ]
        guard await session.save("settings", fields) else { return }
        if photo != nil || removePhoto {
            guard await session.save("photo", ["data": photo?.base64EncodedString() ?? ""]) else {
                error = "Profile text saved. The photo change failed. Try again."; return
            }
        }
        dismiss()
    }
}

private struct NotificationsView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var settings: Settings
    let data: Dashboard
    init(data: Dashboard) { self.data = data; _settings = State(initialValue: data.settings) }
    var valid: Bool {
        [settings.staleMinutes, settings.awayMinutes, settings.stillMinutes].allSatisfy { (5...10_080).contains($0) }
        && TimeZone(identifier: settings.timezone) != nil
    }
    var body: some View {
        Form {
            Section {
                if data.pushReady {
                    Button("Enable on this iPhone", systemImage: "bell.badge") {
                        Task { await session.requestPush(prompt: true) }
                    }
                    if !session.pushStatus.isEmpty { Text(session.pushStatus).font(.footnote) }
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        Link("iPhone settings", destination: url)
                    }
                } else {
                    Label("Server push is not configured", systemImage: "bell.slash")
                    Text("Alerts and finder messages remain available in your inbox.").font(.footnote)
                }
            } header: { Text("Push notifications") }
            Section {
                minutes("No new report", $settings.staleMinutes)
                minutes("No return reported", $settings.awayMinutes)
                minutes("Repeated nearby reports", $settings.stillMinutes)
            } header: { Text("Thresholds in minutes · 5 to 10,080") }
            footer: {
                Text("The last two alerts need a home area. Repeated nearby reports require fresh, independent sightings. No report means missing data, and a tag alone can’t detect injury.")
            }
            Section("Home time zone") {
                TextField("UTC", text: $settings.timezone).textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Use this iPhone’s time zone") { settings.timezone = TimeZone.current.identifier }
            }
            Button("Save alerts") {
                Task {
                    if await session.save("settings", [
                        "staleMinutes": settings.staleMinutes, "awayMinutes": settings.awayMinutes,
                        "stillMinutes": settings.stillMinutes, "timezone": settings.timezone
                    ]) { dismiss() }
                }
            }.buttonStyle(TangerineButton()).disabled(!valid || session.busy)
        }.navigationTitle("Alerts").scrollContentBackground(.hidden).background(Color.paper)
    }
    private func minutes(_ title: String, _ value: Binding<Int>) -> some View {
        LabeledContent(title) {
            TextField("Minutes", value: value, format: .number.grouping(.never))
                .multilineTextAlignment(.trailing).keyboardType(.numberPad).frame(width: 85)
        }
    }
}
