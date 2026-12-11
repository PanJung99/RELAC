require('reflect-metadata');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Bonjour } = require('bonjour-service');
const { DiscoveryService, defaultRouteAddress } = require('../dist/discovery.service');
const { InstanceController } = require('../dist/instance.controller');

test('publishes a discoverable service with a reachable identity endpoint', { timeout: 15000 }, async t => {
  const discovery = new DiscoveryService();
  const controller = new InstanceController(discovery);
  const server = createServer((request, response) => {
    if (request.url !== '/api/instance') { response.writeHead(404).end(); return; }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(controller.getInstance()));
  });
  server.listen(0, '0.0.0.0'); await once(server, 'listening');
  const port = server.address().port;
  const address = await defaultRouteAddress();
  const browser = new Bonjour({ interface: address, bind: '0.0.0.0' });
  const found = browser.find({ type: 'relac', protocol: 'tcp' });
  t.after(async () => {
    found.stop(); browser.destroy();
    await discovery.onModuleDestroy();
    await new Promise(resolve => server.close(resolve));
  });
  const resolved = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('mDNS discovery timed out')), 10000);
    found.on('up', service => {
      if (service.txt.instance !== discovery.instance.instanceId) return;
      clearTimeout(timeout); resolve(service);
    });
  });
  await discovery.start(port);
  const service = await resolved;
  assert.equal(service.port, port);
  assert.equal(service.txt.application, 'relac');
  assert.equal(service.txt.protocol, '1');
  assert.deepEqual(service.addresses, [address]);
  assert.equal(service.referer.address, address);
  const response = await fetch(`http://${address}:${service.port}/api/instance`);
  const identity = await response.json();
  assert.equal(identity.instanceId, service.txt.instance);
  assert.equal(identity.application, 'relac');
  assert.equal(identity.protocolVersion, 1);
  assert.ok(service.addresses.length);
});
