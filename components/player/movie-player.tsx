'use client'

import '@videojs/react/video/skin.css'
// Menús del reproductor en español (la página tiene lang="es")
import '@videojs/react/i18n/locales/es/register'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { VideoPlayer, VideoSkin } from '@videojs/react/video'
import { HlsJsVideo, type HlsJsAdapter, type HlsSource } from '@videojs/react/media/hlsjs-video'
import { createClient } from '@/lib/supabase/client'
import { swapToken } from '@/lib/video/swap-token'
import { AUDIO_KEY, OFF, pickTrack, readPreference, savePreference, SUBTITLES_KEY } from '@/lib/video/track-preference'

const SAVE_EVERY_SECONDS = 10
// Renovar el token 5 min antes de que caduque (WATCH-03)
const REFRESH_BEFORE_MS = 5 * 60 * 1000

type Props = {
  movieId: string
  title: string
  poster: string | null
  initialUrl: string
  initialExpiresAt: string
  startAt: number
  /** Lo siguiente (episodio SER-12 o elemento de la lista PL-06): al terminar se ofrece con cuenta regresiva */
  next?: { href: string; title: string; label: string; heading: string } | null
}

const NEXT_COUNTDOWN_SECONDS = 10

type HlsErrorData = { fatal?: boolean; response?: { code?: number }; networkDetails?: { status?: number } }
type HlsHandler = (...a: unknown[]) => void
type HlsEngine = { on: (e: string, fn: HlsHandler) => void; off: (e: string, fn: HlsHandler) => void; audioTracks: { lang?: string }[]; audioTrack: number }

const isSubtitles = (t: TextTrack) => t.kind === 'subtitles' || t.kind === 'captions'

export function MoviePlayer({ movieId, title, poster, initialUrl, initialExpiresAt, startAt, next }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const mediaRef = useRef<HlsJsAdapter>(null)
  const latestUrl = useRef(initialUrl)
  const refreshing = useRef<Promise<boolean> | null>(null)
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastSaved = useRef<number | null>(null)
  const resumed = useRef(false)
  // Solo se recuerda lo que el usuario cambia ya reproduciendo, no lo que se elige solo al cargar
  const started = useRef(false)
  const supabase = useMemo(() => createClient(), [])
  const [showNext, setShowNext] = useState(false)

  // --- Token --------------------------------------------------------------
  // refresh y scheduleRefresh se llaman entre sí: el temporizador usa siempre la última refresh vía ref
  const refreshRef = useRef<() => Promise<boolean>>(async () => false)
  const scheduleRefresh = useCallback((expiresAt: string) => {
    clearTimeout(refreshTimer.current)
    const wait = Math.max(0, Date.parse(expiresAt) - Date.now() - REFRESH_BEFORE_MS)
    refreshTimer.current = setTimeout(() => void refreshRef.current(), wait)
  }, [])

  const refresh = useCallback(async () => {
    // Una sola renovación a la vez aunque fallen varios segmentos juntos
    refreshing.current ??= (async () => {
      try {
        const res = await fetch(`/api/playback/${movieId}`, { cache: 'no-store' })
        if (!res.ok) return false
        const { url, expires_at } = (await res.json()) as { url: string; expires_at: string }
        latestUrl.current = url
        scheduleRefresh(expires_at)
        return true
      } catch {
        return false
      } finally {
        setTimeout(() => (refreshing.current = null), 0)
      }
    })()
    return refreshing.current
  }, [movieId, scheduleRefresh])

  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  useEffect(() => {
    scheduleRefresh(initialExpiresAt)
    return () => clearTimeout(refreshTimer.current)
  }, [initialExpiresAt, scheduleRefresh])

  // hls.js pide cada playlist/segmento por XHR: se reescribe la URL con el token vigente,
  // así renovar no obliga a recargar el video
  const source = useMemo<HlsSource>(
    () => ({
      src: initialUrl,
      engine: {
        hlsJs: {
          xhrSetup: (xhr: XMLHttpRequest, url: string) => {
            xhr.open('GET', swapToken(url, latestUrl.current), true)
          },
        },
      },
    }),
    [initialUrl]
  )

  // Si el Worker responde 403 (token caducado/rotado): renovar y retomar desde el mismo punto
  useEffect(() => {
    let attached: { off: (e: string, fn: (...a: unknown[]) => void) => void } | null = null
    const onError = async (_event: unknown, data: HlsErrorData) => {
      const status = data?.response?.code ?? data?.networkDetails?.status
      if (status !== 403) return
      if (await refresh()) {
        mediaRef.current?.engine?.startLoad(videoRef.current?.currentTime ?? -1)
      }
    }
    const handler = onError as unknown as (...a: unknown[]) => void
    const timer = setInterval(() => {
      const engine = mediaRef.current?.engine as unknown as typeof attached & { on: (e: string, fn: (...a: unknown[]) => void) => void } | null
      if (engine && engine !== attached) {
        attached?.off('hlsError', handler)
        engine.on('hlsError', handler)
        attached = engine
      }
    }, 250)
    return () => {
      clearInterval(timer)
      attached?.off('hlsError', handler)
    }
  }, [refresh])

  // --- Idiomas (WATCH-05): audio y subtítulos recordados en este navegador ---
  useEffect(() => {
    let attached: HlsEngine | null = null
    const onAudioTracks = () => {
      if (!attached) return
      const i = pickTrack(attached.audioTracks, readPreference(AUDIO_KEY))
      if (i >= 0 && i !== attached.audioTrack) attached.audioTrack = i
    }
    const onAudioSwitched = (_event: unknown, data: { id: number }) => {
      if (started.current) savePreference(AUDIO_KEY, attached?.audioTracks[data.id]?.lang)
    }
    const handlers: [string, HlsHandler][] = [
      ['hlsAudioTracksUpdated', onAudioTracks as HlsHandler],
      ['hlsAudioTrackSwitched', onAudioSwitched as HlsHandler],
    ]
    const timer = setInterval(() => {
      const engine = mediaRef.current?.engine as unknown as HlsEngine | null
      if (engine && engine !== attached) {
        handlers.forEach(([e, fn]) => attached?.off(e, fn))
        handlers.forEach(([e, fn]) => engine.on(e, fn))
        attached = engine
        if (engine.audioTracks?.length) onAudioTracks()
      }
    }, 250)
    return () => {
      clearInterval(timer)
      handlers.forEach(([e, fn]) => attached?.off(e, fn))
    }
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const tracks = video.textTracks
    const onAdd = (event: TrackEvent) => {
      const track = event.track as TextTrack | null
      if (!track || !isSubtitles(track) || Array.from(tracks).some((t) => isSubtitles(t) && t.mode === 'showing')) return
      if (pickTrack([{ lang: track.language }], readPreference(SUBTITLES_KEY)) === 0) track.mode = 'showing'
    }
    const onChange = () => {
      // hls.js apaga y quita sus pistas al salir: eso no es una elección
      if (!started.current || !video.querySelector('track[data-removeondestroy]')) return
      const showing = Array.from(tracks).find((t) => isSubtitles(t) && t.mode === 'showing')
      savePreference(SUBTITLES_KEY, showing?.language || OFF)
    }
    tracks.addEventListener('addtrack', onAdd)
    tracks.addEventListener('change', onChange)
    return () => {
      tracks.removeEventListener('addtrack', onAdd)
      tracks.removeEventListener('change', onChange)
    }
  }, [])

  // --- Progreso (PRG-01) --------------------------------------------------
  const save = useCallback(
    async (position: number) => {
      if (!Number.isFinite(position) || position < 0) return
      lastSaved.current = position
      await supabase
        .from('watch_progress')
        .upsert({ movie_id: movieId, position_seconds: Math.round(position * 1000) / 1000 }, { onConflict: 'user_id,movie_id' })
    },
    [movieId, supabase]
  )

  // Al salir (PRG-06) la página puede morir antes de que el cliente de Supabase arranque su petición
  // (espera la sesión de forma asíncrona). Con el token ya en memoria se manda un fetch keepalive,
  // que el navegador termina de enviar aunque la pestaña ya se haya cerrado.
  const accessToken = useRef<string | null>(null)
  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => (accessToken.current = data.session?.access_token ?? null))
    const { data } = supabase.auth.onAuthStateChange((_event, session) => (accessToken.current = session?.access_token ?? null))
    return () => data.subscription.unsubscribe()
  }, [supabase])

  useEffect(() => {
    const flush = () => {
      const t = videoRef.current?.currentTime
      if (t === undefined || t === lastSaved.current || t <= 0) return
      const token = accessToken.current
      if (!token) return void save(t)
      lastSaved.current = t
      void fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/watch_progress?on_conflict=user_id,movie_id`, {
        method: 'POST',
        keepalive: true,
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({ movie_id: movieId, position_seconds: Math.round(t * 1000) / 1000 }),
      }).catch(() => {})
    }
    const onVisibility = () => document.visibilityState === 'hidden' && flush()
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      flush()
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [save, movieId])

  return (
    <div className="relative">
      <VideoPlayer title={title} poster={poster ?? undefined}>
        <VideoSkin className="w-full overflow-hidden rounded-2xl border border-border bg-black" style={{ aspectRatio: '16 / 9' }}>
          <HlsJsVideo
            ref={videoRef}
            mediaRef={mediaRef}
            source={source}
            playsInline
            preload="metadata"
            data-testid="movie-video"
            onLoadedMetadata={() => {
              // PRG-02: retomar una sola vez, al cargar
              if (!resumed.current && startAt > 0 && videoRef.current) {
                videoRef.current.currentTime = startAt
              }
              resumed.current = true
            }}
            onTimeUpdate={() => {
              const t = videoRef.current?.currentTime ?? 0
              if (lastSaved.current === null || Math.abs(t - lastSaved.current) >= SAVE_EVERY_SECONDS) void save(t)
            }}
            onPause={() => void save(videoRef.current?.currentTime ?? 0)}
            onEnded={() => {
              void save(videoRef.current?.duration ?? 0)
              if (next) setShowNext(true)
            }}
            onPlay={() => {
              started.current = true
              setShowNext(false)
            }}
          />
          {/* Dentro del skin: sigue visible en pantalla completa */}
          {next && showNext && <NextEpisode next={next} onCancel={() => setShowNext(false)} />}
        </VideoSkin>
      </VideoPlayer>
    </div>
  )
}

/** "Siguiente episodio en 10 s" (o "Siguiente en la lista") con Ver ahora / Cancelar (SER-12, PL-06) */
function NextEpisode({ next, onCancel }: { next: NonNullable<Props['next']>; onCancel: () => void }) {
  const router = useRouter()
  const [left, setLeft] = useState(NEXT_COUNTDOWN_SECONDS)
  const href = next.href

  useEffect(() => {
    if (left <= 0) {
      router.push(href)
      return
    }
    const timer = setTimeout(() => setLeft((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [left, href, router])

  return (
    <div
      role="dialog"
      aria-label={next.heading}
      className="absolute bottom-16 right-4 z-10 w-72 space-y-3 rounded-2xl border border-border bg-black/85 p-4 backdrop-blur"
    >
      <div>
        <p className="text-xs font-mono uppercase tracking-wide text-muted-foreground">
          {next.heading} en {left} s
        </p>
        <p className="mt-1 text-sm font-medium text-foreground line-clamp-2">{next.label ? `${next.label} · ${next.title}` : next.title}</p>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          autoFocus
          onClick={() => router.push(href)}
          className="flex-1 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
        >
          Ver ahora
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-full border border-border px-4 py-2 text-sm text-muted-foreground hover:text-foreground"
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}
