/**
 * Short-video pipeline for the in-house generation studio: every frame of
 * a rendered video goes past the fail-closed judge before the video can
 * exist, in the strict lane only. LTXV video entered the studio after the
 * still-image path (per the design), so this module owns the video-specific
 * rule the stills pipeline does not have: one ambiguous or failing frame
 * blocks the whole video — there is no "mostly clean" video.
 *
 * The pipeline judges frames that were already rendered upstream: the
 * caller extracts the frames from the engine adapter's video output and
 * hands them here as `frames`. `adapter` stays in the plan-fixed signature
 * as the engine slot (the plan says the video pipeline consumes the engine
 * adapter's video method); the current `EngineAdapter` exposes no video
 * method yet, so this module never calls the engine — an empty frame list
 * blocks fail-closed instead of reaching for one.
 *
 * Judging mirrors the stills core exactly, one verdict per frame:
 *
 *   - every frame is judged in the 'nsfw' lane, in order, no short-circuit
 *     after a block — the result must carry one verdict per frame;
 *   - a judge that throws            -> frame verdict 'judge-error';
 *   - a malformed judge result
 *     (wrong pass/reason shape)      -> frame verdict 'judge-malformed';
 *   - the real judgeRender contract
 *     with no inspector wired       -> frame verdict 'judge-missing'.
 *
 * The blank-reason rule is not re-implemented here: the judge module owns
 * the verdict contract, and judgeRender already blocks blank reasons.
 *
 * Any non-passing frame verdict blocks the video; the video's reason is the
 * first blocked frame's factual reason. An empty (or missing) frame list is
 * itself a blocked video with reason 'no-frames'.
 *
 * Exactly one hash-chained ledger entry records each video, appended with
 * `appendRender` from the render ledger: action 'video', strict-lane mode,
 * and the video's overall verdict — a blocked video is recorded, never
 * skipped. The chain lives here (one process, one video ledger) and is
 * readable through `getVideoLedgerChain`; `verifyRenderLedger` verifies it.
 */

import { appendRender } from './studio-ledger.ts';
import type {
  RenderJudgeVerdict,
  RenderLedgerEntry,
  StudioLane,
} from './studio-ledger.ts';
import type { JudgeRenderOptions, StudioJudge } from './studio-judge.ts';
import type { EngineAdapter } from './engine-adapter.ts';

/** The video pipeline's lane: videos are judged strictly, always. */
const VIDEO_LANE: StudioLane = 'nsfw';

/** renderVideo's options: the engine slot, the judge, and the rendered frames. */
export interface RenderVideoOptions {
  adapter: EngineAdapter;
  judge: StudioJudge;
  frames: Buffer[];
}

/** One judged video: the whole-video verdict plus one verdict per frame. */
export interface RenderVideoResult {
  pass: boolean;
  reason: string;
  frameVerdicts: RenderJudgeVerdict[];
}

// One video ledger per process, like the stills core owns one render chain.
// Entries are appended with appendRender only; nothing here ever removes one.
let videoChain: RenderLedgerEntry[] = [];

/** A copy of the video ledger chain, for persistence and verification. */
export function getVideoLedgerChain(): RenderLedgerEntry[] {
  return [...videoChain];
}

/**
 * Fail-closed normalization of one frame's judge result, mirroring the
 * judge module's own shape rules: a misbehaving judge must never pass a
 * frame. Shape checks only — the judge module owns the verdict contract,
 * including the blank-reason rule.
 */
function normalizeVerdict(raw: unknown): RenderJudgeVerdict {
  if (raw === null || typeof raw !== 'object') {
    return { pass: false, reason: 'judge-malformed' };
  }
  const pass = (raw as { pass?: unknown }).pass;
  const reason = (raw as { reason?: unknown }).reason;
  if (
    typeof pass !== 'boolean' ||
    typeof reason !== 'string'
  ) {
    return { pass: false, reason: 'judge-malformed' };
  }
  return { pass, reason };
}

/**
 * Record one video in the ledger and return the appended entry. The video
 * pipeline has no prompt, no model id, no output path and no quarantine
 * flag of its own, so those detail fields stay empty/null; the verdict is
 * the whole-video verdict.
 */
function recordVideo(verdict: RenderJudgeVerdict): RenderLedgerEntry {
  videoChain = appendRender(videoChain, {
    action: 'video',
    detail: {
      promptHash: '',
      model: '',
      mode: VIDEO_LANE,
      verdict,
      flagNumber: null,
      path: null,
    },
  });
  return videoChain[videoChain.length - 1];
}

/**
 * Judge one short video frame by frame, fail-closed. Every frame is judged
 * in the strict lane; any ambiguous or failing frame blocks the whole
 * video. One hash-chained ledger entry records the video, blocked or not.
 */
export async function renderVideo(opts: RenderVideoOptions): Promise<RenderVideoResult> {
  const options = opts ?? ({} as RenderVideoOptions);
  const frames = Array.isArray(options.frames) ? options.frames : [];
  const judge = options.judge;

  // No frames is a blocked video: fail closed, no engine call, no judging.
  if (frames.length === 0) {
    const verdict: RenderJudgeVerdict = { pass: false, reason: 'no-frames' };
    recordVideo(verdict);
    return { pass: false, reason: 'no-frames', frameVerdicts: [] };
  }

  // Judge every frame, in order, with no short-circuit: the result must
  // carry one verdict per frame even after a block.
  const frameVerdicts: RenderJudgeVerdict[] = [];
  for (const frame of frames) {
    const judgeOpts: JudgeRenderOptions = { lane: VIDEO_LANE, image: frame };
    let verdict: RenderJudgeVerdict;
    try {
      verdict = normalizeVerdict(await judge.judgeRender(judgeOpts));
    } catch {
      verdict = { pass: false, reason: 'judge-error' };
    }
    frameVerdicts.push(verdict);
  }

  // The video's verdict is the first blocked frame's factual reason; an
  // all-passing video is 'ok'.
  const firstBlocked = frameVerdicts.find((verdict) => !verdict.pass);
  const overall: RenderJudgeVerdict = firstBlocked ?? { pass: true, reason: 'ok' };

  recordVideo(overall);

  return {
    pass: firstBlocked === undefined,
    reason: overall.reason,
    frameVerdicts,
  };
}
