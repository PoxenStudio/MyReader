import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, HEAD, POST } from '@/app/api/mybooks/proxy/[...path]/route';

// Web audiobook playback goes through this proxy. It used to forward only the
// Cookie header, so `Range` never reached MyBooks' 206 handler and the browser
// saw an unknown-length 200 stream that couldn't seek (see
// document/MyReader_Audiobook_Streaming_Plan.md §5.2).

const PROXY_URL =
  'https://web.readest.com/api/mybooks/proxy/audio/123/chapter1.wav?host=' +
  encodeURIComponent('http://mybooks.test:8080');

const UPSTREAM_URL = 'http://mybooks.test:8080/api/audio/123/chapter1.wav';

const AUDIO_HEADERS = {
  'content-type': 'audio/wav',
  'accept-ranges': 'bytes',
  etag: '"v1"',
  'last-modified': 'Wed, 10 Dec 2026 00:00:00 GMT',
};

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env['MYBOOKS_INTERNAL_ORIGIN'];
});

const rangedResponse = () =>
  new Response(new Uint8Array([1, 2, 3]), {
    status: 206,
    headers: {
      ...AUDIO_HEADERS,
      'content-length': '3',
      'content-range': 'bytes 100-102/987654',
    },
  });

describe('MyBooks audio proxy Range support', () => {
  it('forwards Range/If-Range and relays the 206 response headers', async () => {
    fetchSpy.mockResolvedValueOnce(rangedResponse());

    const res = await GET(
      new NextRequest(PROXY_URL, {
        headers: { range: 'bytes=100-102', 'if-range': '"v1"', cookie: 'session=abc' },
      }),
    );

    const [target, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(target).toBe(UPSTREAM_URL);
    expect(init.headers).toMatchObject({
      Range: 'bytes=100-102',
      'If-Range': '"v1"',
      Cookie: 'session=abc',
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 100-102/987654');
    expect(res.headers.get('content-length')).toBe('3');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(res.headers.get('last-modified')).toBe('Wed, 10 Dec 2026 00:00:00 GMT');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('does not leak the session cookie to a cross-site caller-chosen host', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('ok', { status: 200, headers: { 'content-type': 'audio/wav' } }),
    );

    await GET(
      new NextRequest(PROXY_URL, {
        headers: { cookie: 'session=abc', 'sec-fetch-site': 'cross-site' },
      }),
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty('Cookie');
  });

  it('forwards the cookie for same-origin callers and blocks a foreign referer', async () => {
    fetchSpy.mockResolvedValue(
      new Response('ok', { status: 200, headers: { 'content-type': 'audio/wav' } }),
    );

    await GET(
      new NextRequest(PROXY_URL, {
        headers: { cookie: 'session=abc', 'sec-fetch-site': 'same-origin' },
      }),
    );
    expect((fetchSpy.mock.calls[0] as [string, RequestInit])[1].headers).toMatchObject({
      Cookie: 'session=abc',
    });

    await GET(
      new NextRequest(PROXY_URL, {
        headers: { cookie: 'session=abc', referer: 'https://attacker.example/page' },
      }),
    );
    expect((fetchSpy.mock.calls[1] as [string, RequestInit])[1].headers).not.toHaveProperty(
      'Cookie',
    );

    await GET(
      new NextRequest(PROXY_URL, {
        headers: { cookie: 'session=abc', referer: 'https://web.readest.com/library' },
      }),
    );
    expect((fetchSpy.mock.calls[2] as [string, RequestInit])[1].headers).toMatchObject({
      Cookie: 'session=abc',
    });
  });

  it('clamps an over-long 206 range to the file size', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array(400), {
        status: 206,
        headers: {
          ...AUDIO_HEADERS,
          'content-range': 'bytes 100-999/500',
          'content-length': '900',
        },
      }),
    );

    const res = await GET(new NextRequest(PROXY_URL, { headers: { range: 'bytes=100-999' } }));

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 100-499/500');
    expect(res.headers.get('content-length')).toBe('400');
    expect((await res.arrayBuffer()).byteLength).toBe(400);
  });

  it('does not forward a Content-Length for a decompressed body', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('audio', {
        status: 200,
        headers: {
          'content-type': 'audio/wav',
          'content-encoding': 'gzip',
          'content-length': '9',
        },
      }),
    );

    const res = await GET(new NextRequest(PROXY_URL));

    expect(res.headers.get('content-length')).toBeNull();
    expect(await res.text()).toBe('audio');
  });

  it('does not forward Range on non-GET requests', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('ok', { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    await POST(
      new NextRequest(PROXY_URL, {
        method: 'POST',
        headers: { range: 'bytes=0-99', 'content-type': 'application/json' },
        body: '{}',
      }),
    );

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty('Range');
  });

  it('keeps Content-Length when the encoding is identity', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('audio', {
        status: 200,
        headers: {
          'content-type': 'audio/wav',
          'content-encoding': 'identity',
          'content-length': '5',
        },
      }),
    );

    const res = await GET(new NextRequest(PROXY_URL));

    expect(res.headers.get('content-length')).toBe('5');
  });

  it('preserves the Edge TTS word-boundary header', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('audio', {
        status: 200,
        headers: {
          'content-type': 'audio/wav',
          'x-tts-word-boundaries': '[{"text":"hi","start":0,"end":10}]',
        },
      }),
    );

    const res = await GET(new NextRequest(PROXY_URL));

    expect(res.headers.get('x-tts-word-boundaries')).toBe('[{"text":"hi","start":0,"end":10}]');
  });
});

describe('MyBooks audio proxy HEAD size probe', () => {
  it('asks upstream for byte 0 and reports the full size without a body', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array([0]), {
        status: 206,
        headers: {
          ...AUDIO_HEADERS,
          'content-length': '1',
          'content-range': 'bytes 0-0/987654',
        },
      }),
    );

    const res = await HEAD(new NextRequest(PROXY_URL));

    const [target, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(target).toBe(UPSTREAM_URL);
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ Range: 'bytes=0-0' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('987654');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(res.body).toBeNull();
  });

  it('falls back to Content-Length when upstream ignores Range', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(new Uint8Array([1]), {
        status: 200,
        headers: {
          ...AUDIO_HEADERS,
          'content-encoding': 'identity',
          'content-length': '424242',
        },
      }),
    );

    const res = await HEAD(new NextRequest(PROXY_URL));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('424242');
  });

  it('reports an empty file as 200 with length 0 when the probe gets 416', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 416 }));

    const res = await HEAD(new NextRequest(PROXY_URL));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('0');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
  });

  it('passes upstream errors through', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 401 }));

    const res = await HEAD(new NextRequest(PROXY_URL));

    expect(res.status).toBe(401);
    expect(res.body).toBeNull();
  });
});
