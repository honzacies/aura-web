"use client";

import { Avatar, Button } from "@heroui/react";
import dayjs from "dayjs";
import { Ambient, useAmbientMode } from "../Ambient";
import { MaterialIcon } from "../PlayerIcons";
import { useCoverGradient } from "../useCoverGradient";
import { ArtworkUrl, BestPreset, DownloadSoundCloudTrack, ResolveTrack } from "./SoundCloudDownload";
import type { SoundCloudTrack, SoundCloudUser } from "./SoundCloudTrack";

export interface SoundCloudPlaylist {
    id: number;
    kind: "playlist";
    title: string;
    description: string | null;
    artwork_url: string | null;
    permalink_url: string;
    duration: number;
    track_count: number;
    set_type: "album" | "ep" | "single" | "compilation" | "" | null;
    display_date: string | null;
    created_at: string;
    user: SoundCloudUser;
    tracks: SoundCloudTrack[];
}

/** 3725 s -> 1:02:05, 245 s -> 4:05 */
function FormatDuration(ms: number): string {
    const total = Math.round(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * Karta playlistu (setu, alba, EP): seznam skladeb a stažení po jedné i celého
 * playlistu. Celý playlist jde do fronty najednou, ale stahuje se po jedné —
 * každá skladba si sig vyžádá až na řadě (platí 5 min) a nepřetíží se rate limit.
 */
export default function SoundCloudPlaylist({ json }: { json: SoundCloudPlaylist }) {
    const tracks = json.tracks.filter((t) => t?.title);
    const artworkUrl = json.artwork_url ? ArtworkUrl({ artwork_url: json.artwork_url }) : tracks[0] ? ArtworkUrl(tracks[0]) : "";
    // s ambientem je karta bílá/černá podle tématu - barvu dělá záře (globals.css)
    const isAmbient = useAmbientMode();
    const { imgRef, gradientCSS } = useCoverGradient(artworkUrl);
    const downloadable = tracks.filter((t) => BestPreset(t));
    const kind = json.set_type ? json.set_type : "playlist";

    function DownloadOne(track: SoundCloudTrack, after?: Promise<unknown>) {
        return DownloadSoundCloudTrack(track, "best", () => ResolveTrack(track.permalink_url), after);
    }

    function DownloadAll() {
        let previous: Promise<unknown> = Promise.resolve();
        for (const track of downloadable) previous = DownloadOne(track, previous);
    }

    return (
        <div className="w-full min-h-full pt-8 pb-24 flex flex-row items-center justify-center">
            <div data-ambient-card={isAmbient || undefined} className="relative p-4 rounded-2xl w-lg shadow-2xl">
                <div className="absolute inset-0 rounded-2xl pointer-events-none transition-all duration-700" style={{ background: isAmbient ? undefined : gradientCSS }}>
                    <img ref={imgRef} src={artworkUrl} alt="Color source" className="hidden" />
                </div>

                <div className="relative z-10 flex flex-col gap-4">
                    <div className="flex flex-row items-center gap-2">
                        <svg role="img" className="w-10 h-10 fill-white" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>SoundCloud</title><path d="M23.999 14.165c-.052 1.796-1.612 3.169-3.4 3.169h-8.18a.68.68 0 0 1-.675-.683V7.862a.747.747 0 0 1 .452-.724s.75-.513 2.333-.513a5.364 5.364 0 0 1 2.763.755 5.433 5.433 0 0 1 2.57 3.54c.282-.08.574-.121.868-.12.884 0 1.73.358 2.347.992s.948 1.49.922 2.373ZM10.721 8.421c.247 2.98.427 5.697 0 8.672a.264.264 0 0 1-.53 0c-.395-2.946-.22-5.718 0-8.672a.264.264 0 0 1 .53 0ZM9.072 9.448c.285 2.659.37 4.986-.006 7.655a.277.277 0 0 1-.55 0c-.331-2.63-.256-5.02 0-7.655a.277.277 0 0 1 .556 0Zm-1.663-.257c.27 2.726.39 5.171 0 7.904a.266.266 0 0 1-.532 0c-.38-2.69-.257-5.21 0-7.904a.266.266 0 0 1 .532 0Zm-1.647.77a26.108 26.108 0 0 1-.008 7.147.272.272 0 0 1-.542 0 27.955 27.955 0 0 1 0-7.147.275.275 0 0 1 .55 0Zm-1.67 1.769c.421 1.865.228 3.5-.029 5.388a.257.257 0 0 1-.514 0c-.21-1.858-.398-3.549 0-5.389a.272.272 0 0 1 .543 0Zm-1.655-.273c.388 1.897.26 3.508-.01 5.412-.026.28-.514.283-.54 0-.244-1.878-.347-3.54-.01-5.412a.283.283 0 0 1 .56 0Zm-1.668.911c.4 1.268.257 2.292-.026 3.572a.257.257 0 0 1-.514 0c-.241-1.262-.354-2.312-.023-3.572a.283.283 0 0 1 .563 0Z" /></svg>
                        <p className="text-white">{kind}</p>
                    </div>

                    <div className="flex flex-row gap-4">
                        {artworkUrl ? (
                            <div className="relative size-32 shrink-0">
                                <Ambient image={artworkUrl} />
                                <img src={artworkUrl} draggable={false} alt="Artwork" className="size-32 rounded-xl object-cover shadow-md" />
                            </div>
                        ) : null}
                        <div className="flex min-w-0 flex-col justify-end gap-1">
                            <h1 className="font-bold text-[20px] leading-6 text-white line-clamp-2">{json.title}</h1>
                            <p className="text-white text-xs">
                                {tracks.length} tracks · {FormatDuration(json.duration)}
                                {json.display_date || json.created_at ? ` · ${dayjs(json.display_date || json.created_at).fromNow()}` : ""}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-row items-center justify-between w-full">
                        <div className="flex min-w-0 flex-row items-center gap-2">
                            <Avatar size="lg">
                                <Avatar.Image src={json.user.avatar_url} />
                            </Avatar>
                            <div className="flex min-w-0 flex-col gap-0">
                                <p className="truncate text-[16px] text-white">{json.user.full_name || json.user.username}</p>
                                <p className="text-[12px] text-white">{json.user.followers_count} followers · {json.user.track_count} tracks</p>
                            </div>
                        </div>
                        <Button onPress={DownloadAll} isDisabled={!downloadable.length} className="shrink-0">
                            <MaterialIcon name="download" className="size-6" />
                            download all
                        </Button>
                    </div>

                    {/* Seznam skladeb — scroll uvnitř karty, ať karta nevyroste přes obrazovku. */}
                    <ol className="max-h-[420px] overflow-y-auto rounded-2xl bg-black/20 p-1 text-white">
                        {tracks.map((track, i) => {
                            const cover = ArtworkUrl(track, "t67x67");
                            const canDownload = Boolean(BestPreset(track));
                            return (
                                <li key={track.id} className="group flex flex-row items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-white/10">
                                    <span className="w-5 shrink-0 text-right text-xs tabular-nums text-white/60">{i + 1}</span>
                                    {cover ? <img src={cover} alt="" className="size-9 shrink-0 rounded-md object-cover" /> : <span className="size-9 shrink-0 rounded-md bg-white/10" />}
                                    <div className="flex min-w-0 flex-1 flex-col">
                                        <p className="truncate text-sm">{track.title}</p>
                                        <p className="truncate text-xs text-white/60">{track.publisher_metadata?.artist || track.user?.username}</p>
                                    </div>
                                    <span className="shrink-0 text-xs tabular-nums text-white/60">{FormatDuration(track.duration)}</span>
                                    <Button
                                        isIconOnly
                                        variant="ghost"
                                        size="sm"
                                        aria-label={canDownload ? `Download ${track.title}` : `${track.title} can't be downloaded`}
                                        isDisabled={!canDownload}
                                        onPress={() => void DownloadOne(track)}
                                        className="shrink-0 text-white hover:bg-white/10"
                                    >
                                        <MaterialIcon name="download" className="size-5" />
                                    </Button>
                                </li>
                            );
                        })}
                    </ol>
                    {tracks.length < json.track_count ? (
                        <p className="text-xs text-white/60">{json.track_count - tracks.length} tracks aren't available (removed or private).</p>
                    ) : null}
                </div>
            </div>
        </div>
    );
}
