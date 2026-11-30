const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const repository = require('../dist/repositories/deliveriesRepository');
const storage = require('../dist/services/r2StorageService');
const { registerDeliveryRoutes, moscowTodayKey } = require('../dist/routes/deliveriesRoutes');

const startRoutes = async (context, role = 'worker', shopIds = ['shop_1']) => {
  const app = express();
  app.use((req, _res, next) => { req.ops = { role, shopIds }; next(); });
  registerDeliveryRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
};

const receiptForm = (date = moscowTodayKey(), withPhoto = false) => {
  const form = new FormData();
  form.set('supplierId', 'supplier_1');
  form.set('date', date);
  form.set('receivedAt', `${date}T00:00:00.000Z`);
  if (withPhoto) form.set('photo', new Blob(['invoice'], { type: 'image/jpeg' }), 'invoice.jpg');
  return form;
};

test('delivery board exposes only shop suppliers and their receipts to workers', async (context) => {
  const suppliers = [{ id: 's1', shopId: 'shop_1' }, { id: 's2', shopId: 'shop_2' }];
  const receipts = [{ supplierId: 's1' }, { supplierId: 's2' }];
  context.mock.method(repository, 'listDeliverySuppliers', async () => suppliers);
  context.mock.method(repository, 'listDeliveryReceipts', async () => receipts);
  const range = '/api/deliveries?from=2026-11-01&to=2026-11-30';
  const worker = await startRoutes(context);
  assert.deepEqual(await (await fetch(worker + range)).json(), { suppliers: [suppliers[0]], receipts: [receipts[0]] });
  const unassigned = await startRoutes(context, 'worker', []);
  assert.deepEqual(await (await fetch(unassigned + range)).json(), { suppliers: [], receipts: [] });
  const manager = await startRoutes(context, 'manager', []);
  assert.deepEqual(await (await fetch(manager + range)).json(), { suppliers, receipts });
});

test('workers cannot mark another shop, backdate a receipt, or manage suppliers', async (context) => {
  context.mock.method(repository, 'getDeliverySupplier', async () => ({ id: 'supplier_1', shopId: 'shop_2' }));
  const write = context.mock.method(repository, 'upsertDeliveryReceipt', async () => { throw new Error('Unexpected write'); });
  const base = await startRoutes(context);
  assert.equal((await fetch(`${base}/api/deliveries/receipts`, { method: 'POST', body: receiptForm() })).status, 403);
  assert.equal((await fetch(`${base}/api/deliveries/receipts/supplier_1/2026-11-01/photo`)).status, 403);
  context.mock.method(repository, 'getDeliverySupplier', async () => ({ id: 'supplier_1', shopId: 'shop_1' }));
  assert.equal((await fetch(`${base}/api/deliveries/receipts`, { method: 'POST', body: receiptForm('2026-01-01') })).status, 400);
  for (const [method, path] of [['POST', '/suppliers'], ['PATCH', '/suppliers/supplier_1'], ['DELETE', '/suppliers/supplier_1'], ['DELETE', '/receipts/supplier_1/2026-11-01']]) {
    assert.equal((await fetch(`${base}/api/deliveries${path}`, { method })).status, 403);
  }
  assert.equal(write.mock.callCount(), 0);
});

test('shop marks use server time and preserve the first arrival when adding a photo or retrying', async (context) => {
  context.mock.method(repository, 'getDeliverySupplier', async () => ({ id: 'supplier_1', shopId: 'shop_1' }));
  const write = context.mock.method(repository, 'upsertDeliveryReceipt', async (input) => ({
    receipt: { supplierId: input.supplierId, date: input.date, receivedAt: input.receivedAt, hasInvoicePhoto: !!input.photo },
    replacedPhotoKey: null,
  }));
  const upload = context.mock.method(storage, 'uploadObject', async () => undefined);
  const base = await startRoutes(context);
  const before = Date.now();
  const noPhoto = await fetch(`${base}/api/deliveries/receipts`, { method: 'POST', body: receiptForm() });
  assert.equal(noPhoto.status, 200);
  const initialInput = write.mock.calls[0].arguments[0];
  assert.ok(new Date(initialInput.receivedAt).getTime() >= before);
  assert.equal(initialInput.preserveExisting, true);
  assert.equal(initialInput.photo, undefined);
  const withPhoto = await fetch(`${base}/api/deliveries/receipts`, { method: 'POST', body: receiptForm(moscowTodayKey(), true) });
  assert.equal(withPhoto.status, 200);
  assert.equal((await withPhoto.json()).receipt.hasInvoicePhoto, true);
  assert.equal(write.mock.calls[1].arguments[0].preserveExisting, true);
  assert.equal(write.mock.calls[1].arguments[0].photo.contentType, 'image/jpeg');
  assert.equal(upload.mock.callCount(), 1);
  assert.equal(upload.mock.calls[0].arguments[0].body.toString(), 'invoice');
});

test('failed invoice upload leaves the receipt available for retry', async (context) => {
  context.mock.method(repository, 'getDeliverySupplier', async () => ({ id: 'supplier_1', shopId: 'shop_1' }));
  context.mock.method(storage, 'uploadObject', async () => { throw new Error('Storage unavailable'); });
  const write = context.mock.method(repository, 'upsertDeliveryReceipt', async () => { throw new Error('Unexpected write'); });
  const base = await startRoutes(context);
  const response = await fetch(`${base}/api/deliveries/receipts`, { method: 'POST', body: receiptForm(moscowTodayKey(), true) });
  assert.equal(response.status, 503);
  assert.equal(write.mock.callCount(), 0);
});

test('managers retain timestamp editing and staff can download their shop invoice', async (context) => {
  const write = context.mock.method(repository, 'upsertDeliveryReceipt', async (input) => ({ receipt: input, replacedPhotoKey: null }));
  const manager = await startRoutes(context, 'manager');
  const response = await fetch(`${manager}/api/deliveries/receipts`, { method: 'POST', body: receiptForm('2026-11-01') });
  assert.equal(response.status, 200);
  assert.equal(write.mock.calls[0].arguments[0].receivedAt, '2026-11-01T00:00:00.000Z');
  assert.equal(write.mock.calls[0].arguments[0].preserveExisting, false);
  context.mock.method(repository, 'getDeliverySupplier', async () => ({ shopId: 'shop_1' }));
  context.mock.method(repository, 'getDeliveryReceiptPhoto', async () => ({ key: 'invoice', contentType: 'image/jpeg' }));
  context.mock.method(storage, 'downloadObject', async () => ({ body: Buffer.from('invoice'), contentType: 'image/jpeg' }));
  const worker = await startRoutes(context);
  const photo = await fetch(`${worker}/api/deliveries/receipts/supplier_1/2026-11-01/photo`);
  assert.equal(photo.status, 200);
  assert.equal(await photo.text(), 'invoice');
});

test('Android manager arrivals preserve saved receipts and discard only an unused duplicate upload', async (context) => {
  const write = context.mock.method(repository, 'upsertDeliveryReceipt', async (input) => ({
    receipt: { supplierId: input.supplierId, date: input.date, receivedAt: `${input.date}T04:12:00.000Z`, hasInvoicePhoto: true },
    replacedPhotoKey: null,
    unusedPhotoKey: input.photo.key,
  }));
  const upload = context.mock.method(storage, 'uploadObject', async () => undefined);
  const remove = context.mock.method(storage, 'deleteObject', async () => undefined);
  const manager = await startRoutes(context, 'manager');
  const form = receiptForm(moscowTodayKey(), true);
  form.set('mode', 'arrival');
  const response = await fetch(`${manager}/api/deliveries/receipts`, { method: 'POST', body: form });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).receipt.receivedAt, `${moscowTodayKey()}T04:12:00.000Z`);
  assert.equal(write.mock.calls[0].arguments[0].preserveExisting, true);
  assert.deepEqual(remove.mock.calls.map((call) => call.arguments[0]), [upload.mock.calls[0].arguments[0].key]);
  const expired = receiptForm('2026-01-01');
  expired.set('mode', 'arrival');
  assert.equal((await fetch(`${manager}/api/deliveries/receipts`, { method: 'POST', body: expired })).status, 400);
  assert.equal(write.mock.callCount(), 1);
});
