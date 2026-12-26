export interface GuardrailViolation {
  code:
    | 'FULL_UK_POSTCODE'
    | 'STREET_ADDRESS'
    | 'EMAIL_ADDRESS'
    | 'PHONE_NUMBER'
    | 'BANK_OR_PAYMENT_DETAIL'
    | 'VERIFICATION_CODE'
    | 'SURNAME_OR_SENSITIVE';
  match: string;
}

export interface OutgoingPolicyResult {
  allowed: boolean;
  violations: GuardrailViolation[];
}

export interface OutgoingPolicyOptions {
  allowPhoneNumber?: boolean;
  blockedSurnames?: string[];
}

// Full UK postcode (e.g., SW9 8AA, E8 3NP, EC1A 1BB) — outcode alone (e.g., E8, SW9) is allowed.
const FULL_UK_POSTCODE_RE =
  /\b(?:GIR\s?0AA|[A-Z]{1,2}\d[A-Z\d]?\s+\d[ABD-HJLNP-UW-Z]{2})\b/i;

const STREET_ADDRESS_RE =
  /\b\d{1,4}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:Road|Rd|Street|St|Avenue|Ave|Lane|Ln|Drive|Dr|Close|Cl|Crescent|Cres|Gardens|Gdns|Way|Place|Pl|Terrace|Square|Sq)\b/i;

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;

// UK phone numbers (+44 / 07xxx / 020xxxx / 10-11 digits, allowing common space/hyphen groupings)
const PHONE_RE =
  /(?:\+44[\s-]?(?:\d[\s-]?){9,10}\b|\b0[12378](?:[\s-]?\d){8,9}\b)/;

// Sort codes (xx-xx-xx), 8-digit account numbers with bank context, or payment terms
const SORT_CODE_RE = /\b\d{2}-\d{2}-\d{2}\b/;
const BANK_DETAIL_RE =
  /\b(?:sort\s*code|account\s*number|iban|swift|bic|routing\s*number|card\s*number|cvv|pin\s*number|bank\s*transfer|western\s*union|paypal|monzo|revolut|courier\s*fee|shipping\s*fee)\b/i;
const VERIFICATION_CODE_RE =
  /\b(?:verification\s*code|otp|one[- ]time\s*passcode|2fa\s*code|security\s*code|google\s*voice\s*code)\b/i;

const SCAM_ESCALATION_RE =
  /\b(?:courier\s*(?:fee|cost|charge|will\s+collect)|shipping\s*fee|deposit|postage\s*fee|pay\s*in\s*advance|bank\s*transfer|gift\s*card|whatsapp\s*me\s*on|telegram|bit\.ly|tinyurl|send\s*(?:me\s*)?(?:the\s*)?(?:6[- ]?digit|verification)\s*code|£\s*\d+)\b/i;

/**
 * Strips NUL bytes (\u0000) and other non-printable control characters (keeping \t, \n, \r).
 * Hardening discovered in Phase 0 OpenCode spike (Node spawn throws ERR_INVALID_ARG_VALUE on \u0000).
 */
export function sanitizeUntrustedText(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

export function wrapUntrustedData(label: string, content: string): string {
  const sanitized = sanitizeUntrustedText(content);
  return `<untrusted_data source="${label}">\n${sanitized}\n</untrusted_data>`;
}

const STATIC_OUTGOING_RULES: ReadonlyArray<{
  code: GuardrailViolation['code'];
  patterns: readonly RegExp[];
}> = [
  { code: 'FULL_UK_POSTCODE', patterns: [FULL_UK_POSTCODE_RE] },
  { code: 'STREET_ADDRESS', patterns: [STREET_ADDRESS_RE] },
  { code: 'EMAIL_ADDRESS', patterns: [EMAIL_RE] },
  { code: 'BANK_OR_PAYMENT_DETAIL', patterns: [SORT_CODE_RE, BANK_DETAIL_RE] },
  { code: 'VERIFICATION_CODE', patterns: [VERIFICATION_CODE_RE] },
];

function matchFirstPattern(text: string, patterns: readonly RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[0];
  }
  return undefined;
}

function findBlockedSurnameViolations(
  text: string,
  blockedSurnames: readonly string[],
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];
  for (const surname of blockedSurnames) {
    const trimmed = surname.trim();
    if (trimmed.length < 2) continue;
    const match = new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, 'i').exec(text);
    if (match) {
      violations.push({ code: 'SURNAME_OR_SENSITIVE', match: match[0] });
    }
  }
  return violations;
}

export function validateOutgoingMessage(
  text: string,
  options?: OutgoingPolicyOptions,
): OutgoingPolicyResult {
  const violations: GuardrailViolation[] = [];

  for (const rule of STATIC_OUTGOING_RULES) {
    const match = matchFirstPattern(text, rule.patterns);
    if (match) {
      violations.push({ code: rule.code, match });
    }
  }

  if (!options?.allowPhoneNumber) {
    const phoneMatch = PHONE_RE.exec(text);
    if (phoneMatch) {
      violations.push({ code: 'PHONE_NUMBER', match: phoneMatch[0] });
    }
  }

  if (options?.blockedSurnames?.length) {
    violations.push(...findBlockedSurnameViolations(text, options.blockedSurnames));
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}

export function detectInboundEscalation(text: string): {
  escalate: boolean;
  reason?: string;
} {
  const cleaned = sanitizeUntrustedText(text);
  const match = SCAM_ESCALATION_RE.exec(cleaned);
  if (match) {
    return {
      escalate: true,
      reason: `Potential scam/payment/off-platform trigger detected: "${match[0]}"`,
    };
  }
  return { escalate: false };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
