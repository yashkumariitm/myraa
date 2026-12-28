import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'os';
import path from 'path';
import { RunTelemetryManager } from './runTelemetry.ts';
import { ShopperManager, validateShopperHost } from './shopper.ts';

test('validateShopperHost allows only https amazon.in and flipkart.com', () => {
  assert.deepEqual(validateShopperHost('https://www.amazon.in/dp/B09G9BL5CP'), {
    ok: true,
    site: 'amazon',
  });
  assert.deepEqual(validateShopperHost('https://www.flipkart.com/item/p/itm123'), {
    ok: true,
    site: 'flipkart',
  });
  assert.equal(validateShopperHost('http://www.amazon.in/dp/123').ok, false);
  assert.equal(validateShopperHost('https://evil.example/dp/123').ok, false);
});

test('ShopperManager enforces explicit user confirmation before Add to Cart', async () => {
  const telemetry = new RunTelemetryManager({
    runsDir: path.join(os.tmpdir(), `myraa_shop_test_${Date.now()}`),
    broadcast: () => {},
  });
  const events: Array<Record<string, unknown>> = [];
  const mgr = new ShopperManager({
    pythonBin: 'python3',
    scriptPath: 'scripts/macos_shopper.py',
    telemetry,
    broadcast: (evt) => events.push(evt),
  });

  const res = await mgr.confirmAddToCart({
    url: 'https://www.amazon.in/dp/B09G9BL5CP',
    confirmed: false,
    title: 'Sample Headphones',
    price: '₹1,999',
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'awaiting_confirmation');
  assert.equal(res.pendingConfirmation?.url, 'https://www.amazon.in/dp/B09G9BL5CP');
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'shopper_update');
  mgr.close();
});
