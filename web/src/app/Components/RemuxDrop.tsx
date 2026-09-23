"use client";

import { type DragEvent, useState } from "react";
import { RunQueued } from "./DownloadQueue";
import { RemuxFile, SaveBlob } from "./Ffmpeg";

// ponytail: audio vs. video podle přípony/MIME, ne podle obsahu souboru.
// Když by to nestačilo (např. .mp4 jen se zvukem), zjistit přes ffprobe.
const AUDIO_EXTENSIONS = ["mp3", "m4a", "aac", "flac", "wav", "opus", "ogg", "alac"];

/** ffmpeg.wasm drží soubor celý v paměti; nad ~2 GB mu dojde WebAssembly heap. */
const MAX_BYTES = 2 * 1024 * 1024 * 1024;

function SplitName(name: string): { base: string; ext: string } {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? { base: name.slice(0, dot), ext: name.slice(dot + 1).toLowerCase() } : { base: name, ext: "bin" };
}

/** Každý soubor jde do fronty zvlášť - průběh a výsledek ukazuje Queue. */
function Remux(file: File) {
    const { base, ext } = SplitName(file.name);
    const isAudioOnly = file.type.startsWith("audio/") || AUDIO_EXTENSIONS.includes(ext);
    const outExt = isAudioOnly ? "m4a" : "mp4";
    // stejná přípona -> "-remux", ať se výsledek nepere s originálem v Downloads
    const outName = ext === outExt ? `${base}-remux.${outExt}` : `${base}.${outExt}`;

    void RunQueued(file.name, "remux", [], async ({ report }) => {
        if (file.size > MAX_BYTES) throw new Error("File is too big for in-browser remux (max 2 GB).");

        report({ bytes: file.size });
        const data = new Uint8Array(await file.arrayBuffer());

        report({ phase: "remuxing", ratio: 0 });
        const blob = await RemuxFile({ data, ext }, isAudioOnly, ratio => report({ ratio }));

        report({ phase: "saving", bytes: blob.size });
        SaveBlob(blob, outName);
    });
}

export default function RemuxDrop() {
    const [isDragging, setIsDragging] = useState(false);

    function OnDrop(e: DragEvent) {
        e.preventDefault();
        setIsDragging(false);
        for (const file of e.dataTransfer.files) Remux(file);
    }

    return (
        <>
            <div className="flex flex-row items-start">
                <h1 className="bg-gradient-to-br bg-clip-text font-semibold tracking-tighter from-[#515ba9] to-[#7e51a9] text-6xl">remux</h1>
            </div>
            <label
                onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={OnDrop}
                className={`flex w-full cursor-pointer flex-col [&>*]:pointer-events-none items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-10 text-center transition-colors focus-within:border-focus has-focus-visible:outline-2 has-focus-visible:outline-focus ${isDragging ? "border-accent bg-accent/10" : "border-border hover:bg-surface-secondary"}`}
            >
                <svg xmlns="http://www.w3.org/2000/svg" height="40px" viewBox="0 -960 960 960" width="40px" aria-hidden="true" className="fill-accent"><path d="M440-320v-326L336-542l-56-58 200-200 200 200-56 58-104-104v326h-80ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z" /></svg>
                <p className="text-sm text-foreground">{isDragging ? "drop to remux" : "drop a file here or click to pick"}</p>
                <p className="text-xs text-muted">video → mp4, audio → m4a · no re-encoding, everything stays in your browser</p>
                <input
                    type="file"
                    multiple
                    accept="video/*,audio/*,.mkv,.ts,.flv"
                    className="sr-only"
                    onChange={e => {
                        for (const file of e.currentTarget.files ?? []) Remux(file);
                        // stejný soubor půjde vybrat znovu
                        e.currentTarget.value = "";
                    }}
                />
            </label>
        </>
    );
}
