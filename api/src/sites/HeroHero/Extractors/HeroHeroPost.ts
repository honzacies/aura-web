import { FastifyReply } from "fastify";
import { HeroHero, IsHeroHeroError } from "../HeroHeroClient.js";
import { HeroHeroCli, SeshManager } from "../../../../index.js";
import { GenerateSessionKey } from "../../../utils/SessionManager.js";
import { type HlsPipeParams, LoadHlsStream, PipeSessionStream, type PublicStreamParts, type SessionStream } from "../../../utils/HLSStreams.js";

/** Typy assetů, ze kterých umíme dostat HLS stream. */
const GJIRAFA_ASSET_TYPES = ["PostGjirafaAsset", "PostPreviewGjirafaAsset", "PostGjirafaLivestreamAsset"];

/**
 * Pole, ze kterých jde odvodit stream (viz HeroHero.transformAssetUrlToHls).
 * Ven z API nesmí - kdo je má, obejde sig i invite bránu.
 */
const STREAM_SOURCE_FIELDS = [
    "previewAnimatedUrl",
    "previewStaticUrl",
    "previewStripUrl",
    "videoStreamUrl",
    "audioStreamUrl",
    "audioStaticUrl",
    "playbackUrl",
    "keyId",
];

export interface HeroHeroPublicStream extends PublicStreamParts {
    /** Klient ho posílá do /stream jako `index`. */
    index: number;
    typename: string;
    duration: number | null;
    width: number | null;
    height: number | null;
    thumbnailUrl: string | null;
}

/**
 * Z GraphQL odpovědi vyhází všechno, z čeho jde stream odvodit. Thumbnaily
 * zůstávají - frontend z nich renderuje náhledy a samy o sobě ke streamu nevedou.
 */
function SanitizePost(post: any): any {
    const clone = structuredClone(post);
    if (!Array.isArray(clone?.assets)) return clone;

    for (const asset of clone.assets) {
        if (!asset || typeof asset !== "object") continue;
        for (const field of STREAM_SOURCE_FIELDS) delete asset[field];
    }

    return clone;
}

/**
 * Stáhne metadata postu a ke každému video assetu rozbalí master playlist na
 * konkrétní kvality. Klient dostane jen popisky kvalit + sig; konkrétní URL
 * zůstávají v session a vytáhne si je až /stream.
 */
export default async function HeroHeroPostExtractor(
    url: string,
): Promise<{ res: object | null; key: string | null; err?: string }> {
    const postId = HeroHero.ExtractPostId(url);
    if (!postId) return { res: null, key: null, err: "err.herohero_invalid_post_url" };

    const post = await HeroHeroCli.getPost(postId);
    if (IsHeroHeroError(post)) return { res: null, key: null, err: `err.${post}` };

    const assets: any[] = Array.isArray(post.assets) ? post.assets : [];
    const publicStreams: HeroHeroPublicStream[] = [];
    const sessionStreams: SessionStream[] = [];

    for (let index = 0; index < assets.length; index++) {
        const asset = assets[index];
        if (!asset || !GJIRAFA_ASSET_TYPES.includes(asset.__typename)) continue;

        // previewAnimatedUrl jako první - právě ten je dostupný i bez předplatného
        // a jeho podpisový token platí i pro plný stream (viz transformAssetUrlToHls).
        const sourceUrl: string | undefined =
            asset.previewAnimatedUrl ?? asset.previewStaticUrl ?? asset.videoStreamUrl ?? asset.playbackUrl;
        if (!sourceUrl) continue;

        const masterUrl = await HeroHeroCli.transformAssetUrlToHls(sourceUrl);
        if (IsHeroHeroError(masterUrl)) {
            console.error(`HeroHero: asset ${index} nejde přeložit na HLS (${masterUrl})`);
            continue;
        }

        const loaded = await LoadHlsStream(masterUrl, index);
        if (!loaded) {
            console.error(`HeroHero: master playlist nedostupný pro asset ${index}`);
            continue;
        }

        publicStreams.push({
            index,
            typename: asset.__typename,
            duration: asset.duration ?? null,
            width: asset.width ?? null,
            height: asset.height ?? null,
            thumbnailUrl: asset.thumbnailUrl ?? asset.thumbnail?.url ?? null,
            ...loaded.public,
        });

        sessionStreams.push(loaded.session);
    }

    // Post nemusí mít jediné Gjirafa video - běžně je v něm jen YouTube embed
    // nebo obrázky. To není chyba, galerie je zvládne vykreslit z metadat;
    // chybí až když v postu není vůbec nic.
    if (assets.length === 0) {
        return { res: null, key: null, err: "err.herohero_no_assets" };
    }

    const key = GenerateSessionKey();
    SeshManager.saveSession(key, {
        content: "HeroHeroPost",
        postId,
        title: post.title ?? null,
        streams: sessionStreams,
    });

    return { res: { post: SanitizePost(post), streams: publicStreams }, key };
}

export function HeroHeroPostPipe(session: any, params: HlsPipeParams, reply: FastifyReply): Promise<FastifyReply> {
    return PipeSessionStream(session.streams ?? [], params, `${session.title ?? session.postId}`, reply);
}
