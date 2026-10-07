"use client"
import { createPortal } from "react-dom";
import { Button, CloseButton, FieldError, Form, InputGroup, Spinner, TextField, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { PostDownload, WatchSig } from "./api";
import HeroHeroPost from "./contentTypes/HeroHeroPost";
import SoundCloudTrack from "./contentTypes/SoundCloudTrack";
import SoundCloudPlaylist from "./contentTypes/SoundCloudPlaylist";
import YouTubeVideo from "./contentTypes/YouTubeVideo";

/** Chybové kódy API -> věta pro uživatele. Neznámé kódy spadnou na obecnou hlášku. */
const ERROR_TEXT: Record<string, string> = {
    "error.invalid_dl_req": "That doesn't look like a link.",
    "error.unknown_content": "This site isn't supported yet - see supported sites.",
    "error.invalid_access_key": "HeroHero needs a valid access key - set it in settings.",
    "error.access_key_not_configured": "The server has no access key configured for HeroHero.",
    "error.rate_limited": "Too many requests - try again in a minute.",
    "error.server_busy": "aura is busy right now - try again in a minute (an access key skips the queue).",
    "err.herohero_post_not_found": "This HeroHero post doesn't exist.",
    "err.soundcloud_invalid_content_url": "This SoundCloud link doesn't exist or is private.",
    "err.soundcloud_broken_instance": "Couldn't get a SoundCloud client_id - SoundCloud is down or changed its site.",
    "err.soundcloud_unauthorized": "SoundCloud is refusing requests even with a fresh client_id - most likely an outage on their side. Try again later.",
    "err.soundcloud_unavailable": "SoundCloud isn't responding - most likely an outage on their side. Try again later.",
    "err.youtube_invalid_url": "That doesn't look like a YouTube video link.",
    "err.youtube_unavailable": "This YouTube video is unavailable.",
    "err.youtube_private": "This YouTube video is private.",
    "err.youtube_age_restricted": "This video is age-restricted - YouTube won't give it out without a login.",
    "err.youtube_region_locked": "This video isn't available in the server's country.",
    "err.youtube_live": "Live streams aren't supported yet.",
    "err.youtube_bot_check": "YouTube thinks the server is a bot - try again later.",
    "err.youtube_rate_limited": "YouTube is rate-limiting the server - try again later.",
    "err.youtube_no_streams": "YouTube didn't give out a downloadable stream for this video (it needs a PO token aura doesn't have yet).",
    "err.youtube_stream_unavailable": "That YouTube link expired. Paste the video in again.",
    "err.youtube_invalid_quality": "That quality isn't available for this video.",
    "err.youtube_api_error": "YouTube's API didn't respond as expected - try again.",
};

export default function CenterDownload() {
    const [url, setUrl] = useState("");
    const [mode, setMode] = useState("auto");
    const [isPending, setIsPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Portal, ne createRoot: ten by při každém send založil další root
    // a obsah by neviděl providery (téma, HeroUI).
    const [content, setContent] = useState<ReactNode>(null);

    // Esc zavírá kartu stejně jako křížek
    useEffect(() => {
        if (!content) return;
        const OnKey = (e: KeyboardEvent) => { if (e.key === "Escape") setContent(null); };
        window.addEventListener("keydown", OnKey);
        return () => window.removeEventListener("keydown", OnKey);
    }, [content]);

    async function OnSubmit(e: FormEvent) {
        e.preventDefault();
        if (!url.trim()) { setError("Paste a link first."); return; }

        setIsPending(true);
        setError(null);

        try {
            const { ok, json } = await PostDownload(url.trim(), mode);

            if (!ok || !json) {
                console.error("Download selhal", json);
                setError(ERROR_TEXT[json?.err] ?? "Couldn't load this content.");
                return;
            }

            // Sig platí hodinu; hlídání ho chvíli před koncem vymění za nový.

            WatchSig(json.sig, json.expiresIn);

            // Každý obsah dostane vlastní komponentu; sig se předává dál,
            // protože bez něj /stream nic nevydá.
            if (json.identifiedContentType === "SoundCloudTrack") {
                setContent(<SoundCloudTrack key={json.sig} json={json.response} sig={json.sig} />);
            } else if (json.identifiedContentType === "SoundCloudPlaylist") {
                setContent(<SoundCloudPlaylist key={json.sig} json={json.response} />);
            } else if (json.identifiedContentType === "HeroHeroPost") {
                setContent(<HeroHeroPost key={json.sig} json={json.response} sig={json.sig} />);
            } else if (json.identifiedContentType === "YouTubeVideo" || json.identifiedContentType === "YouTubeMusic") {
                setContent(<YouTubeVideo key={json.sig} json={json.response} sig={json.sig} isMusic={json.identifiedContentType === "YouTubeMusic"} />);
            } else {
                setError("aura can't show this type of content yet.");
            }
        } catch (err) {
            console.error("API neodpovídá", err);
            setError("The aura server isn't responding. Is the API running?");
        } finally {
            setIsPending(false);
        }
    }

    async function Paste() {
        try {
            setUrl((await navigator.clipboard.readText()).trim());
            setError(null);
        } catch {
            setError("Clipboard access was blocked - paste the link manually (Ctrl+V).");
        }
    }

    return (
        <>
            {content && createPortal(
                <div className="fixed inset-0 z-40 overflow-y-auto bg-black/50 backdrop-blur-xs">
                    <CloseButton aria-label="Close" className="fixed top-4 right-4 z-10" onPress={() => setContent(null)} />
                    {content}
                </div>,
                document.body,
            )}
            <div className="flex flex-row items-start">
                <h1 className="font-semibold tracking-tighter text-6xl">aura</h1>
                <p>v1.0.0</p>
            </div>
            <Form onSubmit={OnSubmit} className="w-full max-w-[600px]">
                <TextField name="link" className="w-full" isInvalid={Boolean(error)}>
                    <InputGroup className="rounded-full">
                        <InputGroup.Prefix>
                            <svg xmlns="http://www.w3.org/2000/svg" height="16px" viewBox="0 -960 960 960" width="16px" aria-hidden="true" className="fill-current text-muted"><path d="M784-120 532-372q-30 24-69 38t-83 14q-109 0-184.5-75.5T120-580q0-109 75.5-184.5T380-840q109 0 184.5 75.5T640-580q0 44-14 83t-38 69l252 252-56 56ZM380-400q75 0 127.5-52.5T560-580q0-75-52.5-127.5T380-760q-75 0-127.5 52.5T200-580q0 75 52.5 127.5T380-400Z" /></svg>
                        </InputGroup.Prefix>
                        <InputGroup.Input
                            value={url}
                            onChange={(e) => { setUrl(e.currentTarget.value); setError(null); }}
                            // Implicitní odeslání Enterem „klikne" na submit tlačítko a react-aria
                            // Button takový virtuální klik zahodí - proto ručně.
                            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
                            className="w-full"
                            inputMode="url"
                            autoComplete="off"
                            aria-label="Link to content"
                            placeholder="paste in the link..."
                        />
                        <InputGroup.Suffix className="pr-0">
                            <Button type="submit" isPending={isPending} size="sm" className="h-[36px]">
                                {isPending ? <Spinner color="current" size="sm" /> : null}
                                send
                            </Button>
                        </InputGroup.Suffix>
                    </InputGroup>
                    <FieldError className="px-3">{error}</FieldError>
                </TextField>
            </Form>
            <div className="flex flex-row flex-wrap items-center justify-between gap-2 w-full max-w-[600px]">
                <div className="flex flex-row items-center gap-1">
                    <ToggleButtonGroup disallowEmptySelection={true} defaultSelectedKeys={['auto']} selectionMode="single">
                        <ToggleButton aria-label="auto" id="auto" onPress={() => { setMode("auto") }}>
                            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" className="fill-accent"><path d="M331-651 211-771l57-57 120 120-57 57Zm149-95v-170h80v170h-80Zm291 535L651-331l57-57 120 120-57 57Zm-63-440-57-57 120-120 57 57-120 120Zm38 171v-80h170v80H746ZM205-92 92-205q-12-12-12-28t12-28l363-364q35-35 85-35t85 35q35 35 35 85t-35 85L261-92q-12 12-28 12t-28-12Zm279-335-14.5-14-14.5-14-14-14-14-14 28 28 29 28ZM233-176l251-251-57-56-250 250 56 57Z" /></svg>
                            auto
                        </ToggleButton>
                        <ToggleButton aria-label="video" id="video" onPress={() => { setMode("video") }}>
                            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" className="fill-accent"><path d="m160-800 80 160h120l-80-160h80l80 160h120l-80-160h80l80 160h120l-80-160h120q33 0 56.5 23.5T880-720v480q0 33-23.5 56.5T800-160H160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800Zm0 240v320h640v-320H160Zm0 0v320-320Z" /></svg>
                            video
                        </ToggleButton>
                        <ToggleButton aria-label="audio" id="audio" onPress={() => { setMode("audio") }}>
                            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" className="fill-accent"><path d="M430-200q38 0 64-26t26-64v-150h120v-80H480v155q-11-8-23.5-11.5T430-380q-38 0-64 26t-26 64q0 38 26 64t64 26ZM240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520ZM240-800v200-200 640-640Z" /></svg>
                            audio
                        </ToggleButton>
                    </ToggleButtonGroup>
                </div>
                <Button variant="tertiary" onPress={() => void Paste()}>
                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" className="fill-accent"><path d="M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h167q11-35 43-57.5t70-22.5q40 0 71.5 22.5T594-840h166q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560h-80v120H280v-120h-80v560Zm308.5-571.5Q520-783 520-800t-11.5-28.5Q497-840 480-840t-28.5 11.5Q440-817 440-800t11.5 28.5Q463-760 480-760t28.5-11.5Z" /></svg>
                    paste
                </Button>
            </div>
        </>
    )
}
