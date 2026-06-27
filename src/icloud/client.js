'use strict';

/**
 * Minimal client for iCloud's unofficial web API.
 *
 * Authentication is cookie-based: you supply the cookies from a logged-in
 * icloud.com session (exactly what the official web app and the popular
 * browser extension rely on). We exchange those cookies at the `setup`
 * service for the account's `dsid` and the per-account `premiummailsettings`
 * webservice URL, then sign every subsequent request with the same cookies.
 */

const DEFAULTS = {
  // setup.icloud.com.cn for Chinese accounts; the standard endpoint works for
  // the vast majority of accounts.
  setupUrl: 'https://setup.icloud.com/setup/ws/1',
  // These mirror the values the iCloud web app sends. They are intentionally
  // overridable because Apple bumps the build numbers over time.
  clientBuildNumber: '2522Project35',
  clientMasteringNumber: '2522B2',
};

function newClientId() {
  // iCloud expects an uppercased UUID for clientId.
  return (globalThis.crypto?.randomUUID?.() ?? require('crypto').randomUUID()).toUpperCase();
}

class ICloudError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.name = 'ICloudError';
    this.status = status;
    this.body = body;
  }
}

class ICloudClient {
  /**
   * @param {string} cookie  Raw `Cookie:` header value copied from a logged-in
   *                         icloud.com session.
   * @param {object} [opts]
   */
  constructor(cookie, opts = {}) {
    if (!cookie || typeof cookie !== 'string') {
      throw new ICloudError('A non-empty iCloud cookie string is required.');
    }
    this.cookie = cookie.trim();
    this.setupUrl = opts.setupUrl || DEFAULTS.setupUrl;
    this.clientBuildNumber = opts.clientBuildNumber || DEFAULTS.clientBuildNumber;
    this.clientMasteringNumber = opts.clientMasteringNumber || DEFAULTS.clientMasteringNumber;
    this.clientId = opts.clientId || newClientId();

    this.dsid = null;
    this.webservices = null;
  }

  /** Common query params iCloud expects on web-service calls. */
  _params(extra = {}) {
    const params = {
      clientBuildNumber: this.clientBuildNumber,
      clientMasteringNumber: this.clientMasteringNumber,
      clientId: this.clientId,
      ...extra,
    };
    if (this.dsid) params.dsid = this.dsid;
    return new URLSearchParams(params).toString();
  }

  _headers(extra = {}) {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://www.icloud.com',
      Referer: 'https://www.icloud.com/',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
        '(KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      Cookie: this.cookie,
      ...extra,
    };
  }

  async _request(method, url, { body, headers } = {}) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: this._headers(headers),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new ICloudError(`Network error calling iCloud: ${err.message}`);
    }

    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }

    if (res.status === 401 || res.status === 421) {
      throw new ICloudError(
        'iCloud rejected the session (401/421). Your cookies are missing, expired, ' +
          'or not authorized — re-export them from a logged-in icloud.com tab.',
        { status: res.status, body: json }
      );
    }
    if (!res.ok) {
      throw new ICloudError(`iCloud returned HTTP ${res.status}.`, {
        status: res.status,
        body: json,
      });
    }
    return json;
  }

  /**
   * Exchange cookies for the account dsid + webservice URLs. Must be called
   * before any HME operation. Idempotent.
   */
  async authenticate() {
    const url = `${this.setupUrl}/validate?${this._params()}`;
    const json = await this._request('POST', url);

    const dsid = json?.dsInfo?.dsid;
    const webservices = json?.webservices;
    if (!dsid || !webservices) {
      throw new ICloudError(
        'Authenticated request succeeded but iCloud did not return account ' +
          'info. The cookies are probably for a logged-out session.',
        { body: json }
      );
    }

    this.dsid = String(dsid);
    this.webservices = webservices;

    const pms = webservices.premiummailsettings;
    if (!pms?.url) {
      throw new ICloudError(
        'This account has no Hide My Email service. It requires an active ' +
          'iCloud+ subscription.',
        { body: json }
      );
    }
    if (pms.status && pms.status !== 'active') {
      throw new ICloudError(`Hide My Email service status is "${pms.status}".`, {
        body: json,
      });
    }

    this.premiumMailUrl = pms.url;
    this.accountEmail = json?.dsInfo?.appleId || json?.dsInfo?.primaryEmail || null;
    return { dsid: this.dsid, email: this.accountEmail, premiumMailUrl: this.premiumMailUrl };
  }

  _pmsUrl(path) {
    if (!this.premiumMailUrl) {
      throw new ICloudError('Call authenticate() before HME operations.');
    }
    return `${this.premiumMailUrl}${path}?${this._params()}`;
  }

  pms(method, path, body) {
    return this._request(method, this._pmsUrl(path), { body });
  }
}

module.exports = { ICloudClient, ICloudError, DEFAULTS, newClientId };
