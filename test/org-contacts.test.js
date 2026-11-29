import test from 'node:test';
import assert from 'node:assert/strict';
import { contactBody } from '../src/lib/contact-form.js';

test('contactBody: needs a name, checks the email, trims', () => {
  assert.equal(contactBody({ name: '  ' }).error, 'Enter the name.');
  assert.match(contactBody({ name: 'Li', email: 'nope' }).error, /email/);
  const ok = contactBody({ name: ' Li Wei ', title: 'Buyer', email: ' LI@Example.com ', phone: '+86 1', wechat: 'liwei' });
  assert.equal(ok.error, null);
  assert.deepEqual(ok.values, { name: 'Li Wei', title: 'Buyer', email: 'li@example.com', phone: '+86 1', wechat: 'liwei' });
});
