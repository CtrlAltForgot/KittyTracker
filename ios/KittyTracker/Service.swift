import Foundation
import Security

struct Credential: Codable {
    let server: URL
    let token: String
}

enum Keychain {
    private static let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "KittyTracker.owner",
        kSecAttrAccount as String: "session"
    ]

    static func read() -> Credential? {
        var q = item
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Credential.self, from: data)
    }

    static func save(_ value: Credential) throws {
        let fields: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(value),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(item as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            let new = item.merging(fields) { _, new in new }
            guard SecItemAdd(new as CFDictionary, nil) == errSecSuccess else {
                throw AppFailure("Couldn’t store the session in Keychain.")
            }
        } else if status != errSecSuccess { throw AppFailure("Couldn’t update Keychain.") }
    }

    static func remove() { SecItemDelete(item as CFDictionary) }
}

struct AppFailure: LocalizedError {
    let message: String
    let status: Int
    init(_ message: String, status: Int = 0) { self.message = message; self.status = status }
    var errorDescription: String? { message }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum Service {
    static let example = URL(string: "https://kitty.example.org")!
    static var base: URL { Keychain.read()?.server ?? example }

    static func validate(_ address: String) throws -> URL {
        let clean = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: clean), url.scheme?.lowercased() == "https",
              let host = url.host, !host.isEmpty, host.lowercased() != example.host,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else {
            throw AppFailure("Enter your server’s HTTPS origin without a path or query.")
        }
        return url
    }
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 20
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()

    struct Login: Decodable { let token: String }
    struct Redirect: Decodable { let url: URL }
    struct Failure: Decodable { let error: String }

    static func request(_ path: String, _ body: [String: Any]? = nil, token: String? = nil, loginServer: URL? = nil) async throws -> Data {
        let origin: URL
        if let token, let stored = Keychain.read(), token == stored.token {
            origin = stored.server
        } else if let loginServer, token == nil, path == "login" {
            origin = loginServer
        } else {
            throw AppFailure("Unlock this iPhone to access the owner session.")
        }
        var req = URLRequest(url: origin.appendingPathComponent("api").appendingPathComponent(path))
        if let token { req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpMethod = "POST"
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw AppFailure("No HTTP response.") }
        guard (200..<300).contains(http.statusCode) else {
            let error = try? JSONDecoder().decode(Failure.self, from: data)
            throw AppFailure(error?.error ?? "Request failed (\(http.statusCode)).", status: http.statusCode)
        }
        return data
    }

    static func get<T: Decodable>(_ type: T.Type, _ path: String, _ body: [String: Any]? = nil,
                                  token: String? = nil, loginServer: URL? = nil) async throws -> T {
        let data = try await request(path, body, token: token, loginServer: loginServer)
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw AppFailure("KittyTracker returned an unexpected response. Check the app and server versions.") }
    }
}
