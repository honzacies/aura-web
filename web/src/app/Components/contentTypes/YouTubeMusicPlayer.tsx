"use client";

import { Spinner } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { Ambient } from "../Ambient";
import { FetchStreamBlob } from "../api";
import type { AudioQuality, HlsStream } from "../HlsMedia";
import { MediaControls, PlayFlash } from "../MediaControls";
import { MaterialIcon } from "../PlayerIcons";

/** Typ pro `canPlayType` - Opus ve WebM Safari umí jen novější, AAC všechno. */
function PlayableType(q: AudioQuality): string {
    if (q.codecs === "opus") return `${q.mimeType}; codecs="opus"`;
    if (q.codecs === "mp4a") return `${q.mimeType}; codecs="mp4a.40.2"`;
    return q.mimeType;
}

/**
 * Přehrávač YouTube Music: místo videa obal a zvuk, kvalita zvuku (Very High…Low)
 * v nastavení přehrávače. Stopa se stáhne celá a hraje z blobu jako u SoundCloudu.
 */
export function YouTubeMusicPlayer({ sig, stream, cover, title }: { sig: string; stream: HlsStream; cover: string; title: string }) {
    const [qualities, setQualities] = useState<AudioQuality[]>([]);
    const [qualityId, setQualityId] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [isReady, setIsReady] = useState(false);
    const [loadedBytes, setLoadedBytes] = useState(0);
    const [error, setError] = useState<string | null>(null);

    const audioRef = useRef<HTMLAudioElement>(null);
    const urlRef = useRef<string | null>(null);
    const settingsClosedAtRef = useRef(0);

    // co prohlížeč přehraje se ví až na klientovi; download nabízí všechno
    useEffect(() => {
        const probe = document.createElement("audio");
        const playable = (stream.audioQualities ?? []).filter(q => probe.canPlayType(PlayableType(q)) !== "");
        setQualities(playable);
        setQualityId(playable[0]?.id ?? null);
    }, [stream]);

    // blob drží celou stopu v paměti - po odchodu ho pustit
    useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

    async function Load(id: string | null, resume?: { time: number; isPaused: boolean }) {
        const audio = audioRef.current;
        if (!audio) return;
        setIsLoading(true);
        setError(null);
        setLoadedBytes(0);
        try {
            const { url } = await FetchStreamBlob({ key: sig, mode: "audio", quality: id ?? "auto" }, setLoadedBytes);
            if (urlRef.current) URL.revokeObjectURL(urlRef.current);
            urlRef.current = url;
            audio.src = url;
            audio.load();
            if (resume) audio.currentTime = resume.time;
            setIsReady(true);
            if (!resume?.isPaused) await audio.play();
        } catch (err) {
            setError(err instanceof Error ? err.message : "Couldn't load the stream.");
        } finally {
            setIsLoading(false);
        }
    }

    function ChangeQuality(id: string) {
        const audio = audioRef.current;
        if (!audio || id === qualityId) return;
        setQualityId(id);
        void Load(id, { time: audio.currentTime, isPaused: audio.paused });
    }

    function TogglePlay() {
        const audio = audioRef.current;
        // klik mimo otevřené nastavení ho jen zavře
        if (!audio || !isReady || Date.now() - settingsClosedAtRef.current < 300) return;
        if (audio.paused) void audio.play(); else audio.pause();
    }

    return (
        <div className="relative mx-auto aspect-square w-full" style={{ maxWidth: "min(100%, 70vh)" }}>
            <Ambient image={cover} />
            <div data-player-frame className="relative h-full w-full overflow-hidden rounded-xl">
                {/* biome-ignore lint/a11y/useMediaCaption: hudební stopa, titulky nejsou */}
                <audio ref={audioRef} />
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: stejně jako klik do obrazu u videa */}
                <img src={cover} alt={title} draggable={false} onClick={TogglePlay} className={`h-full w-full object-cover ${isReady ? "cursor-pointer" : ""}`} />
                <PlayFlash mediaRef={audioRef} />

                {(!isReady || isLoading) && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/30 p-4 text-center">
                        {isLoading ? (
                            <>
                                <Spinner size="lg" />
                                <p className="text-xs text-white">{(loadedBytes / 1024 / 1024).toFixed(1)} MB</p>
                            </>
                        ) : (
                            <>
                                <button type="button" aria-label="Play" onClick={() => void Load(qualityId)} className="cursor-pointer transition-transform hover:scale-110">
                                    <MaterialIcon name="play" className="size-12 text-white" />
                                </button>
                                {error && <p className="max-w-sm rounded-xl bg-danger/80 px-3 py-1 text-xs text-white">{error}</p>}
                            </>
                        )}
                    </div>
                )}

                {isReady && (
                    <div className="absolute right-0 bottom-0 left-0 z-10 bg-gradient-to-b from-transparent to-black/90 p-2">
                        <MediaControls
                            mediaRef={audioRef}
                            fallbackDuration={stream.duration ?? undefined}
                            qualities={qualities.length > 0 ? qualities.map(q => ({ id: q.id, label: q.label })) : undefined}
                            quality={qualityId ?? undefined}
                            onQualityChange={ChangeQuality}
                            onSettingsOpenChange={open => { if (!open) settingsClosedAtRef.current = Date.now(); }}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
