"use client";

import { Avatar } from "@heroui/react";
import { Fragment, useState } from "react";
import { Ambient, useAmbientMode } from "../Ambient";
import { DownloadMenu, type HlsStream, QueueVideoDownload, VideoPlayer } from "../HlsMedia";
import { FormatTime } from "../MediaControls";
import { useCoverGradient } from "../useCoverGradient";
import { YouTubeMusicPlayer } from "./YouTubeMusicPlayer";

/**
 * `basic_info` tak, jak ho vrací YouTube (youtubei.js) - API ho neupravuje.
 * Tady jsou jen pole, která karta čte; posílá se toho víc (keywords, category…).
 */
export interface YouTubeVideoData {
    id: string;
    title?: string;
    author?: string;
    channel_id?: string;
    duration?: number;
    view_count?: number;
    short_description?: string;
    thumbnail?: { url: string; width: number; height: number }[];
}

/** Největší náhled; maxresdefault existuje jen u části videí, proto ne natvrdo. */
function BestThumbnail(video: YouTubeVideoData): string {
    const best = [...(video.thumbnail ?? [])].sort((a, b) => b.width - a.width)[0];
    return best?.url ?? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`;
}

/** Ze stránky videa (`/next`) - co YouTube ukazuje a player nevrací. `null` = nepovedlo se. */
export interface YouTubeWatchPage {
    title: string | null;
    published: string | null;
    relativeDate: string | null;
    likeCount: string | null;
    channel: { name: string | null; avatar: string | null; subscribers: string | null; verified: boolean };
}

export interface YouTubeResponse {
    video: YouTubeVideoData;
    page?: YouTubeWatchPage | null;
    stream: HlsStream;
}

/** Odkazy v popisu klikatelné jako na YouTube; jen http(s), nic jiného se z textu nedělá. */
function Linkify({ text }: { text: string }) {
    // biome-ignore-start lint/suspicious/noArrayIndexKey: kusy jednoho textu, pořadí se nemění
    return text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
        i % 2 === 1
            ? <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="underline break-all">{part}</a>
            : <Fragment key={i}>{part}</Fragment>,
    );
    // biome-ignore-end lint/suspicious/noArrayIndexKey: viz výš
}

/** 1818777098 -> „1.8B" */
const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/**
 * Karta YouTube videa i skladby z YouTube Music (`isMusic`). U hudby místo videa
 * obal a zvukový přehrávač s volbou kvality zvuku (YouTubeMusicPlayer), v menu
 * stažení zvuk nahoře; music video jde stáhnout pořád, jen je až pod zvukem.
 */
export default function YouTubeVideo({ json, sig, isMusic = false }: { json: YouTubeResponse; sig: string; isMusic?: boolean }) {
    const { video, page, stream } = json;
    const [descriptionOpen, setDescriptionOpen] = useState(false);
    const thumbnail = BestThumbnail(video);
    // Poměr stran z nejlepšího formátu (4:3, 1:1, shorts 9:16…); bez rozměrů 16:9.
    // Šířka je omezená výškou okna, ať se vysoké video vejde celé.
    const ratio = stream.qualities[0]?.aspect || 16 / 9;
    // s ambientem je karta bílá/černá podle tématu - barvu dělá záře (globals.css)
    const isAmbient = useAmbientMode();
    const { imgRef, gradientCSS } = useCoverGradient(thumbnail);
    // stránka videa má přednost - YouTube A/B testuje názvy a player může vrátit jiný
    const title = page?.title || video.title?.trim() || video.id;
    // kanály interpretů na YouTube Music se jmenují „Interpret - Topic"
    const author = (page?.channel.name ?? video.author ?? "").replace(/\s*-\s*Topic$/, "").trim();
    const link = isMusic ? `https://music.youtube.com/watch?v=${video.id}` : `https://youtu.be/${video.id}`;

    const meta = [
        typeof video.view_count === "number" ? `${compactNumber.format(video.view_count)} ${isMusic ? "plays" : "views"}` : null,
        page?.relativeDate ?? null,
        page?.likeCount ? `${page.likeCount} likes` : null,
        video.duration ? FormatTime(video.duration) : null,
    ].filter(Boolean).join(" · ");

    function Download(quality: string, isAudio: boolean) {
        QueueVideoDownload({
            sig,
            stream,
            quality,
            isAudio,
            name: isMusic && author ? `${author} - ${title}` : title,
            tags: { title, artist: author, comment: link },
            source: "youtube",
            cover: thumbnail,
        });
    }

    return (
        <div className="w-full min-h-full pt-8 pb-24 flex flex-row items-center justify-center">
            <div data-ambient-card={isAmbient || undefined} className="relative p-4 rounded-2xl w-xl shadow-2xl">
                <div className="absolute inset-0 rounded-2xl pointer-events-none transition-all duration-700" style={{ background: isAmbient ? undefined : gradientCSS }}>
                    <img ref={imgRef} src={thumbnail} alt="Color source" className="hidden" />
                </div>

                <div className="relative z-10 flex flex-col gap-4">
                    <div className="flex flex-row items-center gap-2">
                        <svg viewBox="0 0 24 24" className="w-8 h-8 fill-white" xmlns="http://www.w3.org/2000/svg" role="img"><title>YouTube</title><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31.3 31.3 0 0 0 0 12a31.3 31.3 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1c.4-1.9.5-5.8.5-5.8s0-3.9-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z" /></svg>
                        <p className="text-white">{isMusic ? "youtube music" : "youtube"}</p>
                    </div>

                    {isMusic && stream.audioQualities?.length ? (
                        <YouTubeMusicPlayer sig={sig} stream={stream} cover={thumbnail} title={title} />
                    ) : (
                        <div className="relative mx-auto" style={{ aspectRatio: ratio, width: `min(100%, calc(70vh * ${ratio}))` }}>
                            <Ambient image={thumbnail} />
                            <div className="h-full w-full rounded-xl overflow-hidden">
                                <VideoPlayer sig={sig} stream={stream} index={stream.index} thumbnail={thumbnail} title={title} />
                            </div>
                        </div>
                    )}

                    <div>
                        <h1 className="font-bold text-[20px] leading-6 text-white">{title}</h1>
                        {meta && <p className="text-white text-xs pt-1 tabular-nums" title={page?.published ?? undefined}>{meta}</p>}

                        {video.short_description && (
                            <div className="w-full mt-2 mb-4 text-white bg-black/20 rounded-2xl px-3 py-2">
                                <p className={`text-xs whitespace-pre-line break-words ${descriptionOpen ? "" : "line-clamp-4"}`}>
                                    <Linkify text={video.short_description} />
                                </p>
                                <button type="button" onClick={() => setDescriptionOpen(open => !open)} className="mt-1 text-xs font-semibold hover:underline">
                                    {descriptionOpen ? "less" : "more"}
                                </button>
                            </div>
                        )}

                        <div className="flex flex-row items-center justify-between w-full mt-4 gap-2">
                            <div className="flex min-w-0 flex-row items-center gap-2">
                                <Avatar size="lg">
                                    {page?.channel.avatar && <Avatar.Image src={page.channel.avatar} />}
                                    <Avatar.Fallback>{author.slice(0, 1).toUpperCase()}</Avatar.Fallback>
                                </Avatar>
                                <div className="flex min-w-0 flex-col">
                                    <div className="flex min-w-0 flex-row items-center gap-1">
                                        {video.channel_id ? (
                                            <a href={isMusic ? `https://music.youtube.com/channel/${video.channel_id}` : `https://www.youtube.com/channel/${video.channel_id}`} target="_blank" rel="noreferrer" className="truncate text-[16px] text-white hover:underline">{author}</a>
                                        ) : (
                                            <p className="truncate text-[16px] text-white">{author}</p>
                                        )}
                                        {page?.channel.verified && (
                                            <svg viewBox="0 0 24 24" className="size-4 shrink-0 fill-white/80" role="img"><title>Verified</title><path d="M12 2.2 14.6 4l3.1-.2.9 3 2.6 1.8-1 3 1 2.9-2.6 1.8-.9 3-3.1-.1L12 21l-2.6-1.8-3.1.1-.9-3L2.8 14.5l1-2.9-1-3 2.6-1.8.9-3 3.1.2L12 2.2Zm-1.2 13.3 5.6-5.6-1.4-1.4-4.2 4.2-2-2-1.4 1.4 3.4 3.4Z" /></svg>
                                        )}
                                    </div>
                                    {page?.channel.subscribers && <p className="truncate text-xs text-white/70">{page.channel.subscribers}</p>}
                                </div>
                            </div>

                            {(stream.qualities.length > 0 || Boolean(stream.audioQualities?.length)) && <DownloadMenu stream={stream} onDownload={Download} audioFirst={isMusic} />}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
