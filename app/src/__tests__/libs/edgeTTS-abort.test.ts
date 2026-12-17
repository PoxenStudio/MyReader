import { describe, test, expect, vi, beforeEach } from 'vitest';

// Controllable WebSocket fake for the browser (isomorphic-ws) transport.
const wsState = vi.hoisted(() => ({
  instances: [] as Array<{
    closed: boolean;
    listeners: Record<string, Array<(event: unknown) => void>>;
    emit: (type: string, event?: unknown) => void;
  }>,
}));

vi.mock('isomorphic-ws', () => ({
  default: class MockWebSocket {
    listeners: Record<string, Array<(event: unknown) => void>> = {};
    closed = false;
    constructor() {
      wsState.instances.push(this);
    }
    addEventListener(type: string, cb: (event: unknown) => void) {
      (this.listeners[type] ??= []).push(cb);
    }
    send() {}
    close() {
      this.closed = true;
    }
    emit(type: string, event?: unknown) {
      for (const cb of this.listeners[type] ?? []) cb(event);
    }
  },
}));

vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => 'http://localhost/api',
  isTauriAppPlatform: () => false,
}));

vi.mock('@/utils/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
  createSupabaseClient: () => ({}),
  createSupabaseAdminClient: () => ({}),
}));

vi.mock('@/utils/fetch', () => ({
  fetchWithAuth: vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 })),
}));

describe('EdgeSpeechTTS create abort (browser WebSocket path)', () => {
  beforeEach(() => {
    wsState.instances.length = 0;
  });

  test('aborting the signal closes the socket and rejects create()', async () => {
    const { EdgeSpeechTTS } = await import('@/libs/edgeTTS');
    const tts = new EdgeSpeechTTS('wss');
    const controller = new AbortController();
    const pending = tts.create(
      { lang: 'en', text: 'test', voice: 'en-US-AriaNeural', rate: 1.0, pitch: 1.0 },
      controller.signal,
    );
    await vi.waitFor(() => expect(wsState.instances.length).toBe(1));
    const ws = wsState.instances[0]!;
    controller.abort();
    await expect(pending).rejects.toThrow('Aborted');
    expect(ws.closed).toBe(true);
  });
});
