import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidLeadTransition,
  canTransitionLeadState,
} from '../packages/contracts/dist/index.js';
import { validateOutgoingMessage } from '../packages/core/dist/index.js';

describe('Lead state machine transitions', () => {
  it('should throw when assertValidLeadTransition receives a disallowed transition', () => {
    assert.equal(canTransitionLeadState('Dismissed', 'OutreachSent'), false);
    assert.throws(
      () => assertValidLeadTransition('Dismissed', 'OutreachSent'),
      /Invalid lead state transition: Dismissed -> OutreachSent/,
    );
  });

  it('should allow valid PickupScheduled -> Collected transitions without throwing', () => {
    assert.doesNotThrow(() => assertValidLeadTransition('PickupScheduled', 'Collected'));
  });
});

describe('validateOutgoingMessage payment and phone rules', () => {
  it('should block bank and payment keywords even when no sort code is present', () => {
    const res = validateOutgoingMessage('I can send a quick bank transfer or paypal');
    assert.equal(res.allowed, false);
    assert.equal(res.violations[0]?.code, 'BANK_OR_PAYMENT_DETAIL');
  });

  it('should allow phone numbers when allowPhoneNumber option is explicitly enabled', () => {
    const res = validateOutgoingMessage('Call me on 07700 900123 on arrival', {
      allowPhoneNumber: true,
    });
    assert.equal(res.allowed, true);
  });
});
