import SwiftUI
import Supabase
import MavrosModel
import MavrosData

@main
struct MavrosApp: App {
    @State private var model = AppModel()
    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
        }
    }
}

/// Repositorios de la app y estado de la sesión (IPAD-03). La sesión vive en el Llavero.
@MainActor @Observable
final class AppModel {
    let config: MavrosConfig
    let auth: AuthService
    let catalog: CatalogRepository
    let playback: PlaybackRepository
    let progress: ProgressRepository
    let playlists: PlaylistRepository
    let requests: RequestRepository
    /// Fallos de la app que se mandan a la web (ERR-08)
    let crashes: CrashReporter
    /// Descargas para ver sin internet (IPAD-13)
    let downloads = DownloadsModel()
    private(set) var session: SessionState = .loading

    init() {
        let info = Bundle.main.infoDictionary ?? [:]
        // Solo valores públicos (IPAD-01): URL de Supabase, clave anon y URL del sitio
        config = MavrosConfig(
            supabaseUrl: URL(string: info["MavrosSupabaseURL"] as? String ?? "")!,
            anonKey: info["MavrosAnonKey"] as? String ?? "",
            siteUrl: URL(string: info["MavrosSiteURL"] as? String ?? "")!
        )
        // Las pruebas de interfaz usan su propio llavero para empezar sin sesión y probar que la sesión sobrevive (IPAD-03)
        let service = UserDefaults.standard.string(forKey: "uiTestKeychainService") ?? "com.mavros.archiver.ipad.session"
        let storage: any AuthLocalStorage = KeychainLocalStorage(service: service)
        let client = makeSupabase(config, storage: storage)
        auth = AuthService(client: client)
        catalog = CatalogRepository(client: client, auth: auth)
        playback = PlaybackRepository(config: config, auth: auth)
        progress = ProgressRepository(client: client)
        playlists = PlaylistRepository(client: client, auth: auth)
        requests = RequestRepository(client: client, auth: auth)
        crashes = CrashReporter(reporter: ErrorReporter(config: config, auth: auth))
        crashes.start()
        downloads.attach(self)
        Task { await listen() }
    }

    private func listen() async {
        var validated = false
        var reported = false
        for await state in auth.states {
            session = state
            // ERR-08: ya se sabe si hay sesión (el reporte dice de quién fue); se mandan los fallos pendientes
            if state != .loading, !reported {
                reported = true
                Task { await crashes.flush() }
            }
            // Al abrir: confirmar con el servidor que la sesión sigue valiendo (MOB-06)
            if case .signedIn = state, !validated {
                validated = true
                Task {
                    // Con conexión: se manda lo visto sin internet y se borra lo despublicado (DL-05, DL-06)
                    if await auth.validateSession() {
                        await downloads.flush()
                        await downloads.prune()
                    }
                }
            }
            // DL-06: sin sesión no queda nada descargado
            if case .signedOut = state {
                validated = false
                downloads.removeAll()
            }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        Group {
            switch model.session {
            case .loading:
                ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.background)
            case .signedOut:
                LoginView()
            case .signedIn(_, let email):
                MainView(email: email)
            }
        }
        .animation(.default, value: model.session)
    }
}

/// Destinos de navegación del iPad
enum Route: Hashable {
    case movie(String)
    case series(String)
    case lists
    case list(String)
    case downloads
}

struct MainView: View {
    @Environment(AppModel.self) private var model
    let email: String?
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path: $path) {
            CatalogView(path: $path)
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .movie(let id): DetailView(movieId: id, path: $path)
                    case .series(let id): SeriesView(seriesId: id)
                    case .lists: ListsView(path: $path)
                    case .list(let id): PlaylistView(playlistId: id, path: $path)
                    case .downloads: DownloadsView()
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { path.append(Route.downloads) } label: { Label("Descargas", systemImage: "arrow.down.circle") }
                            .accessibilityIdentifier("downloads")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { path.append(Route.lists) } label: { Label("Mis listas", systemImage: "list.bullet.rectangle") }
                            .accessibilityIdentifier("my-lists")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            if let email { Text(email) }
                            Button("Cerrar sesión", role: .destructive) { Task { await model.auth.signOut() } }
                        } label: { Image(systemName: "person.crop.circle").accessibilityLabel("Perfil") }
                        .accessibilityIdentifier("profile-menu")
                    }
                }
        }
    }
}
