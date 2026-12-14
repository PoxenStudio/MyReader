import { NextRequest } from 'next/server';
import { resolveMyBooksInternalOrigin } from '@/utils/mybooksInternalOrigin';

// Headers a media element needs to seek: without Content-Length/Content-Range/
// Accept-Ranges the browser sees an unknown-length 200 stream and can't jump
// to unbuffered positions (see document/MyReader_Audiobook_Streaming_Plan.md).
const MEDIA_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
] as const;

function copyMediaHeaders(source: Headers, target: Headers): void {
  for (const name of MEDIA_RESPONSE_HEADERS) {
    const value = source.get(name);
    if (value) target.set(name, value);
  }
  // fetch() decompresses the body but leaves Content-Length alone; forwarding
  // it would describe compressed bytes while the stream is already expanded.
  // `identity` means no transformation, so the length stays valid.
  const encoding = source.get('content-encoding')?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') target.delete('content-length');
}

/** `bytes 0-0/12345` → `12345` */
function contentRangeTotal(value: string | null): string | null {
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(value?.trim() ?? '');
  return match ? (match[1] ?? null) : null;
}

/** `bytes <start>-<end>/<total>` → numbers. */
function parseContentRange(
  value: string | null,
): { start: number; end: number; total: number } | null {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value?.trim() ?? '');
  if (!match) return null;
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: Number(match[3]),
  };
}

/** First hop of a possibly comma-separated forwarding header. */
const firstHop = (value: string | null): string | undefined =>
  value?.split(',')[0]?.trim() || undefined;

const requestOrigin = (request: NextRequest): string | null => {
  const host = firstHop(request.headers.get('x-forwarded-host')) ?? request.headers.get('host');
  if (!host) return null;
  const proto =
    firstHop(request.headers.get('x-forwarded-proto')) ?? request.nextUrl.protocol.slice(0, -1);
  try {
    return new URL(`${proto}://${host}`).origin.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Whether the browser's cookie may ride along to the caller-supplied `host`.
 *
 * MyBooks session cookies are re-scoped to the MyReader origin by the
 * Set-Cookie rewrite below, so every same-origin request to this route
 * carries them. Forwarding them to an arbitrary origin turns the route into
 * a credential leak: a cross-site link (`<a>`, `<img>`, `<audio>`) to
 * `/api/mybooks/proxy/…?host=https://attacker.example` would have the server
 * ship the victim's session to the attacker.
 *
 * Fetch Metadata (`Sec-Fetch-Site`, browser-controlled and not settable by
 * page script) tells legitimate same-origin callers from cross-site ones.
 * Clients too old to send it fall back to rejecting an explicitly foreign
 * Origin/Referer; absent both, behaviour is unchanged.
 */
const mayForwardCookie = (request: NextRequest): boolean => {
  const site = firstHop(request.headers.get('sec-fetch-site'));
  if (site) return site === 'same-origin';
  const source = firstHop(request.headers.get('origin') ?? request.headers.get('referer'));
  if (!source) return true;
  try {
    const origin = requestOrigin(request) ?? request.nextUrl.origin.toLowerCase();
    return new URL(source).origin.toLowerCase() === origin;
  } catch {
    return false;
  }
};

async function proxyRequest(
  request: NextRequest,
  method: string,
  sizeProbe = false,
): Promise<Response> {
  const url = new URL(request.url);
  const host = url.searchParams.get('host');

  if (!host) {
    return new Response('host parameter required', { status: 400 });
  }

  const resolvedHost = resolveMyBooksInternalOrigin(host);
  const normalizedHost = resolvedHost.endsWith('/') ? resolvedHost.slice(0, -1) : resolvedHost;
  // /api/mybooks/proxy/<path…>  →  slice off the first 4 segments
  const apiPath = url.pathname.split('/').slice(4).join('/');

  const targetUrl = new URL(`${normalizedHost}/api/${apiPath}`);
  url.searchParams.forEach((value, key) => {
    if (key !== 'host') targetUrl.searchParams.set(key, value);
  });

  const forwardHeaders: Record<string, string> = {};
  const cookie = request.headers.get('cookie');
  if (cookie && mayForwardCookie(request)) forwardHeaders['Cookie'] = cookie;

  // `Range`/`If-Range` must reach MyBooks, whose /api/audio handler already
  // answers 206; dropping them here was why Web playback couldn't seek.
  // They are only meaningful on GET/HEAD.
  if (method === 'GET' || method === 'HEAD') {
    const range = request.headers.get('range');
    const ifRange = request.headers.get('if-range');
    if (range) forwardHeaders['Range'] = range;
    if (ifRange) forwardHeaders['If-Range'] = ifRange;
  }

  let body: BodyInit | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const ct = request.headers.get('content-type');
    if (ct) forwardHeaders['Content-Type'] = ct;
    body = await request.arrayBuffer();
  }

  // MyBooks has no HEAD handler (Tornado answers 405), so a size probe asks
  // for the first byte and derives the total from Content-Range.
  if (sizeProbe) forwardHeaders['Range'] = 'bytes=0-0';

  const upstream = await fetch(targetUrl.toString(), {
    method: sizeProbe ? 'GET' : method,
    headers: forwardHeaders,
    body,
  });

  if (sizeProbe) {
    void upstream.body?.cancel().catch(() => undefined);
    if (upstream.status >= 400) {
      if (upstream.status === 416) {
        // `bytes=0-0` cannot be satisfied only for an empty file (MyBooks
        // does not send Content-Range on its 416). HEAD should look like a
        // normal 200 with a zero length rather than an error.
        return new Response(null, {
          status: 200,
          headers: { 'accept-ranges': 'bytes', 'content-length': '0' },
        });
      }
      return new Response(null, { status: upstream.status });
    }
    const total =
      contentRangeTotal(upstream.headers.get('content-range')) ??
      (upstream.status === 200 &&
      (upstream.headers.get('content-encoding')?.trim().toLowerCase() ?? 'identity') === 'identity'
        ? upstream.headers.get('content-length')
        : null);
    const headHeaders = new Headers({ 'accept-ranges': 'bytes' });
    const ct = upstream.headers.get('content-type');
    if (ct) headHeaders.set('content-type', ct);
    if (total) headHeaders.set('content-length', total);
    const etag = upstream.headers.get('etag');
    if (etag) headHeaders.set('etag', etag);
    const lastModified = upstream.headers.get('last-modified');
    if (lastModified) headHeaders.set('last-modified', lastModified);
    return new Response(null, { status: 200, headers: headHeaders });
  }

  const responseHeaders = new Headers();
  copyMediaHeaders(upstream.headers, responseHeaders);

  // MyBooks does not clamp an explicit range end to EOF: its 206 can claim
  // more bytes than it writes. Correct the advertised range/length; the body
  // already stops at EOF, so the clamped numbers match what is relayed.
  if (upstream.status === 206) {
    const range = parseContentRange(responseHeaders.get('content-range'));
    // start >= total is a malformed upstream 206; only clamp genuinely
    // in-bounds starts or the corrected length would go negative.
    if (range && range.total > 0 && range.start < range.total && range.end >= range.total) {
      const end = range.total - 1;
      responseHeaders.set('content-range', `bytes ${range.start}-${end}/${range.total}`);
      responseHeaders.set('content-length', String(end - range.start + 1));
    }
  }

  // Edge TTS word-boundary timings (see @/libs/edgeTTS.ts WORD_BOUNDARIES_HEADER)
  // ride this header alongside the streamed audio body; without forwarding
  // it here, TTS still plays but read-aloud highlighting silently breaks.
  const boundaries = upstream.headers.get('x-tts-word-boundaries');
  if (boundaries) responseHeaders.set('x-tts-word-boundaries', boundaries);

  // Forward Set-Cookie headers, stripping Domain so the cookie is scoped to
  // the Readest origin instead of the MyReader server origin.
  type HeadersWithGetSetCookie = Headers & { getSetCookie(): string[] };
  const upstreamHeaders = upstream.headers as HeadersWithGetSetCookie;
  const rawCookies: string[] =
    typeof upstreamHeaders.getSetCookie === 'function'
      ? upstreamHeaders.getSetCookie()
      : upstreamHeaders.get('set-cookie')
        ? [upstreamHeaders.get('set-cookie')!]
        : [];

  for (const cookie of rawCookies) {
    const rewritten = cookie
      .split(';')
      .filter((part) => !part.trim().toLowerCase().startsWith('domain='))
      .join(';');
    responseHeaders.append('set-cookie', rewritten);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export async function GET(request: NextRequest) {
  return proxyRequest(request, 'GET');
}

export async function HEAD(request: NextRequest) {
  return proxyRequest(request, 'HEAD', true);
}

export async function POST(request: NextRequest) {
  return proxyRequest(request, 'POST');
}
