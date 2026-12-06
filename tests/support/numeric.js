import assert from 'node:assert/strict';
import { EPS } from '../../src/domain/primitives/index.js';

export function assertNear(actual, expected, message = '') {
    assert.ok(Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) < EPS,
        `${message} expected ${expected} ± ${EPS}, received ${actual}`.trim());
}
