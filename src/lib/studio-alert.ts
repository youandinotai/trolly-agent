/**
 * Text-only quarantine alerts for the in-house generation studio.
 *
 * When the studio quarantines a flagged render, the operator must be
 * reached by TEXT ONLY: the flag number and the time — never the image,
 * never the prompt text, never a path. `createStudioAlert` builds that
 * channel. An explicit channel passed in wins; otherwise the hermes-send
 * channel is the default when a Hermes binary is configured
 * (`TROLLY_HERMES_BIN`, with `TROLLY_SAFETY_ALERT_TARGET` naming the
 * target), and a silent placeholder is used otherwise so a studio with no
 * alert configuration still runs. A configured channel that fails surfaces
 * its failure instead of silently dropping the alert. A hermes-send that
 * does not settle is cut off by a 30-second deadline (configurable through
 * `hermesTimeoutMs`): the alert runs inside the generation lock, so an
 * unbounded wait would wedge every future render behind it.
 */

import { spawn } from 'node:child_process';

/** One text-message channel. */
export type StudioAlertChannel = (text: string) => Promise<void>;

/** Options for the alert factory. */
export interface StudioAlertOptions {
  /** Explicit channel; wins over the hermes-send default. */
  channel?: StudioAlertChannel;
  /** Hermes CLI binary; overrides TROLLY_HERMES_BIN. */
  hermesBin?: string;
  /** Hermes send target; overrides TROLLY_SAFETY_ALERT_TARGET (default 'telegram'). */
  hermesTarget?: string;
  /**
   * How long one hermes-send may run before the alert fails. Defaults to
   * 30000 (30 s): a hung child must reject instead of wedging the alert —
   * the alert runs inside the generation lock, so an unbounded wait would
   * deadlock every future generate.
   */
  hermesTimeoutMs?: number;
  /** Test seam for the spawned process; defaults to node:child_process spawn. */
  spawnImpl?: typeof spawn;
}

/** The studio alert: one text-only quarantine alert, never anything else. */
export interface StudioAlert {
  /** Send the quarantine alert for one flag: flag number and time, text only. */
  alertQuarantine(flagNumber: string): Promise<void>;
}

/** The one line the operator reads. No image bytes, no prompt, no paths. */
function formatQuarantineAlert(flagNumber: string, now: () => Date): string {
  return [
    `SAFETY ${flagNumber}`,
    `time: ${now().toISOString()}`,
    '',
    'The image was moved to the locked evidence folder and logged. It was not shown, shared, or deleted.',
  ].join('\n');
}

/** Default send deadline: 30 seconds, then the alert fails instead of hanging. */
const HERMES_SEND_TIMEOUT_MS = 30000;

/** hermes-send channel: `hermes send --to <target> <text>`; failures surface. */
function createHermesSendChannel(
  bin: string,
  target: string,
  spawnImpl: typeof spawn,
  timeoutMs: number,
): StudioAlertChannel {
  return async (text: string): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      const child = spawnImpl(bin, ['send', '--to', target, text], { windowsHide: true });
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error(`Hermes alert timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Hermes alert failed to start: ${error.message}`));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`Hermes alert failed (exit ${code}): ${stderr.slice(0, 300)}`));
      });
    });
  };
}

/** Never throws and never sends: the alerter when nothing is configured. */
const silentChannel: StudioAlertChannel = async () => {};

/** The configured Hermes binary, from the options then the environment. */
function configuredHermesBin(opts: StudioAlertOptions): string | null {
  const fromEnv = typeof process.env.TROLLY_HERMES_BIN === 'string'
    ? process.env.TROLLY_HERMES_BIN.trim()
    : '';
  const bin = typeof opts.hermesBin === 'string' ? opts.hermesBin.trim() : fromEnv;
  return bin === '' ? null : bin;
}

/** The Hermes send target: options, then TROLLY_SAFETY_ALERT_TARGET, then 'telegram'. */
function configuredHermesTarget(opts: StudioAlertOptions): string {
  if (typeof opts.hermesTarget === 'string' && opts.hermesTarget.trim() !== '') {
    return opts.hermesTarget;
  }
  const fromEnv = process.env.TROLLY_SAFETY_ALERT_TARGET;
  return typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv : 'telegram';
}

/**
 * Build the studio's alert channel. An explicit channel wins; otherwise the
 * hermes-send channel is the default when a Hermes binary is configured,
 * and a silent placeholder is used otherwise. The alerter only ever sends
 * text it formats itself from the flag number — no other input exists, so
 * image bytes and prompt text can never reach the channel.
 */
export function createStudioAlert(
  channelOrOptions?: StudioAlertChannel | StudioAlertOptions,
): StudioAlert {
  const opts: StudioAlertOptions =
    typeof channelOrOptions === 'function' ? { channel: channelOrOptions } : (channelOrOptions ?? {});

  const bin = opts.channel ? null : configuredHermesBin(opts);
  const timeoutMs =
    typeof opts.hermesTimeoutMs === 'number'
      && Number.isFinite(opts.hermesTimeoutMs)
      && opts.hermesTimeoutMs > 0
      ? opts.hermesTimeoutMs
      : HERMES_SEND_TIMEOUT_MS;
  const channel = opts.channel
    ?? (bin === null
      ? silentChannel
      : createHermesSendChannel(bin, configuredHermesTarget(opts), opts.spawnImpl ?? spawn, timeoutMs));

  return {
    async alertQuarantine(flagNumber: string): Promise<void> {
      await channel(formatQuarantineAlert(flagNumber, () => new Date()));
    },
  };
}
