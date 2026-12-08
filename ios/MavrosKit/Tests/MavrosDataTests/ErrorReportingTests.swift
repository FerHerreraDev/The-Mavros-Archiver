import Foundation
import Testing
@testable import MavrosData

/// Respuestas falsas de la web para las pruebas, sin red
final class StubProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var status = 204
    nonisolated(unsafe) static var fail = false
    nonisolated(unsafe) static var requests: [(URLRequest, Data)] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        // El cuerpo llega como stream dentro de URLProtocol
        var body = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; body.append(buf, count: n) }
            stream.close()
        }
        Self.requests.append((request, body))
        if Self.fail {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let res = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@Suite("ERR-08 fallos del iPad", .serialized)
struct ErrorReportingTests {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("crashes-\(UUID().uuidString)")

    func session() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: c)
    }

    func reset(status: Int = 204, fail: Bool = false) {
        StubProtocol.status = status
        StubProtocol.fail = fail
        StubProtocol.requests = []
    }

    @Test("el reporte recorta a lo que acepta la base y lleva la versión")
    func report() {
        let r = CrashReport(message: String(repeating: "x", count: 5000), stack: String(repeating: "y", count: 9000), version: "1.0.0 (1)")
        #expect(r.source == "ipad")
        #expect(r.message.count == CrashReport.maxMessage)
        #expect(r.stack?.count == CrashReport.maxStack)
        #expect(r.path == "v1.0.0 (1)")
        #expect(CrashReport(message: "  ", stack: nil, version: "1").message == "Fallo sin mensaje")
    }

    @Test("mensaje: excepción de Objective-C, o señal y motivo")
    func message() {
        #expect(CrashText.message(signal: nil, exceptionType: nil, terminationReason: nil, objcClass: "NSRangeException", objcMessage: "index 3 beyond bounds") == "NSRangeException: index 3 beyond bounds")
        #expect(CrashText.message(signal: 5, exceptionType: 6, terminationReason: "Namespace SIGNAL, Code 5", objcClass: nil, objcMessage: nil) == "La app se cerró: SIGTRAP · EXC 6 · Namespace SIGNAL, Code 5")
        #expect(CrashText.message(signal: nil, exceptionType: nil, terminationReason: nil, objcClass: nil, objcMessage: nil) == "La app se cerró por un fallo")
    }

    @Test("stack: frames del hilo que falló a partir del JSON de MetricKit")
    func stack() {
        let json = """
        {"callStackPerThread":true,"callStacks":[
          {"threadAttributed":false,"callStackRootFrames":[{"binaryName":"libsystem_kernel.dylib","offsetIntoBinaryTextSegment":1}]},
          {"threadAttributed":true,"callStackRootFrames":[{"binaryName":"Mavros","offsetIntoBinaryTextSegment":4660,"address":1,
            "subFrames":[{"binaryName":"SwiftUI","offsetIntoBinaryTextSegment":99,"subFrames":[{"binaryName":"UIKitCore","offsetIntoBinaryTextSegment":7}]}]}]}
        ]}
        """
        #expect(CrashText.stack(fromCallStackTree: Data(json.utf8)) == "at Mavros + 4660\nat SwiftUI + 99\nat UIKitCore + 7")
        #expect(CrashText.stack(fromCallStackTree: Data("no es json".utf8)) == nil)
    }

    @Test("se guardan en archivos, del más viejo al más nuevo, sin pasar del máximo; los dañados se borran")
    func store() throws {
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = CrashStore(dir: dir, max: 3)
        for i in 1...5 {
            store.save(CrashReport(message: "falla \(i)", stack: nil, version: "1"))
            Thread.sleep(forTimeInterval: 0.003)
        }
        #expect(store.pending().map(\.1.message) == ["falla 3", "falla 4", "falla 5"])
        store.remove(store.pending()[0].0)
        #expect(store.pending().count == 2)

        let broken = dir.appendingPathComponent("crash-1-roto.json")
        try Data("{no es json".utf8).write(to: broken)
        #expect(store.pending().count == 2)
        #expect(!FileManager.default.fileExists(atPath: broken.path))
    }

    @Test("manda POST JSON a /api/errors con Bearer si hay sesión y sin Authorization si no")
    func send() async throws {
        reset()
        let report = CrashReport(message: "NSRangeException: x", stack: "at Mavros + 1", version: "1.0.0 (1)")
        let site = URL(string: "https://mavros.test/")!
        #expect(await ErrorReporter(siteUrl: site, session: session()) { "tok-123" }.send(report) == .done)
        #expect(await ErrorReporter(siteUrl: site, session: session()) { nil }.send(report) == .done)

        let (withAuth, body) = StubProtocol.requests[0]
        #expect(withAuth.httpMethod == "POST")
        #expect(withAuth.url?.absoluteString == "https://mavros.test/api/errors")
        #expect(withAuth.value(forHTTPHeaderField: "Authorization") == "Bearer tok-123")
        #expect(withAuth.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(try JSONDecoder().decode(CrashReport.self, from: body) == report)
        let sent = try JSONSerialization.jsonObject(with: body) as? [String: Any]
        #expect(sent?["source"] as? String == "ipad")
        #expect(StubProtocol.requests[1].0.value(forHTTPHeaderField: "Authorization") == nil)
    }

    @Test("rechazado para siempre se da por hecho; sin red, límite o 500 se reintenta; flush deja lo pendiente")
    func results() async {
        defer { try? FileManager.default.removeItem(at: dir) }
        let report = CrashReport(message: "m", stack: nil, version: "1")
        let reporter = ErrorReporter(siteUrl: URL(string: "https://mavros.test")!, session: session()) { nil }
        for (status, expected) in [(400, SendResult.done), (413, .done), (429, .retry), (500, .retry)] {
            reset(status: status)
            #expect(await reporter.send(report) == expected)
        }
        reset(fail: true)
        #expect(await reporter.send(report) == .retry)

        let store = CrashStore(dir: dir)
        store.save(report)
        store.save(report)
        await reporter.flush(store)
        #expect(store.pending().count == 2)
        reset(status: 204)
        await reporter.flush(store)
        #expect(store.pending().isEmpty)
        #expect(StubProtocol.requests.count == 2)
    }
}
