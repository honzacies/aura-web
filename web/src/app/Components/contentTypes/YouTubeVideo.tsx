"use client";

import { Avatar } from "@heroui/react";
import { DownloadMenu, type HlsStream, QueueVideoDownload, VideoPlayer } from "../HlsMedia";
import { FormatTime } from "../MediaControls";
import { useCoverGradient } from "../useCoverGradient";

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

export interface YouTubeResponse {
    video: YouTubeVideoData;
    stream: HlsStream;
}

/** 1818777098 -> „1.8B" */
const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/**
 * Karta YouTube videa i skladby z YouTube Music (`isMusic`) - stream je stejný,
 * hudba má jen jiný popisek, interpreta bez „- Topic" a odkaz na music.youtube.com.
 */
export default function YouTubeVideo({ json, sig, isMusic = false }: { json: YouTubeResponse; sig: string; isMusic?: boolean }) {
    const { video, stream } = json;
    const thumbnail = BestThumbnail(video);
    const { imgRef, gradientCSS } = useCoverGradient(thumbnail);
    const title = video.title?.trim() || video.id;
    // kanály interpretů na YouTube Music se jmenují „Interpret - Topic"
    const author = (video.author ?? "").replace(/\s*-\s*Topic$/, "").trim();
    const link = isMusic ? `https://music.youtube.com/watch?v=${video.id}` : `https://youtu.be/${video.id}`;

    const meta = [
        typeof video.view_count === "number" ? `${compactNumber.format(video.view_count)} ${isMusic ? "plays" : "views"}` : null,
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
        });
    }

    return (
        <div className="w-full min-h-full pt-8 pb-24 flex flex-row items-center justify-center">
            <div className="relative p-4 rounded-2xl w-xl overflow-hidden shadow-2xl">
                <div className="absolute inset-0 pointer-events-none transition-all duration-700" style={{ background: gradientCSS }}>
                    <img ref={imgRef} src={thumbnail} alt="Color source" className="hidden" />
                </div>

                <div className="relative z-10 flex flex-col gap-4">
                    <div className="flex flex-row items-center gap-2">
                        <svg viewBox="0 0 24 24" className="w-8 h-8 fill-white" xmlns="http://www.w3.org/2000/svg" role="img"><title>YouTube</title><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31.3 31.3 0 0 0 0 12a31.3 31.3 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1c.4-1.9.5-5.8.5-5.8s0-3.9-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z" /></svg>
                        <p className="text-white">{isMusic ? "youtube music" : "youtube"}</p>
                    </div>

                    <div className="relative rounded-xl overflow-hidden aspect-video">
                        <VideoPlayer sig={sig} stream={stream} index={stream.index} thumbnail={thumbnail} title={title} />
                    </div>

                    <div>
                        <h1 className="font-bold text-[20px] leading-6 text-white">{title}</h1>
                        {meta && <p className="text-white text-xs pt-1 tabular-nums">{meta}</p>}

                        {video.short_description && (
                            <div className="w-full mt-2 mb-4 text-white bg-black/20 rounded-2xl px-3 py-2">
                                <p className="text-xs whitespace-pre-line line-clamp-4 break-words">{video.short_description}</p>
                            </div>
                        )}

                        <div className="flex flex-row items-center justify-between w-full mt-4 gap-2">
                            <div className="flex min-w-0 flex-row items-center gap-2">
                                {/* Innertube (IOS, basic info) avatar kanálu nevrací - iniciála */}
                                <Avatar size="lg">
                                    <Avatar.Fallback>{author.slice(0, 1).toUpperCase()}</Avatar.Fallback>
                                </Avatar>
                                {video.channel_id ? (
                                    <a href={isMusic ? `https://music.youtube.com/channel/${video.channel_id}` : `https://www.youtube.com/channel/${video.channel_id}`} target="_blank" rel="noreferrer" className="truncate text-[16px] text-white hover:underline">{author}</a>
                                ) : (
                                    <p className="truncate text-[16px] text-white">{author}</p>
                                )}
                            </div>

                            {stream.qualities.length > 0 && <DownloadMenu stream={stream} onDownload={Download} />}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
