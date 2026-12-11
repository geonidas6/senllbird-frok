"use strict";

// Read-only recipe for the installed public URL. The isolated production
// recipe above is the one allowed to write disposable data; this recipe proves
// that the version served by Traefik is the Sellbird build and its API.
module.exports = async function publicAcceptance({page, baseURL, assert}) {
  const response = await page.goto(baseURL, {waitUntil: "domcontentloaded", timeout: 30000});
  assert.ok(response && response.status() === 200, "La page publique doit répondre en 200.");
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.title(), "Sellbird", "La version publique doit être Sellbird.");

  const publicRead = await page.evaluate(async () => {
    const health = await fetch("/api/health");
    const shell = await fetch("/");
    const asset = await fetch("/static/app.js?v=a93b070cde9f");
    const privateRead = await fetch("/api/company");
    return {
      healthStatus: health.status,
      health: await health.json(),
      shellStatus: shell.status,
      assetStatus: asset.status,
      asset: await asset.text(),
      privateStatus: privateRead.status,
    };
  });
  assert.equal(publicRead.healthStatus, 200, "La santé publique vient du vrai service.");
  assert.deepEqual(publicRead.health, {status: "ok"}, "Le contrat de santé est respecté.");
  assert.equal(publicRead.shellStatus, 200, "Le shell public est relisible.");
  assert.equal(publicRead.assetStatus, 200, "L’asset hashé est réellement servi.");
  assert.ok(publicRead.asset.includes("saveCompanySection"), "L’asset est celui de Sellbird.");
  assert.equal(publicRead.privateStatus, 401, "Les données privées restent protégées.");
};
