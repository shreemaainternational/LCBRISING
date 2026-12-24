import assert from 'node:assert/strict';
import { test } from 'node:test';
import { totalServiceHours } from '../src/lib/volunteer-hours';

test('logging one member does not erase or double an activity total', () => {
  const acts = [{ id: 'a', service_hours: 500 }, { id: 'b', service_hours: null }];
  assert.equal(totalServiceHours(acts, []), 500);
  assert.equal(totalServiceHours(acts, [{ activity_id: 'a', hours: 2 }]), 500);
  assert.equal(totalServiceHours(acts, [{ activity_id: 'b', hours: '3.5' }, { activity_id: 'b', hours: 1 }]), 504.5);
});

test('logs outside the listed activities are added', () => {
  assert.equal(totalServiceHours([{ id: 'a', service_hours: 10 }], [{ activity_id: null, hours: 4 }, { activity_id: 'z', hours: 1 }]), 15);
  assert.equal(totalServiceHours(null, null), 0);
});
