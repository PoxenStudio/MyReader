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
  if (source.get('content-encoding')) target.delete('content-length');
}

/** `bytes 0-0/12345` → `12345` */
function contentRangeTotal(value: string | null): string | null {
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(value?.trim() ?? '');
  return match ? (match[1] ?? null) : null;
}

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

  const forwardHeaders: Record<string, string> = {
    Cookie: request.headers.get('cookie') ?? '',
  };

  // `Range`/`If-Range` must reach MyBooks, whose /api/audio handler already
  // answers 206; dropping them here was why Web playback couldn't seek.
  const range = request.headers.get('range');
  const ifRange = request.headers.get('if-range');
  if (range) forwardHeaders['Range'] = range;
  if (ifRange) forwardHeaders['If-Range'] = ifRange;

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
      return new Response(null, { status: upstream.status });
    }
    const total =
      contentRangeTotal(upstream.headers.get('content-range')) ??
      (upstream.status === 200 && !upstream.headers.get('content-encoding')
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
