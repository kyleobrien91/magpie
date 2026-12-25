import type {
  ConfidenceThresholds,
  Stage2Verdict,
  Stage2VerdictCode,
} from '@magpie/contracts';

export interface Stage2RoutingDecision {
  rawVerdict: Stage2VerdictCode;
  effectiveVerdict: Stage2VerdictCode;
  demoted: boolean;
  confidence: number;
  eligibleForAutoClaim: boolean;
  reasoning: string;
  clarifyingQuestions: string[];
}

/**
 * Deterministic confidence routing enforced in code (never left to LLM judgment alone):
 * - MATCH_HIGH && confidence >= minAutoClaimConfidence (0.75) -> MATCH_HIGH (auto-claim eligible)
 * - MATCH_HIGH && minUncertainConfidence <= confidence < minAutoClaimConfidence -> demoted to MATCH_UNCERTAIN
 * - MATCH_UNCERTAIN && confidence >= minUncertainConfidence (0.45) -> MATCH_UNCERTAIN
 * - confidence < minUncertainConfidence OR NO_MATCH -> NO_MATCH (discard)
 */
export function applyConfidenceThresholds(
  verdict: Stage2Verdict,
  thresholds: ConfidenceThresholds,
): Stage2RoutingDecision {
  const { minAutoClaimConfidence, minUncertainConfidence } = thresholds;

  if (verdict.verdict === 'NO_MATCH' || verdict.confidence < minUncertainConfidence) {
    return {
      rawVerdict: verdict.verdict,
      effectiveVerdict: 'NO_MATCH',
      demoted: verdict.verdict !== 'NO_MATCH',
      confidence: verdict.confidence,
      eligibleForAutoClaim: false,
      reasoning: verdict.reasoning,
      clarifyingQuestions: [],
    };
  }

  if (verdict.verdict === 'MATCH_HIGH' && verdict.confidence >= minAutoClaimConfidence) {
    return {
      rawVerdict: verdict.verdict,
      effectiveVerdict: 'MATCH_HIGH',
      demoted: false,
      confidence: verdict.confidence,
      eligibleForAutoClaim: true,
      reasoning: verdict.reasoning,
      clarifyingQuestions: verdict.clarifyingQuestions,
    };
  }

  return {
    rawVerdict: verdict.verdict,
    effectiveVerdict: 'MATCH_UNCERTAIN',
    demoted: verdict.verdict === 'MATCH_HIGH',
    confidence: verdict.confidence,
    eligibleForAutoClaim: false,
    reasoning: verdict.reasoning,
    clarifyingQuestions: verdict.clarifyingQuestions,
  };
}
