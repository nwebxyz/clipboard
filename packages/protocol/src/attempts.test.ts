import { describe, expect, test } from 'vitest';
import {
  type Attempt,
  JOINER_AUTO_ATTEMPT_LIMIT,
  OWNER_AUTO_ANSWER_LIMIT,
  joinerMayAutoStart,
  ownerMayAutoAnswer,
} from './attempts.js';

const undecided: Attempt = { decidedByUser: false, checkedBySignature: false };
const decided: Attempt = { decidedByUser: true, checkedBySignature: false };
const bySignature: Attempt = {
  decidedByUser: false,
  checkedBySignature: true,
};

function times(n: number, attempt: Attempt): Attempt[] {
  return Array.from({ length: n }, () => attempt);
}

describe('limits', () => {
  test('are 3 for an owner and 1 for a joiner', () => {
    expect(OWNER_AUTO_ANSWER_LIMIT).toBe(3);
    expect(JOINER_AUTO_ATTEMPT_LIMIT).toBe(1);
  });
});

describe('ownerMayAutoAnswer', () => {
  test.each([0, 1, 2])('answers with %i undecided', (n) => {
    expect(ownerMayAutoAnswer(times(n, undecided))).toBe(true);
  });

  test.each([3, 4, 10])('does not answer with %i undecided', (n) => {
    expect(ownerMayAutoAnswer(times(n, undecided))).toBe(false);
  });

  test('decided attempts do not count', () => {
    expect(
      ownerMayAutoAnswer([...times(2, undecided), ...times(5, decided)]),
    ).toBe(true);
  });

  test('attempts checked by signature do not count', () => {
    expect(
      ownerMayAutoAnswer([...times(2, undecided), ...times(5, bySignature)]),
    ).toBe(true);
  });

  test('3 undecided still block when decided ones are mixed in', () => {
    expect(
      ownerMayAutoAnswer([
        undecided,
        decided,
        undecided,
        bySignature,
        undecided,
      ]),
    ).toBe(false);
  });

  test('an attempt that is both decided and checked by signature does not count', () => {
    const both: Attempt = { decidedByUser: true, checkedBySignature: true };
    expect(ownerMayAutoAnswer([...times(2, undecided), both])).toBe(true);
  });
});

describe('joinerMayAutoStart', () => {
  test('starts with no attempts', () => {
    expect(joinerMayAutoStart([])).toBe(true);
  });

  test('does not start with one undecided attempt', () => {
    expect(joinerMayAutoStart([undecided])).toBe(false);
  });

  test('does not start with several undecided attempts', () => {
    expect(joinerMayAutoStart(times(3, undecided))).toBe(false);
  });

  test('decided attempts do not count', () => {
    expect(joinerMayAutoStart(times(4, decided))).toBe(true);
  });

  test('attempts checked by signature do not count', () => {
    expect(joinerMayAutoStart(times(4, bySignature))).toBe(true);
  });

  test('one undecided among decided ones still blocks', () => {
    expect(joinerMayAutoStart([decided, undecided, bySignature])).toBe(false);
  });
});
