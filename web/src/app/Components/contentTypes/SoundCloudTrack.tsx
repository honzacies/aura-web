"use client";

import { Avatar, Button, Popover, Spinner } from "@heroui/react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { useEffect, useRef, useState } from "react";
import { FetchStreamBlob, FetchStreamBytes } from "../api";
import { RemuxAudio, SaveBlob, type TrackInput } from "../Ffmpeg";
import { EstimateBytes, RunQueued } from "../DownloadQueue";
import { MediaControls, PlayFlash } from "../MediaControls";
import { MaterialIcon } from "../PlayerIcons";
import { useCoverGradient } from "../useCoverGradient";

dayjs.extend(relativeTime);

export interface SoundCloudUserSubscription {
    product: Record<string, unknown>;
}

export interface SoundCloudUserBadges {
    pro: boolean;
    creator_mid_tier: boolean;
    pro_unlimited: boolean;
    verified: boolean;
}

export interface SoundCloudUser {
    avatar_url: string;
    city: string | null;
    comments_count: number;
    country_code: string | null;
    created_at: string | null;
    creator_subscriptions: Array<Record<string, unknown>>;
    creator_subscription: SoundCloudUserSubscription;
    description: string | null;
    followers_count: number;
    followings_count: number;
    first_name: string;
    full_name: string;
    groups_count: number;
    id: number;
    kind: "user";
    last_modified: string;
    last_name: string;
    likes_count: number;
    playlist_likes_count: number;
    permalink: string;
    permalink_url: string;
    playlist_count: number;
    reposts_count: number | null;
    track_count: number;
    uri: string;
    urn: string;
    username: string;
    verified: boolean;
    visuals: unknown | null;
    badges: SoundCloudUserBadges;
    station_urn: string;
    station_permalink: string;
    date_of_birth: string | null;
}

export interface SoundCloudPublisherMetadata {
    id: number;
    urn: string;
    contains_music: boolean;
    artist: string;
    album_title: string;
    writer_composer: string;
}

export interface SoundCloudMedia {
    transcodings: Transcoding[];
}

export interface TranscodingFormat {
    protocol: "hls" | "progressive" | string;
    mime_type: string;
}

export interface Transcoding {
    url: string;
    preset: string;
    duration: number;
    snipped: boolean;
    format: TranscodingFormat;
    quality: "hq" | "sq" | "lq" | string;
    is_legacy_transcoding: boolean;
}

export interface SoundCloudTrack {
    artwork_url: string;
    caption: string | null;
    commentable: boolean;
    comment_count: number;
    created_at: string;
    description: string;
    downloadable: boolean;
    download_count: number;
    duration: number;
    full_duration: number;
    embeddable_by: string;
    genre: string;
    has_downloads_left: boolean;
    id: number;
    kind: "track";
    label_name: string | null;
    last_modified: string;
    license: string;
    likes_count: number;
    permalink: string;
    permalink_url: string;
    playback_count: number;
    public: boolean;
    publisher_metadata: SoundCloudPublisherMetadata;
    purchase_title: string | null;
    purchase_url: string | null;
    release_date: string | null;
    reposts_count: number;
    secret_token: string | null;
    sharing: string;
    state: "finished" | "processing" | string;
    streamable: boolean;
    tag_list: string;
    title: string;
    uri: string;
    urn: string;
    user_id: number;
    visuals: unknown | null;
    waveform_url: string;
    display_date: string;
    media: SoundCloudMedia;
    station_urn: string;
    station_permalink: string;
    track_authorization: string;
    monetization_model: string;
    policy: string;
    user: SoundCloudUser;
}

const PRESET_LABELS: Record<string, string> = {
    aac_160k: "AAC 160kbps",
    aac_96k: "AAC 96kbps",
    mp3_1_0: "MP3 128kbps",
    mp3_0_1: "MP3 128kbps",
    mp3_0_0: "MP3 128kbps",
};

/**
 * Co jde nabídnout ke stažení. `abr_sq` je master playlist (`audio/mpegurl`)
 * přepínající mezi stejnými AAC variantami - anonymnímu klientovi ho SoundCloud
 * nevydá (404), takže by stažení vždycky spadlo.
 */
function IsDownloadable(t: Transcoding): boolean {
    return t.format.protocol === "hls" && !t.format.mime_type.includes("mpegurl");
}

/** aac_160k -> 160 kbit/s, mp3_* -> 128 kbit/s. Jen pro odhad velikosti ve frontě. */
function PresetBitrate(preset: string): number | null {
    const kbps = Number(preset.match(/_(\d+)k$/)?.[1]) || (preset.startsWith("mp3") ? 128 : 0);
    return kbps ? kbps * 1000 : null;
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

/**
 * SoundCloud posílá popis jako HTML (odkazy, `&nbsp;`). Karta ho ukazuje jako
 * text, takže se značky zahodí - vkládat cizí HTML do stránky by byla díra.
 */
function PlainText(value: string | null): string {
    if (!value) return "";
    return value
        .replace(/<[^>]*>/g, "")
        .replace(/&(#?\w+);/g, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match)
        .trim();
}

export default function SoundCloudTrack({ json, sig }: { json: SoundCloudTrack; sig: string }) {
    const [hasEverLoaded, setHasEverLoaded] = useState(false);
    const [isBuffering, setIsBuffering] = useState(false);
    const [loadedBytes, setLoadedBytes] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [isQualityOpen, setIsQualityOpen] = useState(false);
    const [audioUrl, setAudioUrl] = useState<string | null>(null);

    const playerRef = useRef<HTMLAudioElement>(null);
    const settingsClosedAtRef = useRef(0);

    const artworkUrl = json.artwork_url ? json.artwork_url.replace("-large", "-t500x500") : "";

    const { imgRef, gradientCSS } = useCoverGradient(artworkUrl);

    // Blob drží celou skladbu v paměti, po odchodu ji pustit.
    useEffect(() => {
        return () => { if (audioUrl) URL.revokeObjectURL(audioUrl); };
    }, [audioUrl]);

    async function CreatePlayer() {
        setHasEverLoaded(true);
        setIsBuffering(true);
        setError(null);
        setLoadedBytes(0);

        try {
            // "auto" nechá výběr nejlepší kvality na serveru - dřív se tu
            // posílal natvrdo transcodings[0], což byl jen první v seznamu.
            const { url } = await FetchStreamBlob(
                { key: sig, mode: "audio", quality: "auto" },
                setLoadedBytes,
            );

            setAudioUrl(url);
            if (playerRef.current) {
                playerRef.current.src = url;
                playerRef.current.load();
                await playerRef.current.play();
            }
        } catch (err) {
            console.error("Chyba při načítání streamu", err);
            setError(err instanceof Error ? err.message : "Couldn't load the stream.");
            setHasEverLoaded(false);
        } finally {
            setIsBuffering(false);
        }
    }

    /** Klik do obalu = play/pause, stejně jako klik do obrazu u videa. */
    function TogglePlay() {
        const audio = playerRef.current;
        // klik mimo otevřené nastavení ho jen zavře (pointerdown ho zavřel těsně před tímhle klikem)
        if (!audio || !audioUrl || Date.now() - settingsClosedAtRef.current < 300) return;
        if (audio.paused) void audio.play(); else audio.pause();
    }

    /** Obal se přibalí do tagů; když ho CDN nepustí přes CORS, jde se bez něj. */
    async function FetchCover(): Promise<TrackInput | undefined> {
        if (!artworkUrl) return undefined;
        try {
            const res = await fetch(artworkUrl);
            if (!res.ok) return undefined;
            const buffer = new Uint8Array(await res.arrayBuffer());
            const ext = res.headers.get("Content-Type")?.includes("png") ? "png" : "jpg";
            return { data: buffer, ext };
        } catch {
            return undefined;
        }
    }

    /** Průběh ukazuje fronta vpravo dole - karta jen stahování spustí. */
    function Download(preset: string) {
        setIsQualityOpen(false);

        const estimate = EstimateBytes(PresetBitrate(preset), json.duration / 1000);

        void RunQueued(json.title, "soundcloud", [{ kind: "audio", estimate }], async ({ report, progress, signal }) => {
            report({ phase: "downloading" });
            const [audio, cover] = await Promise.all([
                FetchStreamBytes({ key: sig, mode: "audio", quality: preset, signal }, bytes => progress("audio", bytes)),
                FetchCover(),
            ]);
            progress("audio", audio.data.length, true);
            signal.throwIfAborted();

            report({ phase: "remuxing", ratio: 0 });
            const blob = await RemuxAudio(
                { data: audio.data, ext: audio.ext },
                {
                    cover,
                    tags: {
                        title: json.title,
                        artist: json.publisher_metadata?.artist || json.user.username,
                        album: json.publisher_metadata?.album_title || undefined,
                        genre: json.genre || undefined,
                        date: json.display_date?.slice(0, 4),
                        comment: json.permalink_url,
                    },
                    onProgress: ratio => report({ ratio }),
                },
            );

            report({ phase: "saving" });
            SaveBlob(blob, `${json.title}.m4a`);
        });
    }

    return (
        <div className="w-full min-h-full pt-8 pb-24 flex flex-row items-center justify-center">
            {/* biome-ignore lint/a11y/useMediaCaption: hudební stopa, titulky nejsou */}
            <audio
                ref={playerRef}
                onWaiting={() => setIsBuffering(true)}
                onPlaying={() => setIsBuffering(false)}
            />
            <div className="relative p-4 rounded-2xl w-lg overflow-hidden shadow-2xl">
                <div className="absolute inset-0 pointer-events-none transition-all duration-700" style={{ background: gradientCSS }}>
                    <img ref={imgRef} src={artworkUrl} alt="Color source" className="hidden" />
                </div>

                <div className="relative z-10 flex flex-col gap-4">
                    <div className="flex flex-row items-center justify-between">
                        <div className="flex flex-row items-center gap-2">
                            <svg role="img" className="w-10 h-10 fill-white" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>SoundCloud</title><path d="M23.999 14.165c-.052 1.796-1.612 3.169-3.4 3.169h-8.18a.68.68 0 0 1-.675-.683V7.862a.747.747 0 0 1 .452-.724s.75-.513 2.333-.513a5.364 5.364 0 0 1 2.763.755 5.433 5.433 0 0 1 2.57 3.54c.282-.08.574-.121.868-.12.884 0 1.73.358 2.347.992s.948 1.49.922 2.373ZM10.721 8.421c.247 2.98.427 5.697 0 8.672a.264.264 0 0 1-.53 0c-.395-2.946-.22-5.718 0-8.672a.264.264 0 0 1 .53 0ZM9.072 9.448c.285 2.659.37 4.986-.006 7.655a.277.277 0 0 1-.55 0c-.331-2.63-.256-5.02 0-7.655a.277.277 0 0 1 .556 0Zm-1.663-.257c.27 2.726.39 5.171 0 7.904a.266.266 0 0 1-.532 0c-.38-2.69-.257-5.21 0-7.904a.266.266 0 0 1 .532 0Zm-1.647.77a26.108 26.108 0 0 1-.008 7.147.272.272 0 0 1-.542 0 27.955 27.955 0 0 1 0-7.147.275.275 0 0 1 .55 0Zm-1.67 1.769c.421 1.865.228 3.5-.029 5.388a.257.257 0 0 1-.514 0c-.21-1.858-.398-3.549 0-5.389a.272.272 0 0 1 .543 0Zm-1.655-.273c.388 1.897.26 3.508-.01 5.412-.026.28-.514.283-.54 0-.244-1.878-.347-3.54-.01-5.412a.283.283 0 0 1 .56 0Zm-1.668.911c.4 1.268.257 2.292-.026 3.572a.257.257 0 0 1-.514 0c-.241-1.262-.354-2.312-.023-3.572a.283.283 0 0 1 .563 0Z" /></svg>
                            <p className="text-white">track</p>
                        </div>
                    </div>

                    <div>
                        <div className="relative" data-player-frame>
                            {audioUrl && (
                                <div className="absolute right-0 bottom-0 left-0 z-3 p-2 rounded-b-xl bg-gradient-to-b from-transparent to-black/90">
                                    <MediaControls
                                        mediaRef={playerRef}
                                        fallbackDuration={json.duration / 1000}
                                        onSettingsOpenChange={open => { if (!open) settingsClosedAtRef.current = Date.now(); }}
                                    />
                                </div>
                            )}

                            {(!hasEverLoaded || isBuffering) && (
                                <div className="absolute w-full h-full z-2 flex flex-row items-center justify-center">
                                    {!hasEverLoaded ? (
                                        <button type="button" aria-label="Play" className="hover:scale-110 transition-transform cursor-pointer" onClick={() => void CreatePlayer()}>
                                            <MaterialIcon name="play" className="size-12 text-white" />
                                        </button>
                                    ) : (
                                        <div className="flex flex-col items-center gap-2">
                                            <Spinner size="lg" />
                                            <p className="text-white text-xs">{(loadedBytes / 1024 / 1024).toFixed(1)} MB</p>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* biome-ignore lint/a11y/useKeyWithClickEvents: stejně jako klik do obrazu u videa */}
                            <img src={artworkUrl} draggable={false} onClick={TogglePlay} className={`rounded-xl w-full object-cover shadow-md z-0 ${audioUrl ? "cursor-pointer" : ""}`} alt="Artwork" />

                            <PlayFlash mediaRef={playerRef} />
                        </div>

                        {error && (
                            <div className="my-2 w-full flex flex-row items-start bg-danger/20 rounded-2xl p-2 gap-2">
                                <p className="text-white text-xs">{error}</p>
                            </div>
                        )}

                        {json.policy === "SNIP" && (
                            <div className="my-2">
                                <div className="w-full flex flex-row items-start bg-white/20 rounded-full p-2 gap-2">
                                    <div className="w-5 h-5"><svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" height="20px" viewBox="0 -960 960 960" width="20px" fill="#e3e3e3"><path d="M111.91-144q-10.91 0-19.13-4.95Q84.57-153.9 80-162q-5-8-4.5-18t5.5-19l368-614q5-9 13.53-13 8.52-4 17.5-4 8.97 0 17.47 4 8.5 4 13.5 13l368 614q5 9 5.5 19t-4.5 18q-5 8-13 13t-18.91 5H111.91ZM175-216h610L480-724 175-216Zm330.5-58.29q10.5-10.29 10.5-25.5t-10.29-25.71q-10.29-10.5-25.5-10.5t-25.71 10.29q-10.5 10.29-10.5 25.5t10.29 25.71q10.29 10.5 25.5 10.5t25.71-10.29Zm0-120.06Q516-404.7 516-420v-120q0-15.3-10.29-25.65Q495.42-576 480.21-576t-25.71 10.35Q444-555.3 444-540v120q0 15.3 10.29 25.65Q464.58-384 479.79-384t25.71-10.35ZM480-470Z" /></svg></div>
                                    <p className="text-default text-xs">This is only a snippet, the creator have blocked this content in a region where the servers are present.</p>
                                </div>
                            </div>
                        )}

                        <div className="mt-2">
                            <h1 className="font-bold text-[20px] leading-6 text-white">{json.title}</h1>
                            <p className="text-white text-xs pt-1">{json.genre ? `${json.genre} ·` : ""} {dayjs(json.display_date).fromNow()}</p>
                            <div className="w-full mt-2 mb-4 text-white bg-black/20 rounded-2xl px-3 py-2">
                                <p className="text-xs whitespace-pre-line line-clamp-6">{PlainText(json.description)}</p>
                                <div className="mt-3 flex flex-row items-center gap-2">
                                    <div className="rounded-lg bg-black/20 backdrop-blur-2xl w-full h-[72px] flex flex-col gap-0 items-center justify-center">
                                        <h1 className="font-bold text-lg m-0 p-0">{json.playback_count}</h1>
                                        <p className="text-sm text-white/60 m-0 p-0">PLAYS</p>
                                    </div>
                                    <div className="rounded-lg bg-black/20 w-full h-[72px] flex flex-col gap-0 items-center justify-center">
                                        <h1 className="font-bold text-lg m-0 p-0">{json.likes_count}</h1>
                                        <p className="text-sm text-white/60 m-0 p-0">LIKES</p>
                                    </div>
                                    <div className="rounded-lg bg-black/20 w-full h-[72px] flex flex-col gap-0 items-center justify-center">
                                        <h1 className="font-bold text-lg m-0 p-0">{json.reposts_count}</h1>
                                        <p className="text-sm text-white/60 m-0 p-0">REPOSTS</p>
                                    </div>
                                </div>
                            </div>
                            <div className="flex flex-row items-center justify-between w-full mt-4">
                                <div className="flex flex-row items-center gap-2">
                                    <Avatar size="lg">
                                        <Avatar.Image src={json.user.avatar_url} />
                                    </Avatar>
                                    <div className="flex flex-col gap-0">
                                        <p className="text-[16px] text-white">{json.user.full_name ? json.user.full_name : json.user.username}</p>
                                        <p className="text-[12px] text-white">{json.user.followers_count} followers · {json.user.track_count} tracks</p>
                                    </div>
                                </div>
                                <Popover isOpen={isQualityOpen} onOpenChange={setIsQualityOpen}>
                                    <Popover.Trigger>
                                        <Button>
                                            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" className="fill-accent-foreground"><path d="M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z" /></svg>
                                            download
                                        </Button>
                                    </Popover.Trigger>
                                    <Popover.Content placement="top">
                                        <Popover.Dialog>
                                            <h1 className="text-[10px]">SELECT A QUALITY TO DOWNLOAD</h1>
                                            {json.media.transcodings.filter(IsDownloadable).map(t => (
                                                <button type="button" key={t.preset} onClick={() => Download(t.preset)} className="block w-full text-left hover:bg-accent/20 cursor-pointer rounded-2xl p-2">
                                                    <p>{PRESET_LABELS[t.preset] ?? t.preset}</p>
                                                </button>
                                            ))}
                                        </Popover.Dialog>
                                    </Popover.Content>
                                </Popover>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
