import { FastifyReply, FastifyRequest } from "fastify";
import { SeshManager } from "../index.js";
import { SoundCloudTrackPipe } from "./sites/SoundCloud/Extractors/SoundCloudTrack.js";
import { HeroHeroPostPipe } from "./sites/HeroHero/Extractors/HeroHeroPost.js";
import { YouTubeVideoPipe } from "./sites/YouTube/Extractors/YouTubeVideo.js";
import { HasAccessKey, RejectIfUnauthorized } from "./utils/AccessKey.js";
import { AcquireStreamSlot } from "./utils/RateLimit.js";

/** Tvar hlídá JSON schema v index.ts - sem dorazí jen validní tělo. */
interface StreamRequest {
    mode: "auto" | "video" | "audio",
    quality?: string,
    /** Který asset postu streamovat (HeroHero galerie má víc videí). */
    index?: number,
    key: string;
}

export default async function HandleConfirmDownload(request: FastifyRequest, reply: FastifyReply) {
    const body = request.body as StreamRequest;
    // sig se do logu nepíše - kdo ho má, 5 minut stahuje za nás
    console.log(body.mode, body.quality ?? "auto")

    const Sesh = SeshManager.getSession(body.key)
    if (!Sesh) return reply.code(404).send({ err: 'error.invalid_sig' })

    const rejected = RejectIfUnauthorized(Sesh.content, request, reply)
    if (rejected) return rejected

    if (!AcquireStreamSlot(request, reply, HasAccessKey(request))) {
        return reply.code(429).header('Retry-After', '5').send({ err: 'error.rate_limited', msg: "Too many parallel streams." })
    }

    // Piping se MUSÍ awaitnout. Bez toho se tenhle handler resolvne s `undefined`
    // dřív, než pipe stihne zavolat reply.hijack(), Fastify odpověď rovnou uzavře
    // prázdným tělem a klientovi nedorazí ani bajt (viz lib/wrap-thenable.js).
    if (Sesh.content === "SoundCloudTrack") {
        return await SoundCloudTrackPipe(Sesh, body.quality || "auto", reply)
    }

    if (Sesh.content === "HeroHeroPost") {
        return await HeroHeroPostPipe(Sesh, {
            mode: body.mode,
            key: body.key,
            isMember: HasAccessKey(request),
            quality: body.quality || "auto",
            index: body.index,
        }, reply)
    }

    // hudba se streamuje úplně stejně jako video (stejné ID, stejné formáty)
    if (Sesh.content === "YouTubeVideo" || Sesh.content === "YouTubeMusic") {
        return await YouTubeVideoPipe(Sesh, {
            mode: body.mode,
            key: body.key,
            isMember: HasAccessKey(request),
            quality: body.quality || "auto",
            index: body.index,
        }, reply)
    }

    return reply.code(400).send({ err: 'error.unsupported_content', msg: "This content type can't be streamed yet." })
}
