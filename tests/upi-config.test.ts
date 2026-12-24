import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { buildUpiString } from '../src/lib/upi';

function vpa(value?: string): string {
  const env = { ...process.env, UPI_VPA: value };
  if (value === undefined) delete env.UPI_VPA;
  return execFileSync(process.execPath, ['--import', 'tsx', '-e',
    "import('./src/lib/env.ts').then((m) => { const e = m.default ?? m; console.log('VPA=' + (e.env.UPI_VPA ?? 'off') + ' ' + e.integrations.upi); })"],
  { env, encoding: 'utf8' }).match(/VPA=.*/)?.[0] ?? '';
}

test('payments go to the club ID, never to the retired one', () => {
  const club = 'VPA=shreemaainternational-1@okicici true';
  assert.equal(vpa(), club);
  assert.equal(vpa(''), club);
  assert.equal(vpa('9712299333@YBL '), club);
  assert.equal(vpa('other@bank'), 'VPA=other@bank true');
});

test('the UPI link is readable by every app', () => {
  const link = buildUpiString({ vpa: 'club@bank', payeeName: 'Lions Club', amount: 5, note: 'a+b' });
  assert.equal(link, 'upi://pay?pa=club@bank&pn=Lions%20Club&am=5.00&cu=INR&tn=a%2Bb');
});
