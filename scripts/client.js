'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('@metaphorli/pingcode-cli/scripts/core.js');

function createClient() {
  const hasCredentials = process.env.PINGCODE_ACCESS_TOKEN || process.env.PINGCODE_CLIENT_ID ||
    process.env.PINGCODE_CLIENT_SECRET || process.env.PINGCODE_TOKEN_CACHE;
  if (!hasCredentials) {
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const legacyHelper = path.join(codexHome, 'mcp', 'pingcode-cli', 'token.js');
    const helper = process.env.PINGCODE_TOKEN_HELPER || legacyHelper;
    const defaultCache = path.join(os.homedir(), '.cache', 'pingcode', 'token.json');
    if ((process.env.PINGCODE_TOKEN_HELPER || !fs.existsSync(defaultCache)) && fs.existsSync(helper)) {
      const loaded = require(path.resolve(helper));
      if (typeof loaded.configureToken !== 'function') {
        throw new Error('PINGCODE_TOKEN_HELPER must export configureToken()');
      }
      loaded.configureToken();
    }
  }
  return new core.PingCodeClient({
    token: process.env.PINGCODE_ACCESS_TOKEN,
    client_id: process.env.PINGCODE_CLIENT_ID,
    client_secret: process.env.PINGCODE_CLIENT_SECRET,
    base_url: process.env.PINGCODE_BASE_URL,
    grant_type: process.env.PINGCODE_GRANT_TYPE || 'auto',
    token_cache: process.env.PINGCODE_TOKEN_CACHE,
    workspace_cache: process.env.PINGCODE_WORKSPACE_CACHE || null,
  });
}

module.exports = { createClient };
