import { FastifyReply, FastifyRequest } from "fastify";
import { ValidateURL } from "./utils/ValidateURL.js";
import { FetchMetadataBasedOffContentType } from "./utils/FetchMetadataBasedOffContentType.js";
import { HasAccessKey, RejectIfUnauthorized } from "./utils/AccessKey.js";
import { UPSTREAM_FAILED } from "./utils/Upstream.js";
import { TakeGlobalDownload } from "./utils/RateLimit.js";
import { ResolveSoundCloudShortlink } from "./sites/SoundCloud/SoundCloudClient.js";
import { SeshManager } from "../index.js";

/** Tvar hlídá JSON schema v index.ts - sem dorazí jen validní tělo. */
interface DownloadRequest {
    mode: "auto" | "video" | "audio",
    url: string,
    accessKey?: string,
}

export default async function HandleDownload(request: FastifyRequest, reply: FastifyReply) {
    const body = request.body as DownloadRequest;

    let url = body.url
    let contentType = ValidateURL(url)
    // Jen typ, ne odkaz - co kdo stahuje, se nesbírá ani do logu.
    console.log(body.mode, contentType)

    // Shortlink nese typ až v cíli přesměrování. Cíl se validuje znovu, ať
    // přesměrování nevede mimo podporované domény ani na další shortlink.
    if (contentType === 'SoundCloudShortlink') {
        const resolved = await ResolveSoundCloudShortlink(url)
        contentType = resolved ? ValidateURL(resolved) : 'unknown'
        if (contentType === 'SoundCloudShortlink') contentType = 'unknown'
        url = resolved ?? url
    }

    if (contentType === 'err.invalid_url_scheme') return reply.code(400).send({ err: 'error.invalid_dl_req', msg: "Server received invalid URL." })
    if (contentType === 'unknown') return reply.code(400).send({ err: 'error.unknown_content', msg: "Server couldn't identify the content." })

    // Kontrola musí proběhnout dřív, než se sáhne na cizí API, ať se nedá
    // zjišťovat ani existence postu.
    const rejected = RejectIfUnauthorized(contentType, request, reply)
    if (rejected) return rejected

    const isMember = HasAccessKey(request)
    // Až po bráně a validaci - neplatné požadavky globální strop nespotřebují
    if (!isMember && !TakeGlobalDownload()) {
        return reply.code(503).header('Retry-After', '60').send({ err: 'error.server_busy', msg: "Server is busy, try again in a minute." })
    }

    const { res, key, err } = await FetchMetadataBasedOffContentType(contentType, url, isMember)

    if (err || !res || !key) {
        // kód chyby ano (bez něj se selhání na serveru nedá dohledat), odkaz ne
        console.log(`${contentType}: extrakce selhala (${err ?? 'error.extraction_failed'})`)
        return reply.code(err === 'err.herohero_post_not_found' ? 404 : UPSTREAM_FAILED).send({
            err: err ?? 'error.extraction_failed',
            msg: "Server couldn't extract the content.",
        })
    }

    // Sig patří té IP, co si ho vyzvedla - jen ona si ho smí vyměnit za nový.
    SeshManager.claim(key, request.ip)

    return reply.code(200).send({
        identifiedContentType: contentType,
        response: res,
        sig: key,
        // Kolik sekund sig vydrží; web si podle toho hlídá výměnu (POST /renew).
        expiresIn: Math.floor((SeshManager.expiresIn(key) ?? 0) / 1000),
    })
}
