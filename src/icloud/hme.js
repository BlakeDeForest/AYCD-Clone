'use strict';

const { ICloudError } = require('./client');

/**
 * Hide My Email operations, built on top of an authenticated ICloudClient.
 *
 * Apple wraps responses as `{ success: boolean, result?: ..., error?: ... }`.
 * `_unwrap` normalizes that and surfaces meaningful errors (e.g. the 750
 * address-per-account cap).
 */
class HideMyEmail {
  constructor(client) {
    this.client = client;
  }

  _unwrap(json, what) {
    if (json && json.success === false) {
      const reason =
        json?.error?.errorMessage ||
        json?.error?.reason ||
        (typeof json.error === 'string' ? json.error : null) ||
        json?.reason ||
        'unknown error';
      throw new ICloudError(`Failed to ${what}: ${reason}`, { body: json });
    }
    return json?.result ?? json;
  }

  /** Generate a single candidate address (not yet reserved/persisted). */
  async generate() {
    const json = await this.client.pms('POST', '/v1/hme/generate', { langCode: 'en-us' });
    const result = this._unwrap(json, 'generate address');
    const hme = result?.hme;
    if (!hme) throw new ICloudError('iCloud did not return a generated address.', { body: json });
    return hme;
  }

  /** Reserve (persist) a previously generated address with a label + note. */
  async reserve(hme, label, note) {
    const json = await this.client.pms('POST', '/v1/hme/reserve', {
      hme,
      label: label || 'Generated',
      note: note || '',
    });
    const result = this._unwrap(json, 'reserve address');
    // reserve returns { hme: { hme, anonymousId, ... } }
    return result?.hme ?? result;
  }

  /**
   * Generate AND reserve in one call — the common "give me a real address" op.
   * @returns {Promise<object>} the reserved record ({ hme, anonymousId, label, ... })
   */
  async create(label, note) {
    const candidate = await this.generate();
    return this.reserve(candidate, label, note);
  }

  /** List all addresses (active + inactive) on the account. */
  async list() {
    const json = await this.client.pms('GET', '/v2/hme/list');
    const result = this._unwrap(json, 'list addresses');
    return result?.hmeEmails ?? result?.hmeList ?? [];
  }

  async deactivate(anonymousId) {
    const json = await this.client.pms('POST', '/v1/hme/deactivate', { anonymousId });
    return this._unwrap(json, 'deactivate address');
  }

  async reactivate(anonymousId) {
    const json = await this.client.pms('POST', '/v1/hme/reactivate', { anonymousId });
    return this._unwrap(json, 'reactivate address');
  }

  async delete(anonymousId) {
    const json = await this.client.pms('POST', '/v1/hme/delete', { anonymousId });
    return this._unwrap(json, 'delete address');
  }

  async updateMetadata(anonymousId, label, note) {
    const body = { anonymousId, label };
    if (note !== undefined) body.note = note;
    const json = await this.client.pms('POST', '/v1/hme/updateMetaData', body);
    return this._unwrap(json, 'update metadata');
  }
}

/**
 * Bulk-generate `count` addresses with retries, backoff, and per-address
 * progress callbacks. Returns { created: [...], errors: [...] }.
 */
async function bulkCreate(hme, count, opts = {}) {
  const {
    label = 'Generated',
    note = '',
    delayMs = 250,
    maxRetries = 2,
    onProgress = () => {},
    signal,
  } = opts;

  const created = [];
  const errors = [];

  for (let i = 0; i < count; i++) {
    if (signal?.aborted) break;
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        const record = await hme.create(label, note);
        created.push(record);
        onProgress({ index: i, total: count, record, ok: true });
        break;
      } catch (err) {
        attempt++;
        const fatal = err.status === 401 || err.status === 421;
        const capped = /quota|limit|maximum|750/i.test(err.message || '');
        if (fatal || capped || attempt > maxRetries) {
          errors.push({ index: i, message: err.message, status: err.status });
          onProgress({ index: i, total: count, ok: false, error: err.message });
          if (fatal || capped) return { created, errors, stopped: err.message };
          break;
        }
        await sleep(delayMs * Math.pow(2, attempt)); // backoff before retry
      }
    }
    if (i < count - 1) await sleep(delayMs);
  }

  return { created, errors };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { HideMyEmail, bulkCreate };
