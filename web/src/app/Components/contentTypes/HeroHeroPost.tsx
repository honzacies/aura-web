"use client";

import { Avatar } from "@heroui/react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { useMemo, useState } from "react";
import { Ambient, useAmbientMode } from "../Ambient";
import { DownloadMenu, type HlsStream, QueueVideoDownload, VideoPlayer } from "../HlsMedia";
import { useCoverGradient } from "../useCoverGradient";

dayjs.extend(relativeTime);

/** Assety, ke kterým API vrací streamovatelné kvality. */
const VIDEO_TYPES = ["PostGjirafaAsset", "PostPreviewGjirafaAsset", "PostGjirafaLivestreamAsset"];

export interface HeroHeroStream extends HlsStream {
    typename: string;
    width: number | null;
    height: number | null;
    thumbnailUrl: string | null;
}

export interface HeroHeroAsset {
    __typename: string;
    /** YouTube video ID (PostYoutubeAsset). */
    id?: string;
    /** Obrázek / dokument / bunny asset. */
    url?: string;
    name?: string;
    width?: number;
    height?: number;
    duration?: number;
    thumbnailUrl?: string;
    thumbnail?: { url?: string } | null;
}

export interface HeroHeroUser {
    id: string;
    name: string;
    path: string;
    verified?: boolean;
    image?: { url?: string } | null;
    counts?: { supporters?: number } | null;
}

export interface HeroHeroPostData {
    __typename: string;
    id: string;
    title: string | null;
    text: string | null;
    publishedAt: string;
    assets: HeroHeroAsset[];
    user: HeroHeroUser;
    counts?: { comments?: number } | null;
}

export interface HeroHeroResponse {
    post: HeroHeroPostData;
    streams: HeroHeroStream[];
}

function ThumbnailOf(asset: HeroHeroAsset): string {
    return asset.thumbnailUrl ?? asset.thumbnail?.url ?? asset.url ?? "";
}

export default function HeroHeroPost({ json, sig }: { json: HeroHeroResponse; sig: string }) {
    const { post, streams } = json;
    const assets = post.assets ?? [];

    const [activeIndex, setActiveIndex] = useState(0);

    const asset = assets[activeIndex];
    const stream = useMemo(
        () => streams.find(s => s.index === activeIndex) ?? null,
        [streams, activeIndex],
    );
    // O přehratelnosti rozhoduje server: když pro index vrátil stream, jde to,
    // i kdyby byl typ assetu neznámý. A naopak - u video assetu bez metadat se
    // to nevzdáváme, stream si prostě vyžádáme se sig a necháme rozhodnout API.
    const isVideo = Boolean(stream) || Boolean(asset && VIDEO_TYPES.includes(asset.__typename));
    const isYoutube = asset?.__typename === "PostYoutubeAsset";
    const thumbnail = asset ? ThumbnailOf(asset) : "";
    // s ambientem je karta bílá/černá podle tématu - barvu dělá záře (globals.css)
    const isAmbient = useAmbientMode();
    const { imgRef, gradientCSS } = useCoverGradient(thumbnail);

    function Download(quality: string, isAudio: boolean) {
        QueueVideoDownload({
            sig,
            stream,
            quality,
            isAudio,
            name: post.title || post.id,
            tags: { title: post.title ?? undefined, artist: post.user?.name, date: post.publishedAt?.slice(0, 4) },
            source: "herohero",
        });
    }

    return (
        <div className="w-full min-h-full pt-8 pb-24 flex flex-row items-center justify-center">
            <div data-ambient-card={isAmbient || undefined} className="relative p-4 rounded-2xl w-xl shadow-2xl">
                <div className="absolute inset-0 rounded-2xl pointer-events-none transition-all duration-700" style={{ background: isAmbient ? undefined : gradientCSS }}>
                    <img ref={imgRef} src={thumbnail} alt="Color source" className="hidden" />
                </div>

                <div className="relative z-10 flex flex-col gap-4">
                    <div className="flex flex-row items-center justify-between">
                        <div className="flex flex-row items-center gap-2">
                            <svg viewBox="0 0 24 24" className="w-8 h-8 fill-white" xmlns="http://www.w3.org/2000/svg" role="img"><title>HeroHero</title><path d="M12 2 3 7v10l9 5 9-5V7l-9-5Zm0 2.3 6.8 3.8-6.8 3.8L5.2 8.1 12 4.3ZM5 9.9l6 3.4v6.8l-6-3.3V9.9Zm8 10.2v-6.8l6-3.4v6.9l-6 3.3Z" /></svg>
                            <p className="text-white">herohero</p>
                        </div>
                        {assets.length > 1 && (
                            <p className="text-white text-xs">{activeIndex + 1} / {assets.length}</p>
                        )}
                    </div>

                    {/* Scéna s aktivním assetem */}
                    <div className="relative">
                        <Ambient key={activeIndex} image={thumbnail} />
                            <div className="relative rounded-xl overflow-hidden bg-black/40 aspect-video flex items-center justify-center">
                            {isYoutube && asset?.id ? (
                                <iframe
                                    className="w-full h-full"
                                    src={`https://www.youtube.com/embed/${asset.id}`}
                                    title={post.title ?? "YouTube"}
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                    allowFullScreen
                                />
                            ) : isVideo ? (
                                // key: přepnutí v galerii = nový přehrávač, starý stream se odpojí
                                <VideoPlayer key={activeIndex} sig={sig} stream={stream} index={activeIndex} thumbnail={thumbnail} title={post.title ?? "Preview"} />
                            ) : (
                                <>
                                    {thumbnail && <img src={thumbnail} alt={post.title ?? "Preview"} draggable={false} className="w-full h-full object-cover" />}
                                    <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                                        {asset?.url ? (
                                            <a href={asset.url} target="_blank" rel="noreferrer" className="text-white text-xs underline">
                                                {asset.name ?? "Open attachment"}
                                            </a>
                                        ) : (
                                            <p className="text-white/70 text-xs">This asset can't be played ({asset?.__typename})</p>
                                        )}
                                    </div>
                                </>
                            )}

                            {assets.length > 1 && (
                                <>
                                    <button type="button" aria-label="Previous" onClick={() => setActiveIndex((activeIndex - 1 + assets.length) % assets.length)} className="absolute left-2 top-1/2 -translate-y-1/2 z-20 rounded-full bg-black/50 p-1 cursor-pointer hover:bg-black/70">
                                        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-white" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path fillRule="evenodd" clipRule="evenodd" d="M16.203 2.964a3.292 3.292 0 0 1 0 4.655l-4.256 4.256 4.256 4.256a3.292 3.292 0 0 1-4.656 4.655l-6.583-6.583a3.292 3.292 0 0 1 0-4.656l6.583-6.583a3.292 3.292 0 0 1 4.656 0Z" /></svg>
                                    </button>
                                    <button type="button" aria-label="Next" onClick={() => setActiveIndex((activeIndex + 1) % assets.length)} className="absolute right-2 top-1/2 -translate-y-1/2 z-20 rounded-full bg-black/50 p-1 cursor-pointer hover:bg-black/70">
                                        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-white" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path fillRule="evenodd" clipRule="evenodd" d="M7.797 20.786a3.292 3.292 0 0 1 0-4.655l4.256-4.256-4.256-4.256a3.292 3.292 0 1 1 4.656-4.655l6.583 6.583a3.292 3.292 0 0 1 0 4.656l-6.583 6.583a3.292 3.292 0 0 1-4.656 0Z" /></svg>
                                    </button>
                                </>
                            )}
                        </div>
                    </div>

                    {assets.length > 1 && (
                        <div className="flex items-center justify-center gap-1">
                            {assets.map((a, i) => (
                                <button
                                    type="button"
                                    key={`${a.__typename}-${i}`}
                                    aria-label={`Asset ${i + 1}`}
                                    onClick={() => setActiveIndex(i)}
                                    className={`rounded-full h-1.5 w-1.5 transition-all cursor-pointer ${i === activeIndex ? "bg-accent w-4" : "bg-white/40"}`}
                                />
                            ))}
                        </div>
                    )}

                    <div>
                        <h1 className="font-bold text-[20px] leading-6 text-white">{post.title || "Untitled"}</h1>
                        <p className="text-white text-xs pt-1">{dayjs(post.publishedAt).fromNow()}</p>

                        {post.text && (
                            <div className="w-full mt-2 mb-4 text-white bg-black/20 rounded-2xl px-3 py-2">
                                <p className="text-xs whitespace-pre-line line-clamp-6">{post.text}</p>
                            </div>
                        )}

                        <div className="flex flex-row items-center justify-between w-full mt-4">
                            <div className="flex flex-row items-center gap-2">
                                <Avatar size="lg">
                                    <Avatar.Image src={post.user?.image?.url ?? ""} />
                                </Avatar>
                                <div className="flex flex-col gap-0">
                                    <p className="text-[16px] text-white">{post.user?.name}</p>
                                    <p className="text-[12px] text-white">{post.user?.counts?.supporters ?? 0} supporters</p>
                                </div>
                            </div>

                            {stream && stream.qualities.length > 0 && <DownloadMenu stream={stream} onDownload={Download} />}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
