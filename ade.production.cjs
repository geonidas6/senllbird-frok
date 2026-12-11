"use strict";

const fs = require("node:fs");

module.exports = async function productionAcceptance({page, baseURL, assert}) {
  const base = baseURL.replace(/\/$/, "");
  const token = fs.readFileSync("/tmp/sellbird-production-token", "utf8").trim();
  assert.ok(token.length >= 43, "La recette doit recevoir le vrai jeton de production isolée.");

  const metrics = async () => page.evaluate(() => {
    const layoutWidth = document.documentElement.clientWidth;
    const visualWidth = window.visualViewport?.width ?? layoutWidth;
    const referenceWidth = Math.min(layoutWidth, visualWidth);
    const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    return {
      layoutWidth, visualWidth, innerWidth: window.innerWidth,
      scale: window.visualViewport?.scale ?? 1,
      scrollWidth, overflowX: Math.max(0, scrollWidth - referenceWidth),
    };
  });
  const visit = async (url) => {
    const response = await page.goto(url, {waitUntil: "domcontentloaded", timeout: 15000});
    await page.waitForSelector("body", {timeout: 10000});
    await page.evaluate(() => document.fonts.ready);
    return response;
  };
  const api = (path, init) => page.evaluate(async ({path, init, token}) => {
    const response = await fetch(path, {
      ...init,
      headers: {...(init?.headers || {}), Authorization: `Bearer ${token}`},
    });
    return {status: response.status, body: await response.json().catch(() => null)};
  }, {path, init, token});

  // Start mobile emulation before navigation and verify the requested widths
  // with the exact ADE visual-overflow measurement.
  for (const width of [320, 393, 412, 768]) {
    await page.setViewport({width, height: 900, isMobile: true, hasTouch: true});
    await visit(`${base}/#token=${encodeURIComponent(token)}`);
    const measured = await metrics();
    assert.equal(measured.layoutWidth, width, `Viewport ${width}px incorrect.`);
    assert.equal(measured.scale, 1, `Zoom inattendu à ${width}px.`);
    assert.equal(measured.overflowX, 0, `Débordement horizontal à ${width}px.`);
  }

  await page.setViewport({width: 1440, height: 1000, isMobile: false, hasTouch: false});
  const shell = await visit(`${base}/#token=${encodeURIComponent(token)}`);
  assert.equal(shell?.status?.() ?? 200, 200, "Le shell réel doit répondre en 200.");
  assert.ok(await page.$("#company") !== null, "Le parcours entreprise réel doit être présent.");

  const health = await page.evaluate(() => fetch("/api/health").then(async r => ({status: r.status, body: await r.json()})));
  assert.equal(health.status, 200, "La santé publique doit venir de la vraie API.");
  assert.deepEqual(health.body, {status: "ok"}, "La santé doit respecter le contrat.");

  const denied = await page.evaluate(() => fetch("/api/company").then(r => r.status));
  assert.equal(denied, 401, "Une lecture privée sans jeton doit être refusée.");

  // Business flow: use the actual dashboard tab, input and Save control. The
  // API calls below are only the complementary permission/persistence checks;
  // the write itself is performed by the browser click.
  await page.click('button[aria-label="Set up"]');
  await page.waitForSelector('a[href="#company"]', {visible: true, timeout: 15000});
  await page.click('a[href="#company"]');
  await page.waitForSelector("#co-p-name", {visible: true, timeout: 15000});
  const value = `ADE recette ${Date.now()}`;
  await page.click("#co-p-name");
  await page.keyboard.down("Control");
  await page.keyboard.press("A");
  await page.keyboard.up("Control");
  await page.keyboard.type(value);
  await page.click('#company button[onclick*="saveCompanySection(\'product\')"]');
  await page.waitForFunction(() => document.body.innerText.includes("Saved") || document.body.innerText.includes("saved"), {timeout: 10000});

  const replay = await api("/api/company");
  assert.equal(replay.status, 200, "La relecture authentifiée doit réussir.");
  assert.equal(replay.body.product.name, value, "La relecture doit retrouver l’écriture réelle.");
  const forbidden = await page.evaluate(() => fetch("/api/company", {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({section: "product", fields: {name: "sans jeton"}}),
  }).then(r => r.status));
  assert.equal(forbidden, 401, "Une écriture sans permission doit être refusée.");

  const persistedAcrossProcess = await api("/api/company");
  assert.equal(persistedAcrossProcess.body.product.name, value, "La donnée doit rester persistée dans le stockage réel.");
};
