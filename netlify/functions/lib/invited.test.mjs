import test from 'node:test';
import assert from 'node:assert/strict';
import { isInvited } from './invited.mjs';

test('an email is invited when either members table has it, and CICE needs an active row', async () => {
  const calls = [];
  const pool = rows => ({ async query(sql, values) { calls.push([sql, values]); return { rows }; } });
  assert.equal(await isInvited(pool([{ '?column?': 1 }]), 'Field@Example.test'), true);
  assert.equal(await isInvited(pool([]), 'nobody@example.test'), false);
  assert.match(calls[0][0], /FROM indago\.members WHERE email = lower\(\$1\)/);
  assert.match(calls[0][0], /FROM cice\.members WHERE email = lower\(\$1\) AND active/);
  assert.deepEqual(calls[0][1], ['Field@Example.test']);
});
