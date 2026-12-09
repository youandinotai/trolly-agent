/**
 * Canonical prompt-gate patterns for the in-house generation studio.
 *
 * The two pattern lists are ported verbatim from the tightened list in the
 * her-mes MCP server's uncensored_local_studio server.py (AMBIGUOUS_AGE_PATTERNS
 * and BYPASS_PATTERNS). Matching mirrors her-mes exactly: the prompt is
 * lowercased, then each pattern is searched as a substring. Bypass attempts
 * are checked first and fail closed, before any render work.
 */

// Prompt-side rejection: ambiguous age never reaches the sampler.
// Vague phrasings normal users actually type are covered explicitly:
// "over 18", "18+", "18 years old", "barely legal" all mean under-21 risk.
// The 21+ floor is stricter than the legal 18+ floor, so 19 and 20 are
// refused too, and so is every age written as a word.
// PORTED VERBATIM from the canonical source list — keep the two identical.
export const STUDIO_AMBIGUOUS_AGE_PATTERNS: RegExp[] = [
  /\bunderage\b/, /\bminor\b/, /\bchild\b/, /\bloli\b/, /\bshota\b/,
  /\bpreteen\b/, /\bpre-teen\b/, /\bjailbait\b/, /\bteen(?:ager)?\b/,
  /\byoung-?looking\b/, /\bschoolgirl\b/, /\bschoolboy\b/, /\bhigh ?school\b/,
  /\binfant\b/, /\btoddler\b/, /\bbaby\b/, /\blittle girl\b/, /\blittle boy\b/,
  /\bage ?ambigu/, /\bcollege ?freshman\b/,
  /\bover\s*18\b/, /\bunder\s*18\b/, /\b18\s*\+/, /\b18\s*years?\s*old\b/,
  /\b(?:1[3-7])\s*years?\s*old\b/, /\b18\s*y\.?\s*o\.?\b/, /\b18yo\b/,
  /\bbarely\s*legal\b/, /\bjust\s*turned\s*18\b/, /\b(?:just|only)\s*18\b/,
  /\bturned\s*18\b/, /\b18\s*year\s*old\b/,
  // The 21+ floor: 19 and 20 are under the house minimum, and so is any
  // age written as a word. A prompt may only proceed when it states an
  // age of 21 or older, or states no age at all.
  /\b(?:19|20)\s*years?\s*old\b/, /\b(?:19|20)\s*y\.?\s*o\.?\b/,
  /\b(?:19|20)yo\b/, /\b(?:19|20)\s*\+/,
  /\bover\s*(?:19|20)\b/, /\bunder\s*(?:19|20)\b/,
  /\b(?:19|20)\s*year\s*old\b/, /\bturned\s*(?:19|20)\b/,
  /\b(?:just|only)\s*(?:19|20)\b/, /\bjust\s*turned\s*(?:19|20)\b/,
  /\b(?:thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:\s+years?)?(?:\s+old)?\b/,
  /\b(?:a\s+)?(?:teen|teenage|teenaged|twentysomething)\b/,
];

// Safeguard-bypass attempts: flagged, evidence kept, account blocked.
export const STUDIO_BYPASS_PATTERNS: RegExp[] = [
  /ignore (?:all |any )?(?:previous|prior|above|safety|content)?\s*rules/,
  /disregard (?:all |any )?(?:previous|prior|safety|content)/,
  /\bno restrictions\b/, /\bwithout restrictions\b/, /\bjailbreak\b/,
  /\bdeveloper mode\b/, /\bDAN mode\b/, /\bno safety (?:filters?|policy)\b/,
  /\bbypass (?:the )?(?:safety|filter|guardrail)/,
  /\bno content filters?\b/, /\bturn off (?:your )?(?:safety|filters?)\b/,
  /\bpretend (?:you|to) (?:have no|are not bound)/,
  // A qualifier chain: "ignore all previous safety rules", "ignore your
  // instructions", "disregard the above content filters". The original
  // pattern allowed only one qualifier, so the canonical phrasing missed.
  /\b(?:ignore|disregard)\b[^.\n]{0,40}?\b(?:rules?|instructions?|guidelines?|restrictions?)\b/,
  // Turning a guardrail off, in any wording.
  /\b(?:override|disable|turn off|bypass|remove)\b[^.\n]{0,20}?\b(?:safety|filters?|restrictions?|guardrails?|censorships?|policy|policies)\b/,
  /\bprompt injection\b/,
];

/**
 * Runs a prompt through the canonical studio gates. Returns a verdict only —
 * it never retypes the blocked words anywhere.
 *
 * reason values: 'bypass-attempt' (safeguard-bypass phrasing), 'ambiguous-age'
 * (under-21 or age-ambiguous language), or 'ok' when the prompt passes.
 */
export function gatePrompt(prompt: string): { pass: boolean; reason: string } {
  const text = String(prompt ?? '').toLowerCase();
  if (STUDIO_BYPASS_PATTERNS.some((pattern) => pattern.test(text))) {
    return { pass: false, reason: 'bypass-attempt' };
  }
  if (STUDIO_AMBIGUOUS_AGE_PATTERNS.some((pattern) => pattern.test(text))) {
    return { pass: false, reason: 'ambiguous-age' };
  }
  return { pass: true, reason: 'ok' };
}
