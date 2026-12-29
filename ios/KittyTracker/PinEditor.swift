import SwiftUI
import PhotosUI
import Vision
import MapKit

enum ScreenshotText {
    static func read(_ bytes: Data) throws -> [String] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        try VNImageRequestHandler(data: bytes, options: [:]).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    }
}

private enum MapInput {
    static func coordinate(_ raw: String) -> CLLocationCoordinate2D? {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URLComponents(string: value), url.scheme != nil {
            guard url.host?.lowercased() == "maps.apple.com" else { return nil }
            let args = url.queryItems ?? []
            for name in ["coordinate", "ll", "q", "destination"] {
                if let candidate = args.first(where: { $0.name == name })?.value,
                   let result = pair(candidate) { return result }
            }
            return nil
        }
        value = value.replacingOccurrences(of: "°", with: "")
        return pair(value)
    }
    static func pair(_ raw: String) -> CLLocationCoordinate2D? {
        let parts = raw.split(separator: ",", omittingEmptySubsequences: false)
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
        guard parts.count == 2, let lat = Double(parts[0]), let lon = Double(parts[1]),
              lat.isFinite, lon.isFinite, abs(lat) <= 90, abs(lon) <= 180 else { return nil }
        return .init(latitude: lat, longitude: lon)
    }
}

struct PinEditor: View {
    enum Mode { case home, observation }
    let data: Dashboard
    let mode: Mode
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var session: Session
    @State private var pin: CLLocationCoordinate2D?
    @State private var camera: MapCameraPosition = .automatic
    @State private var query = ""
    @State private var searchResults: [MKMapItem] = []
    @State private var localError = ""
    @State private var radius = 80
    @State private var date = Date()
    @State private var screenshot: PhotosPickerItem?
    @State private var candidates: [String] = []
    @State private var working = false
    @State private var sourcedByAddress = false
    @State private var checked = false
    @State private var clearHome = false
    init(data: Dashboard, mode: Mode, prefilled: [String] = []) {
        self.data = data
        self.mode = mode
        _candidates = State(initialValue: prefilled)
    }
    private var isHome: Bool { mode == .home }
    private var canSave: Bool {
        let limits = isHome ? 20...2_000 : 1...5_000
        return pin != nil && limits.contains(radius) && checked && !session.busy && !working
    }

    var body: some View {
        NavigationStack {
            Form {
                if !isHome { screenshotSection }
                searchSection
                Section {
                    map
                    if let pin {
                        Text(String(format: "%.6f, %.6f", pin.latitude, pin.longitude)).font(.callout.monospaced())
                    } else { Text("Tap the map to set the pin.").foregroundStyle(.secondary) }
                    LabeledContent(isHome ? "Home radius (m)" : "Uncertainty (m)") {
                        TextField("Meters", value: $radius, format: .number.grouping(.never))
                            .keyboardType(.numberPad).multilineTextAlignment(.trailing).frame(maxWidth: 95)
                    }
                    if !isHome {
                        DatePicker("Observed", selection: $date,
                                   in: Date().addingTimeInterval(-364.99 * 86_400)...Date(),
                                   displayedComponents: [.date, .hourAndMinute])
                    }
                } header: { Text(isHome ? "Home area" : "Observation") }
                footer: {
                    Text(isHome ? "Use 20–2,000 meters. Keep the whole home and yard inside the green circle." :
                        "Use the report time shown in Find My and a conservative radius of 1–5,000 meters. Allow for rounding and any delay.")
                }
                if sourcedByAddress {
                    Text("Address results are approximate. Compare the map with Find My, move the pin if needed, and allow for extra uncertainty.").foregroundStyle(Color.burnt)
                }
                Section {
                    Toggle(isHome ? "I checked the pin and home radius." : "I checked the map, uncertainty and original report time.", isOn: $checked)
                        .tint(Color.burnt)
                    Button(isHome ? "Save home area" : "Log sighting") { save() }
                        .buttonStyle(TangerineButton()).disabled(!canSave)
                    if isHome && data.settings.home != nil {
                        Button("Remove home area", role: .destructive) { clearHome = true }
                    }
                }
            }
            .scrollContentBackground(.hidden).background(Color.paper)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .top) { FailureBanner() }
            .navigationTitle(isHome ? "Home area" : "New sighting").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onAppear {
                if let home = data.settings.home, isHome {
                    radius = Int(home.radius.rounded())
                    place(home.coordinate)
                } else if let center = data.latest?.coordinate ?? data.settings.home?.coordinate {
                    camera = .focused(center)
                }
            }
            .onChange(of: radius) { _, _ in checked = false }
            .onChange(of: date) { _, _ in checked = false }
            .confirmationDialog("Remove the home area and pause home-based analysis?", isPresented: $clearHome, titleVisibility: .visible) {
                Button("Remove", role: .destructive) {
                    Task { if await session.save("settings", ["home": NSNull()]) { dismiss() } }
                }
            }
        }
    }

    private var map: some View {
        MapReader { proxy in
            Map(position: $camera) {
                if let home = data.settings.home, !isHome {
                    MapCircle(center: home.coordinate, radius: home.radius)
                        .foregroundStyle(.green.opacity(0.13)).stroke(Color.green, lineWidth: 1)
                }
                if let pin {
                    MapCircle(center: pin, radius: Double(max(1, min(5_000, radius))))
                        .foregroundStyle((isHome ? Color.green : Color.marmalade).opacity(0.22))
                        .stroke(isHome ? Color.green : Color.burnt, lineWidth: 2)
                    Marker(isHome ? "Home" : "New pin", systemImage: isHome ? "house.fill" : "pawprint.fill", coordinate: pin)
                        .tint(Color.ink)
                }
            }
            .onTapGesture { point in
                if let coordinate = proxy.convert(point, from: .local) {
                    pin = coordinate; checked = false
                }
            }
        }.frame(height: 265).clipShape(RoundedRectangle(cornerRadius: 14))
    }

    private var screenshotSection: some View {
        Section {
            PhotosPicker(selection: $screenshot, matching: .images) {
                Label("Read a Find My screenshot", systemImage: "text.viewfinder")
            }.disabled(working)
            if !candidates.isEmpty {
                Text("Tap an address to copy it to the search field.").font(.footnote)
                ForEach(Array(candidates.enumerated()), id: \.offset) { _, text in
                    Button(text) { query = text; searchResults = []; localError = "" }
                }
            }
        } header: { Text("Optional · on this iPhone") }
        footer: {
            Text("Only text is recognized. The screenshot stays on this phone. A map pin and timestamp can’t be inferred reliably.")
        }
        .task(id: screenshot) {
            guard let screenshot else { return }
            working = true; candidates = []; localError = ""; checked = false
            defer { working = false }
            do {
                guard let bytes = try await screenshot.loadTransferable(type: Data.self) else { throw AppFailure("Couldn’t read the screenshot.") }
                candidates = try await Task.detached(priority: .userInitiated) {
                    try ScreenshotText.read(bytes)
                }.value
                if candidates.isEmpty { localError = "No text recognized. Tap the map or enter coordinates." }
            } catch { localError = error.localizedDescription }
        }
    }

    private var searchSection: some View {
        Section {
            TextField("Address, lat, lon or Apple Maps link", text: $query, axis: .vertical)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Find on map", systemImage: "magnifyingglass") { Task { await search() } }
                .disabled(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || working)
            if working { ProgressView() }
            if !localError.isEmpty { Text(localError).foregroundStyle(Color.burnt) }
            ForEach(Array(searchResults.enumerated()), id: \.offset) { _, item in
                Button(item.placemark.title ?? item.name ?? "Map result") {
                    place(item.placemark.coordinate, address: true)
                    searchResults = []
                }
            }
        } footer: {
            Text("Address searches send the text to Apple Maps. Coordinate pairs and full Apple Maps links with coordinates are parsed locally.")
        }
    }

    private func search() async {
        searchResults = []; localError = ""; checked = false
        if let point = MapInput.coordinate(query) { place(point); return }
        guard !query.contains("://") else {
            localError = "This link has no usable coordinates. Paste a decimal latitude, longitude pair or tap the map."
            return
        }
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = query
        if let center = pin ?? data.settings.home?.coordinate {
            request.region = MKCoordinateRegion(center: center, latitudinalMeters: 12_000, longitudinalMeters: 12_000)
        }
        working = true
        defer { working = false }
        do {
            let results = try await MKLocalSearch(request: request).start()
            searchResults = Array(results.mapItems.prefix(5))
            if searchResults.isEmpty { localError = "No matching address." }
        } catch { localError = "Couldn’t find that address. Try adding the city or tap the map." }
    }

    private func place(_ coordinate: CLLocationCoordinate2D, address: Bool = false) {
        checked = false; pin = coordinate; sourcedByAddress = address
        camera = .focused(coordinate, meters: max(500, Double(radius) * 3))
        if address && !isHome { radius = max(radius, 100) }
    }

    private func save() {
        guard canSave, let pin else { return }
        Task {
            var body: [String: Any] = ["lat": pin.latitude, "lon": pin.longitude]
            if isHome {
                body["radius"] = radius
                if await session.save("settings", ["home": body]) { dismiss() }
            } else {
                body["accuracy"] = radius
                body["at"] = (date.ms / 60_000).rounded(.down) * 60_000
                if await session.save("points", body) { dismiss() }
            }
        }
    }
}
