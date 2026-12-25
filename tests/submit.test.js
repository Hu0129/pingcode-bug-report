'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  validateReport, buildDescription, uploadPublicImage, verifyPublicImage, resolveBody, submit,
} = require('../scripts/submit.js');
const core = require('@metaphorli/pingcode-cli/scripts/core.js');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/0v8AAAAASUVORK5CYII=',
  'base64',
);
const SRC = 'https://atlas.pingcode.com/files/public/image-1';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingcode-bug-'));
  const image = path.join(dir, 'evidence.png');
  fs.writeFileSync(image, PNG);
  const report = {
    project: 'DEMO', title: '[模块] 异常', area: 'backend',
    scene: '<script>', actual: '错误', expected: '正确',
    priority: '最低', severity: 'P3', images: [image],
    links: ['https://example.com/record?a=1&b=2'], materialId: 'DOC-1',
    assignee: '测试用户',
  };
  return { image, report, cleanup() { fs.unlinkSync(image); fs.rmdirSync(dir); } };
}

function mockDictionaries() {
  const originals = {};
  for (const name of ['cacheProjects', 'cacheWorkItemPriorities', 'cacheWorkItemProperties', 'cacheUsers']) {
    originals[name] = core[name];
  }
  core.cacheProjects = async () => ({ values: [{ id: 'project-1', name: '示例项目', identifier: 'DEMO' }] });
  core.cacheWorkItemPriorities = async () => ({ values: [{ id: 'priority-1', name: '最低' }] });
  core.cacheWorkItemProperties = async () => ({ values: [{
    id: 'severity', options: [{ _id: 'severity-1', text: 'P3' }],
  }, { id: 'qianduankaifa' }, { id: 'houduankaifa' }] });
  core.cacheUsers = async () => ({ values: [{
    user: { id: 'user-1', display_name: '测试用户' },
  }] });
  return () => {
    for (const [name, value] of Object.entries(originals)) core[name] = value;
  };
}

test('validates evidence and embeds the native image under the evidence heading', () => {
  const f = fixture();
  try {
    const report = validateReport(f.report);
    assert.equal(report.title, '[后端][模块] 异常');
    const description = buildDescription(report, [{
      file: f.image, url: SRC, originUrl: SRC + '/origin-url', size: PNG.length,
    }]);
    assert.match(description, /&lt;script&gt;/);
    assert.match(description, /证据：<\/strong><\/p><p>截图1/);
    assert.match(description, /<img src="https:\/\/atlas\.pingcode\.com\/files\/public\/image-1"/);
    assert.match(description, /originUrl="https:\/\/atlas\.pingcode\.com\/files\/public\/image-1\/origin-url"/);
    assert.match(description, /DOC-1/);
    assert.match(description, /a=1&amp;b=2/);
    assert.doesNotMatch(description, /上传中/);
    assert.throws(() => validateReport({ ...f.report, area: 'unknown' }), /area must/);
  } finally {
    f.cleanup();
  }
});

test('uploads the original file through the rich-text image endpoint', async () => {
  const f = fixture();
  try {
    const client = {
      async request(method, endpoint, params, form) {
        assert.equal(method, 'POST');
        assert.equal(endpoint, '/v2/public_images');
        assert.ok(form instanceof FormData);
        assert.equal(form.get('file').name, 'evidence.png');
        assert.equal(form.get('file').size, PNG.length);
        return { id: 'image-1', src: SRC, size: PNG.length };
      },
    };
    const result = await uploadPublicImage(client, f.image);
    assert.equal(result.url, SRC);
    assert.equal(result.originUrl, SRC + '/origin-url');
    assert.equal(result.size, PNG.length);
  } finally {
    f.cleanup();
  }
});

test('resolves optional developer fields without adding them to other projects', async () => {
  const f = fixture();
  const restore = mockDictionaries();
  try {
    const noDeveloper = await resolveBody({}, validateReport(f.report));
    assert.deepEqual(noDeveloper.body.properties, { severity: 'severity-1' });
    const backend = await resolveBody({}, validateReport({
      ...f.report, backendDevelopers: ['测试用户'],
    }));
    assert.deepEqual(backend.body.properties.houduankaifa, ['user-1']);
    assert.throws(() => validateReport({
      ...f.report, frontendDevelopers: ['测试用户'],
    }), /conflict with backend area/);
  } finally {
    restore();
    f.cleanup();
  }
});

test('verifies image bytes with a temporary token without saving that token', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url.host, 'atlas.pingcode.com');
    assert.equal(url.searchParams.get('token'), 'temporary-token');
    return new Response(PNG, { headers: { 'content-type': 'image/jpeg' } });
  };
  try {
    assert.equal(await verifyPublicImage(SRC, 'temporary-token'), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('stops before work-item creation when rich-text image upload fails', async () => {
  const f = fixture();
  const restore = mockDictionaries();
  let creates = 0;
  const client = {
    async request(method, endpoint) {
      if (endpoint === '/v2/pjm/workitems/search') return { values: [] };
      if (endpoint === '/v2/public_images') throw new Error('upload denied');
      if (endpoint === '/v1/project/work_items') creates += 1;
      throw new Error(`Unexpected request: ${method} ${endpoint}`);
    },
  };
  try {
    await assert.rejects(submit(client, validateReport(f.report), false), /upload denied/);
    assert.equal(creates, 0);
  } finally {
    restore();
    f.cleanup();
  }
});

test('creates one bug with a native inline image and verifies the saved result', async () => {
  const f = fixture();
  const restore = mockDictionaries();
  let creates = 0;
  let createdDescription = '';
  const client = {
    async request(method, endpoint, params, body) {
      if (method === 'POST' && endpoint === '/v2/pjm/workitems/search') return { values: [] };
      if (method === 'POST' && endpoint === '/v2/public_images') {
        return { id: 'image-1', src: SRC, size: PNG.length };
      }
      if (method === 'POST' && endpoint === '/v1/project/work_items') {
        creates += 1;
        createdDescription = body.description;
        return { id: 'item-1', identifier: 'DEMO-TEST' };
      }
      if (method === 'GET' && endpoint === '/v2/pjm/workitems/item-1') {
        assert.equal(params.include_public_image_token, 'description');
        return {
          id: 'item-1', priority: { id: 'priority-1' }, assignee: { id: 'user-1' },
          properties: { severity: 'severity-1' },
          description: createdDescription, public_image_token: 'temporary-token',
        };
      }
      throw new Error(`Unexpected request: ${method} ${endpoint}`);
    },
  };
  try {
    const report = validateReport(f.report);
    const preview = await submit(client, report, true);
    assert.equal(preview.imageUpload, '/v2/public_images');
    assert.equal(creates, 0);
    const result = await submit(client, report, false, {
      verifyImage: async (src, token) => src === SRC && token === 'temporary-token',
    });
    assert.equal(result.status, 'created');
    assert.equal(result.identifier, 'DEMO-TEST');
    assert.equal(result.inlineVerified, true);
    assert.equal(result.imageReadable, true);
    assert.equal(result.images[0].id, 'image-1');
    assert.match(createdDescription, /<img src=/);
    assert.doesNotMatch(createdDescription, /base64,/);
    assert.equal(creates, 1);
  } finally {
    restore();
    f.cleanup();
  }
});
