package com.mavros.archiver.core.android.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mavros.archiver.core.data.CatalogRepository
import com.mavros.archiver.core.data.DataError
import com.mavros.archiver.core.data.DataResult
import com.mavros.archiver.core.data.ProgressRepository
import com.mavros.archiver.core.model.MovieDetail
import com.mavros.archiver.core.model.ProgressRules
import com.mavros.archiver.core.model.formatTimestamp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

sealed interface DetailUiState {
    data object Loading : DetailUiState
    data class Error(val error: DataError) : DetailUiState
    data object NotAvailable : DetailUiState
    /** [watchedBusy]: se está guardando "vista" / "no vista" (WATCHED-01) */
    data class Content(val detail: MovieDetail, val watchedBusy: Boolean = false) : DetailUiState
}

class DetailViewModel(
    private val repository: CatalogRepository,
    private val movieId: String,
    private val progress: ProgressRepository? = null,
) : ViewModel() {
    private val _state = MutableStateFlow<DetailUiState>(DetailUiState.Loading)
    val state: StateFlow<DetailUiState> = _state

    /** Por qué no se pudo marcar como vista / no vista; null = nada que decir */
    private val _watchedError = MutableStateFlow<DataError?>(null)
    val watchedError: StateFlow<DataError?> = _watchedError

    init {
        load()
        // El guardado de salida del reproductor puede llegar después de volver a esta pantalla (MOB-19)
        progress?.let { p -> viewModelScope.launch { p.saved.filter { it == movieId }.collect { refresh() } } }
    }

    fun retry() = load()

    /**
     * "Marcar como vista" / "no vista" (WATCHED-01, WATCHED-02): vista = progreso al final; no vista = se borra.
     * Se ve al instante; si falla, regresa y dice por qué. Sin red, "vista" queda pendiente en el
     * aparato y se manda al reconectar (como el progreso, DL-05), así que no regresa.
     */
    fun toggleWatched() {
        val p = progress ?: return
        val content = _state.value as? DetailUiState.Content ?: return
        if (content.watchedBusy) return
        val movie = content.detail.movie
        val watched = ProgressRules.isWatched(content.detail.positionSeconds, movie.durationSeconds)
        val end = movie.durationSeconds.toDouble()
        _watchedError.value = null
        _state.value = DetailUiState.Content(content.detail.copy(positionSeconds = if (watched) null else end), watchedBusy = true)
        viewModelScope.launch {
            val result = if (watched) p.clear(movieId) else p.save(movieId, end)
            val keep = result is DataResult.Success || (!watched && (result as DataResult.Failure).error == DataError.Network)
            val now = _state.value as? DetailUiState.Content
            if (keep) {
                if (now != null) _state.value = now.copy(watchedBusy = false)
            } else {
                _state.value = DetailUiState.Content(content.detail)
                _watchedError.value = (result as DataResult.Failure).error
            }
        }
    }

    /** Al volver del reproductor: progreso nuevo sin mostrar el skeleton (MOB-19) */
    fun refresh() = load(showLoading = false)

    private var job: Job? = null

    private fun load(showLoading: Boolean = true) {
        job?.cancel()
        if (showLoading || _state.value !is DetailUiState.Content) _state.value = DetailUiState.Loading
        job = viewModelScope.launch {
            val result = repository.movie(movieId)
            if (!isActive) return@launch
            when (result) {
                is DataResult.Success -> _state.value = result.value?.let { DetailUiState.Content(it) } ?: DetailUiState.NotAvailable
                // Con el detalle ya en pantalla, un refresco fallido no lo borra
                is DataResult.Failure -> if (showLoading || _state.value !is DetailUiState.Content) _state.value = DetailUiState.Error(result.error)
            }
        }
    }
}

/** Texto del botón según el progreso (MOB-08, reglas de PRG-02) */
fun playLabel(detail: MovieDetail): String {
    val start = ProgressRules.resumePosition(detail.positionSeconds, detail.movie.durationSeconds)
    return if (start > 0) "Continuar desde ${formatTimestamp(start)}" else "Reproducir"
}

/** ¿Ya la vio? (WATCHED-01) */
fun isWatched(detail: MovieDetail) = ProgressRules.isWatched(detail.positionSeconds, detail.movie.durationSeconds)

/** Texto del botón "Marcar como vista": un episodio es "visto", una película "vista" (WATCHED-01) */
fun watchedLabel(detail: MovieDetail): String {
    val episode = detail.movie.seriesId != null
    return when {
        isWatched(detail) -> if (episode) "Visto" else "Vista"
        episode -> "Marcar como visto"
        else -> "Marcar como vista"
    }
}

/** Por qué no se pudo marcar (WATCHED-01) */
fun watchedErrorText(error: DataError) = when (error) {
    DataError.Network -> "Sin conexión: no se pudo quitar. Intenta de nuevo."
    DataError.Unauthorized -> "Tu sesión expiró. Vuelve a entrar."
    DataError.Server -> "No se pudo guardar. Intenta de nuevo."
}
