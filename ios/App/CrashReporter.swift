import Foundation
import MetricKit
import MavrosData

/// ERR-08: los fallos del iPad llegan a Admin → Errores.
/// - Fallos de Swift (force unwrap, fatalError, memoria): los entrega MetricKit en el siguiente arranque.
/// - Excepciones de Objective-C: se guardan al momento, antes de que la app se cierre.
/// Todo pasa por un archivo pendiente y se manda con la sesión si la hay (sin sesión también).
final class CrashReporter: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    private let store: CrashStore
    private let reporter: ErrorReporter
    private let version: String

    /// Lo usa el manejador de excepciones, que es una función de C sin contexto
    nonisolated(unsafe) private static var current: CrashReporter?

    init(reporter: ErrorReporter) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        store = CrashStore(dir: base.appendingPathComponent("crashes"))
        self.reporter = reporter
        let info = Bundle.main.infoDictionary ?? [:]
        version = "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
        super.init()
    }

    func start() {
        Self.current = self
        NSSetUncaughtExceptionHandler { exception in
            guard let me = CrashReporter.current else { return }
            let message = [exception.name.rawValue, exception.reason].compactMap { $0 }.joined(separator: ": ")
            let stack = exception.callStackSymbols.map { "at \($0)" }.joined(separator: "\n")
            me.store.save(CrashReport(message: message, stack: stack, version: me.version))
        }
        MXMetricManager.shared.add(self)
    }

    /// Manda lo pendiente (también lo de arranques anteriores sin red)
    func flush() async {
        await reporter.flush(store)
    }

    // MetricKit entrega aquí los fallos de la vez anterior (en un hilo cualquiera)
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                let objc = crash.exceptionReason
                let message = CrashText.message(
                    signal: crash.signal?.int32Value,
                    exceptionType: crash.exceptionType?.int32Value,
                    terminationReason: crash.terminationReason,
                    objcClass: objc?.className,
                    objcMessage: objc?.composedMessage
                )
                let stack = CrashText.stack(fromCallStackTree: crash.callStackTree.jsonRepresentation())
                // La versión que falló (puede no ser la que corre ahora)
                let failed = "\(crash.applicationVersion) (\(crash.metaData.applicationBuildVersion))"
                store.save(CrashReport(message: message, stack: stack, version: failed))
            }
        }
        Task { await flush() }
    }
}
