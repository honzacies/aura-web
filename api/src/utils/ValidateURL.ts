export function ValidateURL(ProvidedURL: string) {
    if(!ProvidedURL.startsWith("http://") && !ProvidedURL.startsWith("https://")) return "err.invalid_url_scheme"

    try {
        const parsed = new URL(ProvidedURL);
        const hostname = parsed.hostname.toLowerCase();

        // Shortlink se ze serveru stahuje - vlastní port nebo přihlašovací údaje
        // v URL by z něj dělaly sondu na libovolný port podporované domény (SSRF).
        if (parsed.port || parsed.username || parsed.password) return 'unknown';

        // Najdeme službu, která odpovídá doméně
        for (const service of Services) {
            // Podpora pro subdomény nebo přesnou shodu domén
            const isDomainMatch = service.domains.some(
                d => hostname === d || hostname.endsWith(`.${d}`)
            );

            if (isDomainMatch) {
                // Projedeme jednotlivé endpointy/pravidla dané služby
                for (const route of service.routes) {
                    if (route.match(parsed)) {
                        return route.type;
                    }
                }
            }
        }

        return 'unknown';
    } catch {
        return 'unknown';
    }
}

const Services = [
    {
        domains: ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'],
        routes: [
            // music.youtube.com/watch?v=<id> - MUSÍ být před obecným /watch, jinak
            // by se skladba chytla jako YouTubeVideo (doména spadá pod youtube.com)
            {
                type: 'YouTubeMusic',
                match: (parsed: URL) => parsed.hostname === 'music.youtube.com' && parsed.pathname === '/watch' && Boolean(parsed.searchParams.get('v')),
            },
            // path is /playlist and query param is &list=<id>
            {
                type: 'YouTubePlaylist',
                match: (parsed: URL) => parsed.pathname === '/playlist' && Boolean(parsed.searchParams.get('list'))
            },
            // path is /watch and query param is ?v=<id>
            {
                type: 'YouTubeVideo',
                match: (parsed: URL) => parsed.pathname === '/watch' && Boolean(parsed.searchParams.get('v')),
            },
            // /shorts/<id> - obyčejné video, jen v jiném přehrávači
            {
                type: 'YouTubeVideo',
                match: (parsed: URL) => parsed.pathname.startsWith('/shorts/') && parsed.pathname.length > '/shorts/'.length,
            },
            // rule for shortened youtu.be/<id> link
            {
                type: 'YouTubeVideo',
                match: (parsed: URL) =>
                    (parsed.hostname.includes('youtu.be')) && parsed.pathname.length > 1,
            },
        ]
    },
    {
        domains: ['herohero.co', 'www.herohero.co'],
        routes: [
            // detail postu: /<user>/post/<postId> - jinam extension ani API nesahá
            {
                type: 'HeroHeroPost',
                match: (parsed: URL) => {
                    const segments = parsed.pathname.split('/').filter(Boolean);
                    const postIndex = segments.indexOf('post');
                    return postIndex > 0 && Boolean(segments[postIndex + 1]);
                },
            },
        ],
    },
    {
        domains: ['soundcloud.com', 'www.soundcloud.com'],
        routes: [
            // on.soundcloud.com/<id> - typ se pozná až z cíle přesměrování (HandleDownload)
            {
                type: 'SoundCloudShortlink',
                match: (parsed: URL) => parsed.hostname === 'on.soundcloud.com' && parsed.pathname.length > 1,
            },
            // playlists always have /sets/
            {
                type: 'SoundCloudPlaylist',
                match: (parsed: URL) => parsed.pathname.includes('/sets/'),
            },
            // Skladba (Track): Klasický odkaz uživatel/skladba, ale nesmí to být set, hlavní stránka ani explore
            {
                type: 'SoundCloudTrack',
                match: (parsed: URL)   => {
                    const segments = parsed.pathname.split('/').filter(Boolean);
                    // SoundCloud skladba má typicky strukturu /artist-name/track-name (2 segmenty)
                    return segments.length === 2 && !['discover', 'stream', 'you', 'upload'].includes(segments[0] ?? '');
                },
            },
        ],
    },
]