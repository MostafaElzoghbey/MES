import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attachLogTail,
  authedFetch,
  loginAppUser,
  loginSuperuser,
  waitForHealth,
} from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18103;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_prod_details_test");
const PD_URL = `${BASE_URL}/api/collections/productionDetails/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;
const REL_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const SETS_URL = `${BASE_URL}/api/collections/accountsSets/records`;
const LINES_URL = `${BASE_URL}/api/collections/productionLines/records`;

test("PocketBase productionDetails refined schema, output types, linked packaging, and guards", async (t) => {
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });

  const pbBin = path.join(ROOT, "backend", "pocketbase");
  const commonFlags = [
    `--dir=${TEST_DATA_DIR}`,
    `--migrationsDir=${path.join(ROOT, "backend", "pb_migrations")}`,
    `--hooksDir=${path.join(ROOT, "backend", "pb_hooks")}`,
  ];

  const seedSuperuser = spawnSync(
    pbBin,
    ["superuser", "upsert", "test@local.test", "1234567890", ...commonFlags],
    { stdio: "ignore" }
  );
  assert.equal(seedSuperuser.status, 0);

  const pb = spawn(
    pbBin,
    [
      "serve",
      `--http=127.0.0.1:${TEST_PORT}`,
      ...commonFlags,
      `--publicDir=${path.join(ROOT, "frontend")}`,
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DISPLAY: "",
        WAYLAND_DISPLAY: "",
        DBUS_SESSION_BUS_ADDRESS: "",
        BROWSER: "true",
      },
    }
  );

  const readLog = attachLogTail(pb);

  t.after(() => {
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth(BASE_URL, 10000, readLog);

  // Collection rules now require an authenticated request, so this suite talks
  // to the API exactly the way the app does: signed in.
  const apiFetch = authedFetch(await loginAppUser(BASE_URL));

  // 1. Frontend assets served
  for (const urlPath of [
    "/js/services/productionDetailsService.js",
    "/js/pages/productionDetailsPage.js",
  ]) {
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `${urlPath} should be served`);
  }

  // 2. Seeded recipes migrated cleanly: no production_line field, outputs backfilled with output_type
  const seededJson = await (await apiFetch(`${PD_URL}?perPage=50&sort=name`)).json();
  assert.ok(seededJson.totalItems >= 2, "Seeded productionDetails recipes should exist");
  const seededCheese = seededJson.items.find((r) => r.name === "جبن أبيض طازج 500 جم");
  assert.ok(seededCheese);
  assert.equal("production_line" in seededCheese, false, "production_line must be removed from schema");
  assert.equal(seededCheese.output_items[0].output_type, "منتج أساسي");

  const [accountsJson, setsJson, itemsJson, unitsJson, relsJson, linesJson] = await Promise.all([
    apiFetch(`${ACCOUNTS_URL}?perPage=100`).then((r) => r.json()),
    apiFetch(`${SETS_URL}?perPage=100`).then((r) => r.json()),
    apiFetch(`${ITEMS_URL}?perPage=100`).then((r) => r.json()),
    apiFetch(`${UNITS_URL}?perPage=100`).then((r) => r.json()),
    apiFetch(`${REL_URL}?perPage=100`).then((r) => r.json()),
    apiFetch(`${LINES_URL}?perPage=100`).then((r) => r.json()),
  ]);

  const cusSet = setsJson.items.find((s) => s.name === "عميل");
  const mainWh = accountsJson.items.find((a) => a.name === "مخزن الخامات والتعبئة الرئيسي");
  const lineWh = accountsJson.items.find((a) => a.name === "مخزن تشغيل خط الجبن الأبيض");
  const fgWh = accountsJson.items.find((a) => a.name === "مخزن المنتج التام - ثلاجة التبريد");
  const opAcc = accountsJson.items.find((a) => a.name === "حساب تشغيل خط الجبن الأبيض");
  const customerAcc = accountsJson.items.find((a) => a.account_set === cusSet.id);

  const milkItem = itemsJson.items.find((i) => i.name === "لبن جاموسي خام");
  const milkRel = relsJson.items.find((r) => r.item === milkItem.id);
  const cheeseItem = itemsJson.items.find((i) => i.name === "جبن قريش 1 كجم");
  const whiteCheeseItem = itemsJson.items.find((i) => i.name === "جبن أبيض طازج 500 جم");
  const pkgItem = itemsJson.items.find((i) => i.name === "أكياس تغليف فاكيوم 1 كجم");
  const kgUnit = unitsJson.items.find((u) => u.name === "كيلو");
  const pieceUnit = unitsJson.items.find((u) => u.name === "قطعة");
  const bagUnit = unitsJson.items.find((u) => u.name === "كيس");
  const tempLineRes = await apiFetch(LINES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "خط اختبار مؤقت", is_active: true }),
  });
  assert.equal(tempLineRes.status, 200);
  const tempLine = await tempLineRes.json();

  // Ensure unit relation exists for cheeseItem & pkgItem
  const cheeseBaseRel = relsJson.items.find((r) => r.item === cheeseItem.id && r.is_base);
  if (cheeseBaseRel) {
    const patchCheeseRel = await apiFetch(`${REL_URL}/${cheeseBaseRel.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unit: kgUnit.id, wholesale_price: 90 }),
    });
    assert.equal(patchCheeseRel.status, 200);
  } else {
    const createCheeseRel = await apiFetch(REL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item: cheeseItem.id,
        unit: kgUnit.id,
        is_base: false,
        conversion_factor: 1,
        wholesale_price: 90,
      }),
    });
    assert.equal(createCheeseRel.status, 200);
  }

  const pkgRelRes = await apiFetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: pkgItem.id,
      unit: bagUnit.id,
      is_base: false,
      conversion_factor: 1,
      purchase_price: 2.5,
    }),
  });
  assert.equal(pkgRelRes.status, 200);
  const pkgRel = await pkgRelRes.json();

  // 3. Reject invalid output_type, packaging missing target_output_item, and disallowed warehouse set
  const badOutputTypeRes = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وصفة تصنيف غير صالح",
      input_items: [{ item: milkItem.id, unit: milkRel.unit, default_quantity: 10, from_account: mainWh.id, to_account: lineWh.id }],
      output_items: [{ item: cheeseItem.id, unit: kgUnit.id, output_type: "وسيط", default_quantity: 10, from_account: opAcc.id, to_account: fgWh.id }],
    }),
  });
  assert.equal(badOutputTypeRes.status, 400);

  const missingPkgTargetRes = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وصفة تعبئة غير مربوطة",
      input_items: [{ item: milkItem.id, unit: milkRel.unit, default_quantity: 10, from_account: mainWh.id, to_account: lineWh.id }],
      output_items: [{ item: cheeseItem.id, unit: kgUnit.id, output_type: "منتج أساسي", default_quantity: 10, from_account: opAcc.id, to_account: fgWh.id }],
      packaging_items: [{ item: pkgItem.id, unit: bagUnit.id, default_quantity: 1, from_account: mainWh.id, to_account: lineWh.id }],
    }),
  });
  assert.equal(missingPkgTargetRes.status, 400);

  const wrongSetRes = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وصفة حساب غير مسموح",
      input_items: [{ item: milkItem.id, unit: milkRel.unit, default_quantity: 10, from_account: mainWh.id, to_account: customerAcc.id }],
      output_items: [{ item: cheeseItem.id, unit: kgUnit.id, default_quantity: 10, from_account: opAcc.id, to_account: fgWh.id }],
    }),
  });
  assert.equal(wrongSetRes.status, 400);

  // 4. Create multi-output recipe (1 main + 1 sub) with per-unit packaging linked explicitly to output #1
  const createRes = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  جبن   قريش  ثنائي  المخرجات ",
      input_items: [
        { item: milkItem.id, unit: milkRel.unit, default_quantity: 10, from_account: mainWh.id, to_account: lineWh.id },
      ],
      output_items: [
        { item: cheeseItem.id, unit: kgUnit.id, output_type: "منتج أساسي", default_quantity: 18, from_account: opAcc.id, to_account: fgWh.id },
        { item: whiteCheeseItem.id, unit: pieceUnit.id, output_type: "منتج فرعي", default_quantity: 4, from_account: opAcc.id, to_account: fgWh.id },
      ],
      packaging_items: [
        {
          item: pkgItem.id,
          unit: bagUnit.id,
          target_output_item: cheeseItem.id,
          target_output_unit: kgUnit.id,
          default_quantity: 1,
          from_account: mainWh.id,
          to_account: lineWh.id,
        },
      ],
      tone: "production",
      notes: "  وصفة   أساسية  ",
      is_active: true,
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.name, "جبن قريش ثنائي المخرجات");
  assert.equal(created.output_items.length, 2);
  assert.equal(created.output_items[0].output_type, "منتج أساسي");
  assert.equal(created.output_items[1].output_type, "منتج فرعي");
  assert.equal(created.packaging_items[0].target_output_item, cheeseItem.id);
  assert.equal(created.packaging_items[0].target_output_unit, kgUnit.id);
  assert.ok(created.input_operation_type, "input_operation_type relation should be stored dynamically");
  assert.ok(created.output_operation_type, "output_operation_type relation should be stored dynamically");

  // 5. productionLines is decoupled and deletes freely; items/units/relations/accounts/operationTypes remain guarded
  const opTypesUrl = `${BASE_URL}/api/collections/operationTypes/records`;
  assert.equal((await apiFetch(`${opTypesUrl}/${created.input_operation_type}`, { method: "DELETE" })).status, 400);
  assert.equal((await apiFetch(`${LINES_URL}/${tempLine.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${ITEMS_URL}/${cheeseItem.id}`, { method: "DELETE" })).status, 400);
  assert.equal((await apiFetch(`${UNITS_URL}/${bagUnit.id}`, { method: "DELETE" })).status, 400);
  assert.equal((await apiFetch(`${REL_URL}/${pkgRel.id}`, { method: "DELETE" })).status, 400);
  assert.equal((await apiFetch(`${ACCOUNTS_URL}/${fgWh.id}`, { method: "DELETE" })).status, 400);

  // 6. Changing section operation type must revalidate existing account pairs
  const customOpRes = await apiFetch(opTypesUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "نوع عملية مقيد للاختبار",
      tone: "issue",
      allowed_from_sets: [cusSet.id],
      allowed_to_sets: [cusSet.id],
      is_active: true,
    }),
  });
  assert.equal(customOpRes.status, 200);
  const restrictedOp = await customOpRes.json();

  const badOpSwapRes = await apiFetch(`${PD_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      input_operation_type: restrictedOp.id,
    }),
  });
  assert.equal(badOpSwapRes.status, 400, "Changing input_operation_type must reject incompatible existing accounts");

  // 7. Reject newly added line using an inactive unit
  const inactiveUnitRes = await apiFetch(UNITS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "وحدة معطلة اختبار", is_active: false }),
  });
  assert.equal(inactiveUnitRes.status, 200);
  const inactiveUnit = await inactiveUnitRes.json();
  const inactiveUnitRelRes = await apiFetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: pkgItem.id,
      unit: inactiveUnit.id,
      is_base: false,
      conversion_factor: 1,
    }),
  });
  assert.equal(inactiveUnitRelRes.status, 200);
  const inactiveUnitRel = await inactiveUnitRelRes.json();
  const badInactiveUnitRecipe = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وصفة بوحدة معطلة",
      input_items: [{ item: pkgItem.id, unit: inactiveUnit.id, default_quantity: 1, from_account: mainWh.id, to_account: lineWh.id }],
      output_items: [{ item: cheeseItem.id, unit: kgUnit.id, default_quantity: 1, from_account: opAcc.id, to_account: fgWh.id }],
    }),
  });
  assert.equal(badInactiveUnitRecipe.status, 400, "New recipe line using inactive unit must be rejected");

  // 7b. Omitting is_active on create defaults the new recipe to active (true)
  const defaultActiveRes = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وصفة مفعلة افتراضيا للاختبار",
      input_items: [{ item: milkItem.id, unit: milkRel.unit, default_quantity: 1, from_account: mainWh.id, to_account: lineWh.id }],
      output_items: [{ item: cheeseItem.id, unit: kgUnit.id, output_type: "منتج أساسي", default_quantity: 1, from_account: opAcc.id, to_account: fgWh.id }],
      packaging_items: [],
    }),
  });
  const defaultActiveBody = await defaultActiveRes.text();
  assert.equal(defaultActiveRes.status, 200, `Recipe created without is_active should succeed: ${defaultActiveBody}`);
  const defaultActiveCreated = JSON.parse(defaultActiveBody);
  assert.equal(defaultActiveCreated.is_active, true, "Recipe created without is_active must default to true");

  // 7c. Explicit is_active: false on create is respected
  const explicitInactiveRes = await apiFetch(PD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وصفة معطلة صراحة للاختبار",
      is_active: false,
      input_items: [{ item: milkItem.id, unit: milkRel.unit, default_quantity: 1, from_account: mainWh.id, to_account: lineWh.id }],
      output_items: [{ item: cheeseItem.id, unit: kgUnit.id, output_type: "منتج أساسي", default_quantity: 1, from_account: opAcc.id, to_account: fgWh.id }],
      packaging_items: [],
    }),
  });
  assert.equal(explicitInactiveRes.status, 200);
  const explicitInactiveCreated = await explicitInactiveRes.json();
  assert.equal(explicitInactiveCreated.is_active, false, "Explicit is_active: false must be preserved");

  // 8. Clean up test fixtures
  assert.equal((await apiFetch(`${PD_URL}/${explicitInactiveCreated.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${PD_URL}/${defaultActiveCreated.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${PD_URL}/${created.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${REL_URL}/${pkgRel.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${REL_URL}/${inactiveUnitRel.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${UNITS_URL}/${inactiveUnit.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await apiFetch(`${opTypesUrl}/${restrictedOp.id}`, { method: "DELETE" })).status, 204);
});
