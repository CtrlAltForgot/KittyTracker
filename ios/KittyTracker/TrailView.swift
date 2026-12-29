import SwiftUI
import MapKit
import Charts

extension MapCameraPosition {
    static func focused(_ point: CLLocationCoordinate2D, meters: Double = 700) -> MapCameraPosition {
        .region(MKCoordinateRegion(center: point, latitudinalMeters: meters, longitudinalMeters: meters))
    }
}

private enum WindowLength: Int, CaseIterable, Identifiable {
    case day = 1, week = 7, all = 0
    var id: Int { rawValue }
    var title: String { switch self { case .day: "24 hours"; case .week: "7 days"; case .all: "All" } }
}

struct TrailView: View {
    @EnvironmentObject private var session: Session
    let data: Dashboard
    @State private var window = WindowLength.day
    @State private var selected: Sighting?
    @State private var favorite: Favorite?
    @State private var camera: MapCameraPosition = .automatic
    @State private var adding = false
    @State private var listLimit = 50

    private var reports: [Sighting] {
        let cutoff = Date().ms - Double(window.rawValue) * 86_400_000
        return data.sorted.filter { window == .all || $0.at >= cutoff }
    }

    var body: some View {
        ScrollViewReader { proxy in
            reportList
                .onChange(of: selected?.id) { _, id in
                    if id != nil { withAnimation { proxy.scrollTo("trail-map", anchor: .top) } }
                }
                .onChange(of: favorite?.id) { _, id in
                    if id != nil { withAnimation { proxy.scrollTo("trail-map", anchor: .top) } }
                }
        }
    }

    private var reportList: some View {
        let rows = reports
        return List {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Avatar(settings: data.settings)
                        VStack(alignment: .leading) {
                            Text(data.settings.displayName).font(.system(.title, design: .rounded, weight: .bold))
                            Label(data.settings.lost ? "Lost mode" : "Owner view", systemImage: data.settings.lost ? "exclamationmark.circle" : "lock.fill")
                                .font(.footnote).foregroundStyle(data.settings.lost ? Color.red : Color.secondary)
                        }
                        Spacer()
                        Button("Log", systemImage: "plus") { adding = true }
                            .buttonStyle(.borderedProminent).tint(Color.ink)
                    }
                    summary
                    Picker("Show sightings", selection: $window) {
                        ForEach(WindowLength.allCases) { Text($0.title).tag($0) }
                    }.pickerStyle(.segmented)
                    if rows.isEmpty && data.settings.home == nil && favorite == nil {
                        ContentUnavailableView("No sightings here", systemImage: "map",
                            description: Text("Tap Log to record an observation, or set your home area under Manage."))
                    } else {
                        map(rows)
                        if let selected {
                            selectedDetail(selected)
                        } else {
                            Text("Dots mark observations only. Tap one for its time and estimated uncertainty.")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }.padding(.vertical, 6).id("trail-map")
            }.listRowBackground(Color.white)
            if !data.analysis.alerts.isEmpty {
                Section {
                    Button { session.tab = 1 } label: {
                        Label(data.analysis.alerts[0].title, systemImage: "bell.badge.fill").font(.headline)
                    }
                }
            }
            if !rows.isEmpty {
                Section {
                    ForEach(Array(rows.prefix(listLimit).enumerated()), id: \.element.id) { index, item in
                        Button { focus(item) } label: {
                            HStack {
                                Image(systemName: selected?.id == item.id ? "checkmark.circle.fill" : "scope")
                                    .foregroundStyle(Color.burnt)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.date.stamp).font(.subheadline.bold())
                                    Text("\(item.source) · \(item.radiusText)").font(.footnote).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: "map").foregroundStyle(.secondary)
                            }
                        }.foregroundStyle(Color.ink)
                        if index + 1 < rows.count && item.at - rows[index + 1].at > 1_800_000 {
                            Label("Gap of \(span(rows[index + 1].at, to: item.at))", systemImage: "ellipsis")
                                .font(.caption.bold()).foregroundStyle(.secondary)
                        }
                    }
                    if rows.count > listLimit {
                        Button("Show more") { listLimit += 50 }
                    }
                } header: { Text("\(rows.count) observations") }
            }
            history
        }
        .scrollContentBackground(.hidden).background(Color.paper)
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await session.refresh() }
        .onChange(of: window) { _, _ in selected = nil; favorite = nil; listLimit = 50; camera = .automatic }
        .sheet(isPresented: $adding) { PinEditor(data: data, mode: .observation) }
    }

    @ViewBuilder
    private var summary: some View {
        if let latest = data.latest {
            VStack(alignment: .leading, spacing: 5) {
                if data.analysis.stale { Label("Outdated sighting", systemImage: "clock.badge.exclamationmark").font(.footnote.bold()) }
                Text("Last report · \(data.analysis.label)").font(.headline)
                Text("\(latest.date.stamp) · \(latest.radiusText)").font(.subheadline)
                if let distance = data.analysis.distanceHome {
                    Text("About \(Int(distance.rounded())) m from home").font(.subheadline)
                }
                if let since = data.analysis.awaySince {
                    Text("\(span(since)) since first outside report").font(.subheadline.bold())
                    Text("A return could have gone unobserved.").font(.footnote)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding()
            .background(data.analysis.stale ? Color.marmalade.opacity(0.22) : Color.mint, in: RoundedRectangle(cornerRadius: 16))
            .foregroundStyle(Color.ink)
        } else {
            Text("AirTags update in Find My. Log the pin and time you see there to start a history.")
                .foregroundStyle(.secondary).font(.subheadline)
        }
    }

    private func map(_ rows: [Sighting]) -> some View {
        let dots = Array(rows.prefix(250))
        return VStack(alignment: .leading, spacing: 8) {
            Map(position: $camera) {
                if let home = data.settings.home {
                    MapCircle(center: home.coordinate, radius: home.radius)
                        .foregroundStyle(Color.green.opacity(0.12)).stroke(Color.green, lineWidth: 1)
                    Marker("Home", systemImage: "house.fill", coordinate: home.coordinate).tint(.green)
                }
                ForEach(dots) { point in
                    Annotation(point.date.stamp, coordinate: point.coordinate) {
                        Button { favorite = nil; selected = point } label: {
                            Circle().fill(point.id == dots.first?.id ? Color.marmalade : Color.ink)
                                .frame(width: point.id == dots.first?.id ? 19 : 12)
                                .overlay(Circle().stroke(.white, lineWidth: 2)).shadow(radius: 2)
                                .frame(width: 28, height: 28).contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityLabel(point.date.stamp)
                    }.annotationTitles(.hidden)
                }
                if let favorite {
                    Marker("Repeat visits", systemImage: "heart.fill", coordinate: favorite.coordinate).tint(Color.burnt)
                }
                if let point = selected ?? dots.first, favorite == nil {
                    MapCircle(center: point.coordinate, radius: point.accuracy)
                        .foregroundStyle(Color.marmalade.opacity(0.22)).stroke(Color.burnt, lineWidth: 1.5)
                    if selected != nil {
                        Marker("Selected", systemImage: "pawprint.fill", coordinate: point.coordinate).tint(Color.burnt)
                    }
                }
            }.mapControls { MapCompass(); MapScaleView() }
                .frame(height: 300).clipShape(RoundedRectangle(cornerRadius: 18))
            HStack(spacing: 12) {
                Button("Fit map", systemImage: "arrow.up.left.and.arrow.down.right") { selected = nil; favorite = nil; camera = .automatic }
                Spacer()
                if let newest = dots.first { Button("Newest", systemImage: "scope") { focus(newest) } }
            }.buttonStyle(.borderless).font(.subheadline.bold())
            if rows.count > dots.count {
                Text("Map shows the newest \(dots.count) dots. Choose an older report below to inspect it.").font(.caption)
            }
        }
    }

    private func focus(_ item: Sighting) {
        favorite = nil; selected = item
        camera = .focused(item.coordinate, meters: max(280, item.accuracy * 3))
    }

    private func selectedDetail(_ point: Sighting) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(point.date.stamp) · \(point.radiusText)").font(.subheadline.bold())
            Text(point.coordinates).font(.callout.monospaced()).textSelection(.enabled)
            Button("Open in Maps", systemImage: "arrow.up.right.square") {
                let item = MKMapItem(placemark: MKPlacemark(coordinate: point.coordinate))
                item.name = "Recorded pin · \(point.date.stamp)"
                item.openInMaps()
            }.buttonStyle(.borderless).font(.footnote.bold())
        }
    }

    @ViewBuilder
    private var history: some View {
        if let hours = data.analysis.hours, hours.count == 24, hours.contains(where: { $0 > 0 }) {
            Section {
                Chart(Array(hours.indices), id: \.self) { hour in
                    BarMark(x: .value("Hour", hour), y: .value("Reports", hours[hour]))
                        .foregroundStyle(Color.marmalade)
                        .cornerRadius(2)
                }
                .chartXAxis { AxisMarks(values: [0, 6, 12, 18, 23]) }
                .frame(height: 145).padding(.vertical, 10)
            } header: { Text("Outside reports by hour") }
            footer: { Text("All reports in \(data.settings.timezone). Each bar counts reports. Time spent outside is uncertain.") }
        }
        if !data.analysis.favorites.isEmpty {
            Section("Repeat visits · all reports") {
                ForEach(data.analysis.favorites) { place in
                    Button {
                        selected = nil; favorite = place; camera = .focused(place.coordinate, meters: 400)
                    } label: {
                        VStack(alignment: .leading) {
                            Text("\(place.visits.map { String($0) } ?? "2+") visits · \(place.count) observations")
                            Text(place.coordinates).font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        if !data.analysis.trips.isEmpty {
            Section {
                ForEach(data.analysis.trips.sorted { $0.start > $1.start }.prefix(30)) { trip in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(Date(ms: trip.start).stamp).font(.subheadline.bold())
                        if let end = trip.end { Text("Home report \(Date(ms: end).stamp) · \(span(trip.start, to: end))") }
                        else { Text("No return logged") }
                        if let count = trip.count, let maxDistance = trip.maxDistance {
                            Text("\(count) outside reports · up to \(Int(maxDistance)) m")
                        }
                        if let gaps = trip.gaps, gaps > 0 { Text("Coverage gaps · \(gaps)").foregroundStyle(Color.burnt) }
                    }.font(.footnote)
                }
            } header: { Text("Recent outings") }
            footer: { Text("Times span sightings. The collar can move between observations.") }
        }
    }
}
