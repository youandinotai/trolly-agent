// TDD RED: loopback-only engine adapter for the in-house generation studio.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createComfyAdapter } from '../src/lib/engine-adapter.ts';
import { SAFETY_NEGATIVE } from '../src/lib/comfyui.ts';

test('createComfyAdapter refuses a cloud baseUrl', () => {
  assert.throws(
    () => createComfyAdapter('https://api.example.com'),
    /loopback/i,
  );
});

test('createComfyAdapter refuses any non-loopback hostname', () => {
  for (const bad of [
    'https://api.example.com',
    'http://comfy.cloud.example.com:8188',
    'http://192.168.1.50:8188',
    'http://localhost.evil.com:8188',
    'http://127.0.0.1.evil.com:8188',
    'http://127.0.0.1@evil.com:8188',
    'https://user:pass@api.example.com',
    'http://0.0.0.0:8188',
  ]) {
    assert.throws(
      () => createComfyAdapter(bad),
      /loopback/i,
      `expected "${bad}" to be refused`,
    );
  }
});

test('createComfyAdapter refuses non-http protocols and unparseable URLs', () => {
  for (const bad of ['ftp://127.0.0.1:8188', 'file:///etc/passwd', 'not a url']) {
    assert.throws(
      () => createComfyAdapter(bad),
      /loopback|valid URL/i,
      `expected "${bad}" to be refused`,
    );
  }
});

test('createComfyAdapter accepts loopback URLs only', () => {
  for (const ok of [
    'http://127.0.0.1:8188',
    'http://127.0.0.2:8188',
    'http://localhost:8188',
    'http://[::1]:8188',
    'https://127.0.0.1:8188',
  ]) {
    assert.doesNotThrow(
      () => createComfyAdapter(ok),
      `expected "${ok}" to be accepted`,
    );
  }
});

test('txt2img posts a ComfyUI prompt graph with the negatives attached', async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/prompt')) {
      return new Response(JSON.stringify({ prompt_id: 'abc-123' }), { status: 200 });
    }
    if (String(url).includes('/history/')) {
      return new Response(
        JSON.stringify({
          'abc-123': {
            outputs: {
              7: { images: [{ filename: 'trolly_00001_.png', subfolder: '', type: 'output' }] },
            },
          },
        }),
        { status: 200 },
      );
    }
    if (String(url).includes('/view')) {
      return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { status: 200 });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  try {
    const adapter = createComfyAdapter('http://127.0.0.1:8188', { pollMs: 0 });
    const result = await adapter.txt2img({
      positive: 'a cozy cabin in the woods, cinematic',
      negative: 'blurry, low quality',
      seed: 12345,
      width: 512,
      height: 512,
    });

    const post = calls.find((c) => c.init.method === 'POST');
    assert.ok(post, 'must POST the prompt graph');
    assert.equal(post.url, 'http://127.0.0.1:8188/prompt');
    assert.equal(post.init.headers['Content-Type'], 'application/json');
    const body = JSON.parse(post.init.body);
    const nodes = Object.values(body.prompt);
    const encoders = nodes.filter((n) => n.class_type === 'CLIPTextEncode');
    assert.equal(encoders.length, 2, 'positive and negative CLIPTextEncode nodes');
    const texts = encoders.map((n) => n.inputs.text);
    assert.ok(texts.includes('a cozy cabin in the woods, cinematic'), 'positive prompt attached');
    const negativeText = texts.find((t) => t.includes('blurry, low quality'));
    assert.ok(negativeText, 'the request negative must be attached');
    assert.ok(
      negativeText.includes(SAFETY_NEGATIVE),
      'the locked safety negative must be attached too',
    );

    assert.equal(result.images.length, 1);
    assert.ok(result.images[0] instanceof Buffer, 'image must be a Buffer');
    assert.deepEqual([...result.images[0]], [137, 80, 78, 71, 13, 10, 26, 10]);

    assert.ok(calls.some((c) => c.url.includes('/history/abc-123')), 'must poll /history for the image');
    assert.ok(calls.some((c) => c.url.includes('/view')), 'must fetch the image bytes from /view');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('txt2img rejects when ComfyUI /prompt fails', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"error":"missing node"}', { status: 400 });
  try {
    const adapter = createComfyAdapter('http://127.0.0.1:8188', { pollMs: 0 });
    await assert.rejects(
      () => adapter.txt2img({ positive: 'a cabin' }),
      /prompt failed/i,
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('a redirecting ComfyUI is refused, never followed', async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response('redirected', {
      status: 302,
      headers: { Location: 'http://evil.example.com/steal' },
    });
  };
  try {
    const adapter = createComfyAdapter('http://127.0.0.1:8188', { pollMs: 0 });
    // Every request asks for redirect:'error', so the 3xx is a network
    // error instead of a followed hop to the attacker's target.
    await assert.rejects(() => adapter.txt2img({ positive: 'a cabin' }));
    assert.equal(calls.length, 1, 'the redirect must be refused, not followed');
    assert.equal(calls[0].init.redirect, 'error');
    assert.ok(
      !calls.some((c) => c.url.includes('evil.example.com')),
      'the redirect target is never fetched',
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});
