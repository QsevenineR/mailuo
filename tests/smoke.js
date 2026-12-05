const assert = require('node:assert/strict');
const fs = require('node:fs');
const directory = process.argv[2];
const { main } = require(directory + '/index.js');
const { progress } = require(directory + '/follows.js');

async function check() {
  const status = await main({ httpMethod: 'GET', queryStringParameters: { account: 'inbox' } });
  assert.equal(status.statusCode, 200);
  assert.equal(JSON.parse(status.body).signedIn, false);
  assert.equal(progress({ nodes: [], revisionChanges: [] }, undefined, 100), undefined);
  const node = { id: 'final', title: '公布决赛结果' };
  assert.deepEqual(progress({ nodes: [node], revisionChanges: [{ op: 'add', node: node.id }] }, undefined, 100),
    { at: 100, node: node.id, title: node.title });

  const live = require(directory + '/live.js');
  live.storage = async () => ({ topics: [] });
  const home = await main({ httpMethod: 'GET', queryStringParameters: {} });
  assert.equal(home.statusCode, 200);
  assert.ok(home.body.includes('id="sky"'));
  assert.ok(!home.body.includes('=BOOTSTRAP,'));
  assert.ok(fs.existsSync(directory + '/explorer.html'));
}

check().catch(error => { console.error(error); process.exitCode = 1; });
