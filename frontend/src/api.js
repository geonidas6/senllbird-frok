/**
 * Small, same-origin and typed-by-contract client for the Sellbird API.
 * The existing dashboard keeps its mature UI code in sellbird/web; this
 * module is the integration boundary used by new production-facing code.
 */

/** @typedef {{status: "ok"}} Health */
/** @typedef {{section: string, fields: Record<string, unknown>}} CompanyUpdate */
/** @typedef {{entry: string, ideas?: string[]}} OfferUpdate */

export class SellbirdApi {
  /** @param {{fetch?: typeof fetch, token?: string}} [options] */
  constructor(options = {}) {
    this.fetchImpl = options.fetch || globalThis.fetch.bind(globalThis);
    this.token = options.token || "";
  }

  /** @param {string} path @param {RequestInit} [init] */
  async request(path, init = {}) {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
      throw new TypeError("Sellbird API paths must be same-origin absolute paths");
    }
    const headers = new Headers(init.headers || {});
    if (this.token) headers.set("Authorization", `Bearer ${this.token}`);
    const response = await this.fetchImpl(new URL(path, globalThis.location?.origin || "http://localhost"), {
      ...init, headers, credentials: "omit", mode: "same-origin", redirect: "error",
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(body?.message || "Sellbird API request failed"), {status: response.status, body});
    return body;
  }

  /** @returns {Promise<Health>} */
  health() { return this.request("/api/health"); }
  /** @returns {Promise<Record<string, unknown>>} */
  company() { return this.request("/api/company"); }
  /** @param {CompanyUpdate} update */
  saveCompany(update) { return this.request("/api/company", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(update)}); }
  /** @param {OfferUpdate} update */
  saveOffer(update) { return this.request("/api/offer", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(update)}); }
}
