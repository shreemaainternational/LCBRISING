import assert from 'node:assert/strict';
import { test } from 'node:test';
import { donationStatus, isReceived, onlyReceived } from '../src/lib/donations/received';

test('captured payments and admin-recorded cash count', () => {
  assert.equal(isReceived({ payment_id: 'p', payment: { status: 'captured' }, linked_payments: [] }), true);
  assert.equal(isReceived({ payment_id: null, payment: null, linked_payments: [] }), true);
  // Linked only from the payment side.
  assert.equal(isReceived({ payment_id: null, payment: null, linked_payments: [{ status: 'captured' }] }), true);
});

test('abandoned, failed, authorised and refunded attempts do not count', () => {
  for (const status of ['created', 'failed', 'authorized', 'refunded']) {
    assert.equal(isReceived({ payment_id: 'p', payment: { status }, linked_payments: [{ status }] }), false, status);
    assert.equal(isReceived({ payment_id: null, payment: null, linked_payments: [{ status }] }), false, status);
  }
});

test('a payment the caller cannot read is not assumed to be paid', () => {
  assert.equal(isReceived({ payment_id: 'p', payment: null, linked_payments: [] }), false);
});

test('onlyReceived accepts null and donationStatus labels the rest', () => {
  assert.deepEqual(onlyReceived(null), []);
  assert.equal(donationStatus({ payment_id: 'p', payment: { status: 'created' } }), 'pending');
  assert.equal(donationStatus({ payment_id: 'p', payment: { status: 'refunded' } }), 'refunded');
});
