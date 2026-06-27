'use strict';

/**
 * Offline smoke tests — no real iCloud calls. We stub the client's `pms`
 * method to validate the HME layer's response handling, bulk loop, retries,
 * and error surfacing.
 */
const assert = require('assert');
const { ICloudClient, ICloudError } = require('../src/icloud/client');
const { HideMyEmail, bulkCreate } = require('../src/icloud/hme');

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  ✓ ${name}`);
    })
    .catch((err) => {
      console.error(`  ✗ ${name}\n    ${err.message}`);
      process.exitCode = 1;
    });
}

/** Build an HME whose `pms` returns scripted responses. */
function fakeHme(handler) {
  const client = Object.create(ICloudClient.prototype);
  client.premiumMailUrl = 'https://example/pms';
  client.pms = async (method, path, body) => handler(method, path, body);
  return new HideMyEmail(client);
}

async function run() {
  console.log('iCloud HME — smoke tests\n');

  await test('client rejects empty cookie', () => {
    assert.throws(() => new ICloudClient(''), ICloudError);
  });

  await test('client builds query params with dsid', () => {
    const c = new ICloudClient('cookie=1');
    c.dsid = '999';
    const qs = c._params({ extra: 'x' });
    assert.ok(qs.includes('dsid=999'));
    assert.ok(qs.includes('clientId='));
    assert.ok(qs.includes('extra=x'));
  });

  await test('generate returns the hme candidate', async () => {
    const hme = fakeHme((m, p) => {
      assert.strictEqual(p, '/v1/hme/generate');
      return { success: true, result: { hme: 'abc@icloud.com' } };
    });
    assert.strictEqual(await hme.generate(), 'abc@icloud.com');
  });

  await test('generate surfaces Apple errors', async () => {
    const hme = fakeHme(() => ({ success: false, error: { errorMessage: 'nope' } }));
    await assert.rejects(() => hme.generate(), /Failed to generate address: nope/);
  });

  await test('create generates then reserves', async () => {
    const calls = [];
    const hme = fakeHme((m, p, body) => {
      calls.push(p);
      if (p === '/v1/hme/generate') return { success: true, result: { hme: 'x@icloud.com' } };
      if (p === '/v1/hme/reserve') {
        assert.strictEqual(body.hme, 'x@icloud.com');
        assert.strictEqual(body.label, 'shop');
        return { success: true, result: { hme: { hme: 'x@icloud.com', anonymousId: 'a1', label: 'shop' } } };
      }
      throw new Error('unexpected ' + p);
    });
    const rec = await hme.create('shop', 'note');
    assert.deepStrictEqual(calls, ['/v1/hme/generate', '/v1/hme/reserve']);
    assert.strictEqual(rec.hme, 'x@icloud.com');
    assert.strictEqual(rec.anonymousId, 'a1');
  });

  await test('list normalizes hmeEmails', async () => {
    const hme = fakeHme(() => ({ success: true, result: { hmeEmails: [{ hme: 'a@icloud.com' }] } }));
    const list = await hme.list();
    assert.strictEqual(list.length, 1);
  });

  await test('bulkCreate creates N and reports progress', async () => {
    let n = 0;
    const hme = fakeHme((m, p) => {
      if (p === '/v1/hme/generate') return { success: true, result: { hme: `g${n}@icloud.com` } };
      return { success: true, result: { hme: { hme: `g${n++}@icloud.com`, anonymousId: `id${n}` } } };
    });
    const progress = [];
    const res = await bulkCreate(hme, 3, { delayMs: 0, onProgress: (p) => progress.push(p.ok) });
    assert.strictEqual(res.created.length, 3);
    assert.strictEqual(res.errors.length, 0);
    assert.strictEqual(progress.filter(Boolean).length, 3);
  });

  await test('bulkCreate retries transient failures then succeeds', async () => {
    let attempts = 0;
    const hme = fakeHme((m, p) => {
      if (p === '/v1/hme/generate') {
        attempts++;
        if (attempts === 1) throw new ICloudError('temporary blip');
        return { success: true, result: { hme: 'ok@icloud.com' } };
      }
      return { success: true, result: { hme: { hme: 'ok@icloud.com' } } };
    });
    const res = await bulkCreate(hme, 1, { delayMs: 0, maxRetries: 2 });
    assert.strictEqual(res.created.length, 1);
    assert.ok(attempts >= 2);
  });

  await test('bulkCreate stops hard on quota cap', async () => {
    const hme = fakeHme(() => {
      throw new ICloudError('You have reached the maximum of 750 addresses');
    });
    const res = await bulkCreate(hme, 5, { delayMs: 0 });
    assert.strictEqual(res.created.length, 0);
    assert.ok(res.stopped, 'should set stopped');
  });

  console.log(`\n${passed} passed${process.exitCode ? ', with failures' : ''}.`);
}

run();
