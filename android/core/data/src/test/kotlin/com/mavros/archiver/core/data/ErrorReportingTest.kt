package com.mavros.archiver.core.data

import io.github.jan.supabase.auth.MemorySessionManager
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.user.UserSession
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.respondError
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlin.time.Clock
import kotlin.time.Duration.Companion.hours

/** ERR-07: los fallos de las apps se guardan al tronar y llegan a la web en el siguiente arranque */
class ErrorReportingTest {
    private val dir: File = Files.createTempDirectory("crashes").toFile()
    private val config = MavrosConfig("http://127.0.0.1:9", "anon", "https://mavros.test/")

    @AfterTest fun cleanup() {
        dir.deleteRecursively()
    }

    private fun report(n: Int = 1) = CrashReport("android", "java.lang.IllegalStateException: falla $n", "stack $n", "v1.3.0 (7)")

    private fun reporter(engine: MockEngine, withSession: Boolean): HttpErrorReporter {
        val client = createMavrosSupabase(config, MemorySessionManager())
        if (withSession) runBlocking {
            client.auth.importSession(
                UserSession(accessToken = "tok-123", refreshToken = "r", expiresIn = 3600, tokenType = "bearer", user = null, expiresAt = Clock.System.now() + 1.hours),
                autoRefresh = false,
            )
        }
        return HttpErrorReporter(config, client, HttpClient(engine))
    }

    @Test fun `el reporte lleva clase, mensaje, causa de fondo, stack recortado y version`() {
        val error = RuntimeException("arriba", IOException("conexion cerrada"))
        val r = crashReportOf("tv", error, "1.3.0 (7)")
        assertEquals("tv", r.source)
        assertEquals("java.lang.RuntimeException: arriba (causa: java.io.IOException: conexion cerrada)", r.message)
        assertTrue(r.stack!!.startsWith("java.lang.RuntimeException: arriba"))
        assertTrue(r.stack!!.contains("\tat "), "el stack trae frames")
        assertEquals("v1.3.0 (7)", r.path)

        val huge = IllegalStateException("x".repeat(5000))
        val cut = crashReportOf("android", huge, "1")
        assertEquals(MAX_MESSAGE, cut.message.length)
        assertTrue(cut.stack!!.length <= MAX_STACK)
        // Sin mensaje: solo la clase
        assertEquals("java.lang.NullPointerException", crashReportOf("android", NullPointerException(), "1").message)
    }

    @Test fun `se guardan en archivos, se leen del mas viejo al mas nuevo y no pasan del maximo`() {
        val store = CrashStore(dir, max = 3)
        for (i in 1..5) {
            store.save(report(i))
            Thread.sleep(2)
        }
        val pending = store.pending()
        assertEquals(listOf("stack 3", "stack 4", "stack 5"), pending.map { it.second.stack })
        store.remove(pending.first().first)
        assertEquals(2, store.pending().size)

        // Un archivo dañado no rompe nada: se descarta
        File(dir, "crash-1-roto.json").writeText("{no es json")
        assertEquals(2, store.pending().size)
        assertEquals(false, File(dir, "crash-1-roto.json").exists())
    }

    @Test fun `manda POST JSON con Bearer si hay sesion y sin Authorization si no`() = runBlocking {
        val engine = MockEngine { respond("", HttpStatusCode.NoContent) }
        assertEquals(SendResult.Done, reporter(engine, withSession = true).send(report()))
        assertEquals(SendResult.Done, reporter(engine, withSession = false).send(report()))

        val (withAuth, anonymous) = engine.requestHistory
        assertEquals(HttpMethod.Post, withAuth.method)
        assertEquals("https://mavros.test/api/errors", withAuth.url.toString())
        assertEquals("Bearer tok-123", withAuth.headers[HttpHeaders.Authorization])
        assertNull(anonymous.headers[HttpHeaders.Authorization])
        val body = Json.parseToJsonElement((withAuth.body as TextContent).text).jsonObject
        assertEquals("android", body["source"]!!.jsonPrimitive.content)
        assertEquals("java.lang.IllegalStateException: falla 1", body["message"]!!.jsonPrimitive.content)
        assertEquals("stack 1", body["stack"]!!.jsonPrimitive.content)
        assertEquals("v1.3.0 (7)", body["path"]!!.jsonPrimitive.content)
        assertTrue((withAuth.body as TextContent).contentType.toString().startsWith("application/json"))
    }

    @Test fun `rechazado para siempre se da por hecho y sin red, limite o 500 se reintenta`() = runBlocking {
        assertEquals(SendResult.Done, reporter(MockEngine { respondError(HttpStatusCode.BadRequest) }, false).send(report()))
        assertEquals(SendResult.Done, reporter(MockEngine { respondError(HttpStatusCode.PayloadTooLarge) }, false).send(report()))
        assertEquals(SendResult.Retry, reporter(MockEngine { respondError(HttpStatusCode.TooManyRequests) }, false).send(report()))
        assertEquals(SendResult.Retry, reporter(MockEngine { respondError(HttpStatusCode.InternalServerError) }, false).send(report()))
        assertEquals(SendResult.Retry, reporter(MockEngine { throw IOException("sin red") }, false).send(report()))
    }

    @Test fun `flush borra lo enviado y a la primera falla deja el resto para despues`() = runBlocking {
        val store = CrashStore(dir)
        for (i in 1..3) {
            store.save(report(i))
            Thread.sleep(2)
        }
        val sent = mutableListOf<String>()
        var online = true
        val fake = object : ErrorReporter {
            override suspend fun send(report: CrashReport): SendResult {
                if (!online || report.stack == "stack 2") return SendResult.Retry
                sent += report.stack!!
                return SendResult.Done
            }
        }
        CrashReporting(store, fake).flush()
        assertEquals(listOf("stack 1"), sent)
        assertEquals(listOf("stack 2", "stack 3"), store.pending().map { it.second.stack })

        online = false
        CrashReporting(store, fake).flush()
        assertEquals(2, store.pending().size)
    }

    @Test fun `al tronar guarda el reporte y deja que Android cierre la app como siempre`() {
        val original = Thread.getDefaultUncaughtExceptionHandler()
        var delegated: Throwable? = null
        try {
            Thread.setDefaultUncaughtExceptionHandler { _, e -> delegated = e }
            val store = CrashStore(dir)
            CrashReporting(store, object : ErrorReporter {
                override suspend fun send(report: CrashReport) = SendResult.Done
            }).install("tv", "1.3.0 (7)")

            val boom = IllegalStateException("boom")
            val thread = Thread { throw boom }
            thread.start()
            thread.join()

            assertSame(boom, delegated)
            val saved = store.pending().single().second
            assertEquals("tv", saved.source)
            assertEquals("java.lang.IllegalStateException: boom", saved.message)
            assertEquals("v1.3.0 (7)", saved.path)
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(original)
        }
    }
}
