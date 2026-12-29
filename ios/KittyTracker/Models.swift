import Foundation
import CoreLocation

struct Dashboard: Decodable {
    let settings: Settings
    let points: [Sighting]
    let analysis: Analysis
    let messages: [FinderNote]
    let posts: [DiaryPost]
    let x: XAccount
    let pushReady: Bool

    var sorted: [Sighting] { points.sorted { $0.at > $1.at } }
    var latest: Sighting? { points.max { $0.at < $1.at } }
}

struct Settings: Decodable {
    var name, bio, description, finder, contact, handle: String
    var lost: Bool
    var photo: String
    var home: Home?
    var staleMinutes, stillMinutes, awayMinutes: Int
    var timezone: String
    var autoFeed, autoX, shareStats: Bool
    var displayName: String { name.isEmpty ? "Kitty" : name }
    var photoURL: URL? {
        guard photo.hasPrefix("/"), !photo.hasPrefix("//"),
              let url = URL(string: photo, relativeTo: Service.base)?.absoluteURL,
              url.host == Service.base.host, url.scheme == "https" else { return nil }
        return url
    }
}

protocol Located {
    var lat: Double { get }
    var lon: Double { get }
}
extension Located {
    var coordinate: CLLocationCoordinate2D { .init(latitude: lat, longitude: lon) }
    var coordinates: String { String(format: "%.5f, %.5f", lat, lon) }
}

struct Sighting: Decodable, Located, Identifiable {
    let lat, lon, accuracy, at: Double
    let source: String
    var id: String { "\(at):\(lat):\(lon)" }
    var date: Date { Date(ms: at) }
    var radiusText: String { "±\(Int(accuracy.rounded())) m" }
}

struct Home: Codable, Located {
    var lat, lon, radius: Double
}

struct Analysis: Decodable {
    let status: String
    let awaySince: Double?
    let stale: Bool
    let distanceHome: Double?
    let hours: [Int]?
    let alerts: [Notice]
    let trips: [Trip]
    let favorites: [Favorite]

    var label: String {
        switch status {
        case "home": return "Inside home area"
        case "away": return "Outside home area"
        case "uncertain": return "Near home boundary"
        default: return "Unclassified"
        }
    }
}

struct Notice: Decodable, Identifiable {
    let key, kind, title, body: String
    var id: String { key }
}
struct Trip: Decodable, Identifiable {
    let start: Double
    let end: Double?
    let gaps, count: Int?
    let maxDistance: Double?
    var id: Double { start }
}
struct Favorite: Decodable, Located, Identifiable {
    let lat, lon: Double
    let count: Int
    let visits: Int?
    var id: String { coordinates }
}
struct FinderNote: Decodable, Identifiable {
    let id: Int
    let at: Double
    let message, reply: String
}
struct DiaryPost: Decodable, Identifiable {
    let id: Int
    let at: Double
    let text: String
    let xid: String?
    let state: String
}
struct XAccount: Decodable {
    let configured, connected: Bool
    let username: String?
}

extension Date {
    init(ms: Double) { self.init(timeIntervalSince1970: ms / 1_000) }
    var ms: Double { (timeIntervalSince1970 * 1_000).rounded(.down) }
    var stamp: String { formatted(date: .abbreviated, time: .shortened) }
}

func span(_ start: Double, to end: Double = Date().ms) -> String {
    let minutes = Int(max(0, end - start) / 60_000)
    if minutes < 1 { return "<1 min" }
    if minutes < 60 { return "\(minutes) min" }
    if minutes < 1440 { return "\(minutes / 60)h \(minutes % 60)m" }
    return "\(minutes / 1440)d \(minutes % 1440 / 60)h"
}
