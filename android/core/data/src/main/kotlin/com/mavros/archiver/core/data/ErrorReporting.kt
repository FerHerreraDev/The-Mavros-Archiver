package com.mavros.archiver.core.data

import io.github.jan.supabase.SupabaseClient
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.util.UUID

/** Un fallo de la app tal como lo recibe `POST /api/errors` (ERR-07) */
@Serializable
data class CrashReport(
    /** `android` (teléfono) o `tv` */
    val source: String,
    val message: String,
    val stack: String? = null,
    /** Versión de la app que falló: las apps no tienen URL */
    val path: String? = null,
)

/** Lo que acepta la base (mismos límites que la web: lib/errors/core.ts) */
internal const val MAX_MESSAGE = 1000
internal const val MAX_STACK = 8000

/** Arma el reporte de un fallo: clase y mensaje (y la causa de fondo), stack recortado y versión */
fun crashReportOf(source: String, error: Throwable, version: String): CrashReport {
    fun describe(e: Throwable) = listOfNotNull(e::class.qualifiedName ?: e::class.simpleName, e.message?.takeIf { it.isNotBlank() }).joinToString(": ")
    var root = error
    val seen = mutableSetOf<Throwable>()
    while (root.cause != null && seen.add(root)) root = root.cause!!
    val message = if (root === error) describe(error) else "${describe(error)} (causa: ${describe(root)})"
    return CrashReport(
        source = source,
        message = message.take(MAX_MESSAGE),
        stack = error.stackTraceToString().take(MAX_STACK),
        path = "v$version",
    )
}

/**
 * Fallos pendientes de mandar, en archivos de la app (ERR-07). Se escribe al momento del fallo,
 * con el proceso a punto de morir: debe ser rápido y nunca lanzar.
 */
class CrashStore(private val dir: File, private val max: Int = 10) {
    private val json = Json { ignoreUnknownKeys = true }

    fun save(report: CrashReport) {
        runCatching {
            dir.mkdirs()
            File(dir, "crash-${System.currentTimeMillis()}-${UUID.randomUUID()}.json").writeText(json.encodeToString(CrashReport.serializer(), report))
            // Una app que truena en bucle no llena el teléfono: se quedan los más nuevos
            files().dropLast(max).forEach { it.delete() }
        }
    }

    /** Del más viejo al más nuevo; los archivos dañados se borran */
    fun pending(): List<Pair<File, CrashReport>> = files().mapNotNull { file ->
        runCatching { file to json.decodeFromString(CrashReport.serializer(), file.readText()) }
            .getOrElse { file.delete(); null }
    }

    fun remove(file: File) {
        file.delete()
    }

    private fun files(): List<File> =
        dir.listFiles { f -> f.isFile && f.name.startsWith("crash-") && f.name.endsWith(".json") }
            ?.sortedBy { it.name.removePrefix("crash-").substringBefore('-').toLongOrNull() ?: 0L }
            .orEmpty()
}

enum class SendResult {
    /** Llegó (o el servidor lo rechaza para siempre): se borra */
    Done,
    /** Sin red, límite o error del servidor: se intenta en el siguiente arranque */
    Retry,
}

interface ErrorReporter {
    suspend fun send(report: CrashReport): SendResult
}

/** Manda el reporte a la web; con sesión va el Bearer para saber de quién fue, sin sesión también se acepta */
class HttpErrorReporter(
    private val config: MavrosConfig,
    private val client: SupabaseClient,
    private val http: HttpClient = HttpClient(OkHttp),
) : ErrorReporter {
    private val json = Json { encodeDefaults = true }

    override suspend fun send(report: CrashReport): SendResult = try {
        val token = freshAccessToken(client)
        val res = http.post("${config.siteUrl.trimEnd('/')}/api/errors") {
            contentType(ContentType.Application.Json)
            if (token != null) header(HttpHeaders.Authorization, "Bearer $token")
            setBody(json.encodeToString(CrashReport.serializer(), report))
        }
        when {
            res.status == HttpStatusCode.NoContent -> SendResult.Done
            // 400 / 413: este reporte nunca va a pasar; reintentarlo solo gasta datos
            res.status == HttpStatusCode.BadRequest || res.status == HttpStatusCode.PayloadTooLarge -> SendResult.Done
            else -> SendResult.Retry
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        SendResult.Retry
    }
}

/**
 * Atrapa los fallos de la app (ERR-07): el reporte se guarda al tronar y se manda en el siguiente
 * arranque. El manejador anterior (el de Android, que cierra la app) sigue corriendo después.
 */
class CrashReporting(private val store: CrashStore, private val reporter: ErrorReporter) {
    fun install(source: String, version: String) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching { store.save(crashReportOf(source, error, version)) }
            previous?.uncaughtException(thread, error)
        }
    }

    /** Manda lo pendiente; a la primera falla de red se detiene (lo demás espera al siguiente arranque) */
    suspend fun flush() {
        for ((file, report) in store.pending()) {
            if (reporter.send(report) == SendResult.Retry) return
            store.remove(file)
        }
    }
}
