import { createHash, timingSafeEqual } from "node:crypto";
import { FastifyReply, FastifyRequest } from "fastify";

/**
 * Access key = tajný invite kód do aury. Není to přihlášení k cizí službě -
 * server si drží jedinou správnou hodnotu v `AURA_ACCESS_KEY` a jen porovnává.
 *
 * DŮLEŽITÉ: klíč nikdy neodchází z našeho serveru ven. Nesmí se přibalovat
 * k requestům na HeroHero ani nikam jinam - je to náš secret, ne jejich.
 *
 * Klient si ho drží v localStorage pod `aura.accessKey` (nastavení)
 * a posílá v hlavičce `X-Aura-Access-Key`.
 */
export const ACCESS_KEY_HEADER = "x-aura-access-key";

/** Obsahy, které jsou za invite bránou. Ostatní zůstávají veřejné. */
const GATED_CONTENT = new Set(["HeroHeroPost"]);

/** Hlavička má přednost před tělem, ať klíč nemusí být v každém JSON payloadu. */
function GetAccessKey(request: FastifyRequest): string | null {
    const raw = request.headers[ACCESS_KEY_HEADER];
    const fromHeader = Array.isArray(raw) ? raw[0] : raw;
    if (typeof fromHeader === "string" && fromHeader.trim()) return fromHeader.trim();

    const body = request.body as { accessKey?: unknown } | undefined;
    if (body && typeof body.accessKey === "string" && body.accessKey.trim()) return body.accessKey.trim();

    return null;
}

/**
 * Porovnání v konstantním čase - naivní `===` na stringu skončí u prvního
 * rozdílného znaku a délkou odezvy prozradí, kolik znaků klíče útočník uhodl.
 * Hash srovná délky, jinak by `timingSafeEqual` na rozdílné délce hodil výjimku.
 */
function ConstantTimeEquals(a: string, b: string): boolean {
    const hash = (value: string) => createHash("sha256").update(value).digest();
    return timingSafeEqual(hash(a), hash(b));
}

/** Poslal platný invite kód? Bez nastaveného AURA_ACCESS_KEY nikdo. */
export function HasAccessKey(request: FastifyRequest): boolean {
    const expected = process.env["AURA_ACCESS_KEY"];
    const provided = GetAccessKey(request);
    return Boolean(expected && provided && ConstantTimeEquals(provided, expected));
}

/**
 * Invite brána. Vrací odeslanou chybovou odpověď, nebo `null`, když se smí
 * pokračovat. Fail closed - bez nastaveného AURA_ACCESS_KEY neprojde nikdo.
 *
 * Platí pro /download i /stream - jinak by unesený sig stačil k obejití
 * invite kódu.
 */
export function RejectIfUnauthorized(contentType: string, request: FastifyRequest, reply: FastifyReply): FastifyReply | null {
    if (!GATED_CONTENT.has(contentType)) return null;

    const expected = process.env["AURA_ACCESS_KEY"];
    if (!expected) {
        console.error("AURA_ACCESS_KEY není nastavený - brána odmítá všechno.");
        return reply.code(503).send({ err: "error.access_key_not_configured", msg: "Server is not configured for gated content." });
    }

    if (!HasAccessKey(request)) {
        return reply.code(401).send({ err: "error.invalid_access_key", msg: "This content requires a valid access key." });
    }

    return null;
}
