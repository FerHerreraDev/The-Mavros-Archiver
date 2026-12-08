import Foundation

/// Un fallo de la app tal como lo recibe `POST /api/errors` (ERR-08)
public struct CrashReport: Codable, Equatable, Sendable {
    public let source: String
    public let message: String
    public let stack: String?
    /// Versión de la app que falló: el iPad no tiene URL
    public let path: String?

    /// Mismos límites que la base (lib/errors/core.ts)
    public static let maxMessage = 1000
    public static let maxStack = 8000

    public init(message: String, stack: String?, version: String) {
        source = "ipad"
        let m = message.trimmingCharacters(in: .whitespacesAndNewlines)
        self.message = String((m.isEmpty ? "Fallo sin mensaje" : m).prefix(Self.maxMessage))
        self.stack = stack.map { String($0.prefix(Self.maxStack)) }
        path = "v\(version)"
    }
}

public enum CrashText {
    /// Mensaje de un fallo que reporta MetricKit: excepción de Objective-C si la hay; si no, la señal y el motivo
    public static func message(signal: Int32?, exceptionType: Int32?, terminationReason: String?, objcClass: String?, objcMessage: String?) -> String {
        if let objcClass {
            return [objcClass, objcMessage].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ": ")
        }
        var parts: [String] = []
        if let signal { parts.append(signalName(signal)) }
        if let exceptionType { parts.append("EXC \(exceptionType)") }
        if let reason = terminationReason, !reason.isEmpty { parts.append(reason) }
        return parts.isEmpty ? "La app se cerró por un fallo" : "La app se cerró: " + parts.joined(separator: " · ")
    }

    static func signalName(_ signal: Int32) -> String {
        switch signal {
        case 4: "SIGILL"
        case 5: "SIGTRAP"
        case 6: "SIGABRT"
        case 8: "SIGFPE"
        case 9: "SIGKILL"
        case 10: "SIGBUS"
        case 11: "SIGSEGV"
        default: "señal \(signal)"
        }
    }

    /// Frames del hilo que falló a partir del JSON de `MXCallStackTree`, un "at binario + offset" por línea
    /// (la web agrupa los errores por el primer "at ...")
    public static func stack(fromCallStackTree json: Data) -> String? {
        struct Frame: Decodable { let binaryName: String?; let offsetIntoBinaryTextSegment: Int?; let subFrames: [Frame]? }
        struct Thread: Decodable { let threadAttributed: Bool?; let callStackRootFrames: [Frame]? }
        struct Tree: Decodable { let callStacks: [Thread]? }
        guard let tree = try? JSONDecoder().decode(Tree.self, from: json), let threads = tree.callStacks, !threads.isEmpty else { return nil }
        let thread = threads.first { $0.threadAttributed == true } ?? threads[0]
        var lines: [String] = []
        var frame = thread.callStackRootFrames?.first
        while let f = frame, lines.count < 100 {
            lines.append("at \(f.binaryName ?? "?") + \(f.offsetIntoBinaryTextSegment ?? 0)")
            frame = f.subFrames?.first
        }
        return lines.isEmpty ? nil : lines.joined(separator: "\n")
    }
}

/// Fallos pendientes de mandar, en archivos de la app (ERR-08). Nunca lanza.
public final class CrashStore: @unchecked Sendable {
    private let dir: URL
    private let max: Int
    private let lock = NSLock()

    public init(dir: URL, max: Int = 10) { self.dir = dir; self.max = max }

    public func save(_ report: CrashReport) {
        lock.withLock {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let ms = Int64(Date().timeIntervalSince1970 * 1000)
            let file = dir.appendingPathComponent("crash-\(ms)-\(UUID().uuidString).json")
            guard let data = try? JSONEncoder().encode(report) else { return }
            try? data.write(to: file, options: .atomic)
            // Una app que truena en bucle no llena el iPad: se quedan los más nuevos
            for old in files().dropLast(max) { try? FileManager.default.removeItem(at: old) }
        }
    }

    /// Del más viejo al más nuevo; los archivos dañados se borran
    public func pending() -> [(URL, CrashReport)] {
        lock.withLock {
            files().compactMap { file in
                if let data = try? Data(contentsOf: file), let report = try? JSONDecoder().decode(CrashReport.self, from: data) { return (file, report) }
                try? FileManager.default.removeItem(at: file)
                return nil
            }
        }
    }

    public func remove(_ file: URL) {
        lock.withLock { _ = try? FileManager.default.removeItem(at: file) }
    }

    private func files() -> [URL] {
        let all = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        func ms(_ u: URL) -> Int64 { Int64(u.lastPathComponent.dropFirst("crash-".count).split(separator: "-").first ?? "") ?? 0 }
        return all.filter { $0.lastPathComponent.hasPrefix("crash-") && $0.pathExtension == "json" }
            .sorted { (ms($0), $0.lastPathComponent) < (ms($1), $1.lastPathComponent) }
    }
}

public enum SendResult: Sendable, Equatable {
    /// Llegó (o el servidor lo rechaza para siempre): se borra
    case done
    /// Sin red, límite o error del servidor: se intenta en el siguiente arranque
    case retry
}

/// Manda los fallos a la web; con sesión va el Bearer para saber de quién fue, sin sesión también se acepta
public struct ErrorReporter: Sendable {
    let siteUrl: URL
    let session: URLSession
    let token: @Sendable () async -> String?

    public init(siteUrl: URL, session: URLSession = .shared, token: @escaping @Sendable () async -> String?) {
        self.siteUrl = siteUrl; self.session = session; self.token = token
    }

    public init(config: MavrosConfig, auth: AuthService) {
        self.init(siteUrl: config.siteUrl) { await auth.accessToken() }
    }

    public func send(_ report: CrashReport) async -> SendResult {
        var req = URLRequest(url: siteUrl.appendingPathComponent("api/errors"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let t = await token() { req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        req.httpBody = try? JSONEncoder().encode(report)
        guard let (_, response) = try? await session.data(for: req), let status = (response as? HTTPURLResponse)?.statusCode else { return .retry }
        // 400 / 413: este reporte nunca va a pasar; reintentarlo solo gasta datos
        return [204, 400, 413].contains(status) ? .done : .retry
    }

    /// Manda lo pendiente; a la primera falla se detiene (lo demás espera al siguiente arranque)
    public func flush(_ store: CrashStore) async {
        for (file, report) in store.pending() {
            if await send(report) == .retry { return }
            store.remove(file)
        }
    }
}
