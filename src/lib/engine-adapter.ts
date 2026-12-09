/**
 * Engine boundary for the in-house generation studio.
 *
 * Exactly one engine implementation exists today: a ComfyUI core running on
 * this machine. `createComfyAdapter` refuses any base URL that is not
 * loopback, so a stray cloud URL can never reach a renderer — no cloud code
 * exists in this build. The HTTP shape mirrors the existing comfyui.ts
 * helpers: POST a prompt graph to /prompt, poll /history for the saved
 * image, fetch the bytes from /view.
 */

import {
  buildTxt2ImgWorkflow,
  comfyViewUrl,
  parseComfyHistoryImage,
} from './comfyui.ts';

/** One txt2img request the studio core hands to the engine. */
export interface EngineRequest {
  positive: string;
  negative?: string;
  seed?: number;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  checkpoint?: string;
  vae?: string;
  sampler?: string;
  scheduler?: string;
  filenamePrefix?: string;
}

export interface EngineAdapter {
  txt2img(req: EngineRequest): Promise<{ images: Buffer[] }>;
}

/** The entire 127.0.0.0/8 block is loopback (RFC 1122), not just 127.0.0.1. */
const LOOPBACK_IPV4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Refuse anything that is not a loopback http(s) URL and return the
 * normalized URL string. Fail-closed: unknown hosts, LAN addresses,
 * shorthand IPs, and every non-http scheme are all refused.
 */
export function assertLoopbackBaseUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`engine baseUrl is not a valid URL: ${baseUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`engine baseUrl must be loopback http(s), got ${url.protocol}`);
  }
  const host = url.hostname.toLowerCase();
  const ipv4 = LOOPBACK_IPV4.exec(host);
  const isLoopback =
    host === 'localhost' ||
    host === '[::1]' ||
    (ipv4 !== null && ipv4.slice(1).every((octet) => Number(octet) <= 255));
  if (!isLoopback) {
    throw new Error(`engine baseUrl must be loopback, refused: ${host}`);
  }
  return url.toString();
}

const DEFAULTS = {
  pollMs: 1500,
  timeoutMs: 300000,
};

/**
 * Build the engine adapter for a local ComfyUI core. The base URL must be
 * loopback; the optional poll/timeout knobs mirror comfyui.ts generateImage.
 */
export function createComfyAdapter(
  baseUrl: string,
  { pollMs = DEFAULTS.pollMs, timeoutMs = DEFAULTS.timeoutMs }: { pollMs?: number; timeoutMs?: number } = {},
): EngineAdapter {
  const root = assertLoopbackBaseUrl(baseUrl).replace(/\/+$/, '');

  return {
    async txt2img(req: EngineRequest): Promise<{ images: Buffer[] }> {
      // The graph carries the request negative (plus the locked safety
      // negative) in its own CLIPTextEncode node, exactly like comfy.ts.
      // Every call refuses redirects: a compromised local ComfyUI that
      // answers with a 3xx to a non-loopback URL is never followed.
      const graph = buildTxt2ImgWorkflow(req);
      const submit = await fetch(`${root}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(graph),
        redirect: 'error',
      });
      if (!submit.ok) {
        throw new Error(`ComfyUI /prompt failed: ${submit.status} ${await submit.text()}`);
      }
      const submitted = await submit.json();
      const promptId = submitted.prompt_id;
      if (!promptId) throw new Error('ComfyUI did not return a prompt_id');

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        const res = await fetch(`${root}/history/${promptId}`, { redirect: 'error' });
        if (!res.ok) continue;
        const image = parseComfyHistoryImage(await res.json(), promptId);
        if (!image) continue;
        const view = await fetch(comfyViewUrl(root, image), { redirect: 'error' });
        if (!view.ok) {
          throw new Error(`ComfyUI /view failed: ${view.status} ${await view.text()}`);
        }
        return { images: [Buffer.from(await view.arrayBuffer())] };
      }
      throw new Error('ComfyUI generation timed out');
    },
  };
}
