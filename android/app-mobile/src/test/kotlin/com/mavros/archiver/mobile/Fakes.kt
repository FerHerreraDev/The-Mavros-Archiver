package com.mavros.archiver.mobile

import com.mavros.archiver.core.data.AuthRepository
import com.mavros.archiver.core.data.CatalogRepository
import com.mavros.archiver.core.data.DataResult
import com.mavros.archiver.core.data.PlaybackRepository
import com.mavros.archiver.core.data.PlaybackSource
import com.mavros.archiver.core.data.ProgressRepository
import com.mavros.archiver.core.data.LoginError
import com.mavros.archiver.core.data.SessionState
import com.mavros.archiver.core.model.Catalog
import com.mavros.archiver.core.model.ContinueItem
import com.mavros.archiver.core.model.Movie
import com.mavros.archiver.core.model.MovieDetail
import com.mavros.archiver.core.model.Series
import com.mavros.archiver.core.model.ListPick
import com.mavros.archiver.core.model.Playlist
import com.mavros.archiver.core.model.PlaylistDetail
import com.mavros.archiver.core.model.PlaylistMembership
import com.mavros.archiver.core.model.PlaylistSummary
import com.mavros.archiver.core.model.PlaylistTarget
import com.mavros.archiver.core.data.PlaylistRepository
import com.mavros.archiver.core.data.DataError
import com.mavros.archiver.core.model.SeriesDetail
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

fun movie(id: String, title: String = "Película $id", duration: Int = 6000, genres: List<String> = emptyList(), year: Int? = 2025) =
    Movie(id = id, slug = "slug-$id", title = title, durationSeconds = duration, genres = genres, releaseYear = year, synopsis = "Sinopsis de $title")

class FakeAuthRepository(initial: SessionState = SessionState.SignedOut) : AuthRepository {
    val state = MutableStateFlow(initial)
    override val session: StateFlow<SessionState> = state
    var nextSignInError: LoginError? = null
    val signInCalls = mutableListOf<Pair<String, String>>()
    var validateResult = true

    override suspend fun signIn(email: String, password: String): LoginError? {
        signInCalls += email to password
        if (nextSignInError == null) state.value = SessionState.SignedIn("user-1", email)
        return nextSignInError
    }

    override suspend fun signOut() {
        state.value = SessionState.SignedOut
    }

    override suspend fun validateSession(): Boolean {
        if (!validateResult) state.value = SessionState.SignedOut
        return validateResult
    }

    override suspend fun onUnauthorized() {
        validateSession()
    }

    var tokensResult = true
    val importedTokens = mutableListOf<com.mavros.archiver.core.data.DeviceTokens>()
    override suspend fun signInWithTokens(tokens: com.mavros.archiver.core.data.DeviceTokens): Boolean {
        importedTokens += tokens
        if (tokensResult) state.value = SessionState.SignedIn("tv-user", "tv@test")
        return tokensResult
    }
}

class FakeCatalogRepository : CatalogRepository {
    var catalogResult: DataResult<Catalog> = DataResult.Success(
        Catalog(
            genres = listOf("acción", "anime"),
            recent = listOf(movie("1", "Akira", genres = listOf("anime")), movie("2", "Perfect Blue", genres = listOf("anime"))),
            continueWatching = listOf(ContinueItem(movie("3", "Chainsaw Man"), 3000.0)),
        ),
    )
    val requestedGenres = mutableListOf<String?>()
    var detailResult: DataResult<MovieDetail?> = DataResult.Success(MovieDetail(movie("1", "Akira"), null))

    override suspend fun catalog(genre: String?): DataResult<Catalog> {
        requestedGenres += genre
        return catalogResult
    }

    var detailCalls = 0
    override suspend fun movie(id: String): DataResult<MovieDetail?> { detailCalls++; return detailResult }

    var seriesResult: DataResult<SeriesDetail?> = DataResult.Success(null)
    var seriesCalls = 0
    override suspend fun series(id: String): DataResult<SeriesDetail?> { seriesCalls++; return seriesResult }

    var nextResult: DataResult<Movie?> = DataResult.Success(null)
    val nextRequests = mutableListOf<String>()
    override suspend fun nextEpisode(movieId: String): DataResult<Movie?> { nextRequests += movieId; return nextResult }
}

fun series(id: String = "s", title: String = "Serie $id") = Series(id = id, slug = "serie-$id", title = title, releaseYear = 2008, genres = listOf("drama"))

fun episode(id: String, season: Int, number: Int, title: String = "Episodio $number", duration: Int = 1000, seriesId: String = "s") =
    Movie(id = id, slug = "ep-$id", title = title, durationSeconds = duration, seriesId = seriesId, seasonNumber = season, episodeNumber = number)

class FakePlaybackRepository(var result: DataResult<PlaybackSource?> = DataResult.Success(PlaybackSource("https://cdn.test/t/T/movies/x/master.m3u8", 0L))) : PlaybackRepository {
    var calls = 0
    override suspend fun source(movieId: String): DataResult<PlaybackSource?> { calls++; return result }
}

class FakeProgressRepository : ProgressRepository {
    val writes = mutableListOf<Pair<String, Double>>()
    val cleared = mutableListOf<String>()
    /** null = todo bien; si no, save y clear fallan con ese error */
    var failWith: com.mavros.archiver.core.data.DataError? = null
    private val _saved = kotlinx.coroutines.flow.MutableSharedFlow<String>(extraBufferCapacity = 8)
    override val saved: kotlinx.coroutines.flow.SharedFlow<String> = _saved
    override suspend fun save(movieId: String, positionSeconds: Double): DataResult<Unit> {
        failWith?.let { return DataResult.Failure(it) }
        writes += movieId to positionSeconds
        _saved.emit(movieId)
        return DataResult.Success(Unit)
    }
    override suspend fun clear(movieId: String): DataResult<Unit> {
        failWith?.let { return DataResult.Failure(it) }
        cleared += movieId
        _saved.emit(movieId)
        return DataResult.Success(Unit)
    }
}

class FakeContainer(
    override val auth: FakeAuthRepository = FakeAuthRepository(),
    override val catalog: FakeCatalogRepository = FakeCatalogRepository(),
    override val playback: FakePlaybackRepository = FakePlaybackRepository(),
    override val progress: FakeProgressRepository = FakeProgressRepository(),
    override val device: com.mavros.archiver.core.data.DeviceAuthRepository = object : com.mavros.archiver.core.data.DeviceAuthRepository {
        override suspend fun requestCode(clientName: String) = DataResult.Failure(com.mavros.archiver.core.data.DataError.Server)
        override suspend fun poll(deviceCode: String) = DataResult.Failure(com.mavros.archiver.core.data.DataError.Server)
    },
    override val playlists: FakePlaylistRepository = FakePlaylistRepository(),
    override val updates: com.mavros.archiver.core.data.AppUpdateRepository = object : com.mavros.archiver.core.data.AppUpdateRepository {
        override suspend fun latest(app: String) = DataResult.Success(null)
    },
    override val requests: FakeRequestRepository = FakeRequestRepository(),
) : AppContainer {
    override val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
}

class FakePlaylistRepository : PlaylistRepository {
    val lists = mutableListOf(Playlist("l1", "Para el finde"), Playlist("l2", "Clásicos"))
    /** Qué hay en cada lista: ids de película o serie */
    val contents = mutableMapOf("l1" to mutableListOf<String>(), "l2" to mutableListOf())
    var detailResult: DataResult<PlaylistDetail?> = DataResult.Success(null)
    var nextResult: DataResult<ListPick?> = DataResult.Success(null)
    var failToggle = false
    val toggles = mutableListOf<Pair<String, PlaylistTarget>>()
    val nextRequests = mutableListOf<Pair<String, String>>()
    /** Para probar el doble toque: el toggle espera hasta que se complete */
    var gate: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    private fun PlaylistTarget.key() = when (this) {
        is PlaylistTarget.MovieTarget -> movieId
        is PlaylistTarget.SeriesTarget -> seriesId
    }

    override suspend fun lists() = DataResult.Success(lists.map { PlaylistSummary(it, contents[it.id]!!.size) })
    override suspend fun playlist(id: String) = detailResult
    override suspend fun membership(target: PlaylistTarget) = DataResult.Success(lists.map { PlaylistMembership(it, target.key() in contents[it.id]!!) })
    override suspend fun toggle(playlistId: String, target: PlaylistTarget): DataResult<Boolean> {
        toggles += playlistId to target
        gate?.await()
        if (failToggle) return DataResult.Failure(DataError.Network)
        val list = contents.getValue(playlistId)
        return DataResult.Success(if (list.remove(target.key())) false else list.add(target.key()))
    }
    override suspend fun create(name: String, add: PlaylistTarget?): DataResult<String> {
        val id = "l${lists.size + 1}"
        lists += Playlist(id, name.trim())
        contents[id] = mutableListOf()
        add?.let { contents.getValue(id).add(it.key()) }
        return DataResult.Success(id)
    }
    override suspend fun next(playlistId: String, movieId: String): DataResult<ListPick?> { nextRequests += playlistId to movieId; return nextResult }
}

class FakeRequestRepository : com.mavros.archiver.core.data.RequestRepository {
    val titles = mutableListOf<String>()
    var result: DataResult<com.mavros.archiver.core.data.RequestResult> = DataResult.Success(com.mavros.archiver.core.data.RequestResult.Sent)
    override suspend fun request(title: String): DataResult<com.mavros.archiver.core.data.RequestResult> { titles += title; return result }
}
