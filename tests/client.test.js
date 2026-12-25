'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createClient } = require('../scripts/client.js');

test('uses an external local token helper without storing it in the repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingcode-auth-'));
  const helper = path.join(dir, 'token.js');
  fs.writeFileSync(helper, `module.exports.configureToken = () => {
    process.env.PINGCODE_ACCESS_TOKEN = 'test-token';
  };`);
  const previous = {};
  for (const key of ['PINGCODE_ACCESS_TOKEN', 'PINGCODE_CLIENT_ID',
    'PINGCODE_CLIENT_SECRET', 'PINGCODE_TOKEN_CACHE', 'PINGCODE_TOKEN_HELPER']) {
    previous[key] = process.env[key];
    delete process.env[key];
  }
  try {
    process.env.PINGCODE_TOKEN_HELPER = helper;
    assert.equal(createClient().token, 'test-token');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.unlinkSync(helper);
    fs.rmdirSync(dir);
  }
});
