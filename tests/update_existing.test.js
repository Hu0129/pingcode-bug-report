'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { validateUpdate, preserveImageTags, attachmentPlan, updateExisting } =
  require('../scripts/update_existing.js');
const core = require('@metaphorli/pingcode-cli/scripts/core.js');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingcode-update-'));
  const descriptionFile = path.join(dir, 'description.html');
  const logFile = path.join(dir, 'task.log');
  fs.writeFileSync(descriptionFile, '<p>Updated diagnosis</p>', 'utf8');
  fs.writeFileSync(logFile, 'scoped log', 'utf8');
  const input = {
    identifier: 'DEMO-123',
    project: 'DEMO',
    title: '[Import] Incorrect status',
    descriptionFile,
    replaceDescription: true,
    assignee: '测试用户',
    priority: '普通',
    severity: 'P2',
    attachments: [{ path: logFile, title: '任务日志.log' }],
  };
  return {
    input,
    cleanup() {
      fs.unlinkSync(descriptionFile);
      fs.unlinkSync(logFile);
      fs.rmdirSync(dir);
    },
  };
}

test('requires an explicit replacement and preserves existing image tags', () => {
  const f = fixture();
  try {
    assert.throws(() => validateUpdate({ ...f.input, replaceDescription: false }),
      /replaceDescription/);
    const report = validateUpdate(f.input);
    assert.equal(report.identifier, 'DEMO-123');
    const image = '<img src="https://files.example.com/existing.png" alt="evidence" />';
    assert.equal(preserveImageTags(`<p>Old</p>${image}`, `<p>New</p>${image}`),
      `<p>New</p>${image}`);
    assert.match(preserveImageTags(`<p>Old</p>${image}`, '<p>New</p>'), /原有图片.*<img/s);
    assert.equal(attachmentPlan([{ title: '任务日志.log', size: 10 }],
      report.attachments)[0].action, 'skip');
    assert.throws(() => attachmentPlan([{ title: '任务日志.log', size: 11 }],
      report.attachments), /another size/);
  } finally {
    f.cleanup();
  }
});

test('resolves identifier, updates exact fields, retains image, and skips uploads on rerun', async () => {
  const f = fixture();
  const originals = {};
  for (const key of ['cacheUsers', 'cacheWorkItemPriorities', 'cacheWorkItemProperties']) {
    originals[key] = core[key];
  }
  core.cacheUsers = async () => ({ values: [{ user: { id: 'user-1', display_name: '测试用户' } }] });
  core.cacheWorkItemPriorities = async () => ({ values: [{ id: 'priority-1', name: '普通' }] });
  core.cacheWorkItemProperties = async () => ({ values: [{
    id: 'severity', options: [{ _id: 'severity-1', text: 'P2' }],
  }] });
  const image = '<img src="https://files.example.com/existing.png" alt="evidence" />';
  let item = {
    id: 'raw-id-1', title: '暂存', description: `<p>Old</p>${image}`,
    project: { id: 'project-1', identifier: 'DEMO' }, type: { group: 'bug' },
    assignee: null, priority: null, properties: { severity: null },
  };
  const attachments = [];
  let patches = 0;
  let uploads = 0;
  const client = {
    async request(method, endpoint, params, body) {
      if (method === 'POST' && endpoint === '/v2/pjm/workitems/search') {
        return { values: [{
          id: 'raw-id-1', whole_identifier: 'DEMO-123',
          project: { identifier: 'DEMO' }, is_deleted: 0,
        }] };
      }
      if (method === 'GET' && endpoint === '/v2/pjm/workitems/raw-id-1') return item;
      if (method === 'GET' && endpoint === '/v1/attachments') return { values: attachments };
      if (method === 'PATCH' && endpoint === '/v1/project/work_items/raw-id-1') {
        patches += 1;
        item = {
          ...item, title: body.title, description: body.description,
          assignee: { id: body.assignee_id }, priority: { id: body.priority_id },
          properties: { severity: body.properties.severity },
        };
        return item;
      }
      if (method === 'POST' && endpoint === '/v1/attachments') {
        uploads += 1;
        const title = body.get('title');
        attachments.push({ id: `attachment-${uploads}`, title, size: fs.statSync(f.input.attachments[0].path).size });
        return attachments.at(-1);
      }
      throw new Error(`Unexpected request: ${method} ${endpoint}`);
    },
  };
  try {
    const report = validateUpdate(f.input);
    const preview = await updateExisting(client, report, true);
    assert.equal(preview.status, 'preview');
    assert.equal(preview.id, 'raw-id-1');
    assert.equal(preview.attachments[0].action, 'upload');
    assert.equal(patches + uploads, 0);

    const result = await updateExisting(client, report, false);
    assert.equal(result.status, 'updated');
    assert.equal(result.fieldsVerified, true);
    assert.equal(result.attachmentsVerified, true);
    assert.equal(patches, 1);
    assert.equal(uploads, 1);
    assert.match(item.description, /existing\.png/);
    assert.equal(item.assignee.id, 'user-1');

    const second = await updateExisting(client, report, false);
    assert.equal(second.patchNeeded, false);
    assert.equal(second.attachments[0].action, 'skip');
    assert.equal(patches, 1);
    assert.equal(uploads, 1);
  } finally {
    for (const [key, value] of Object.entries(originals)) core[key] = value;
    f.cleanup();
  }
});

test('reports a partial upload without an automatic retry', async () => {
  const f = fixture();
  const client = {
    async request(method, endpoint) {
      if (method === 'POST' && endpoint === '/v2/pjm/workitems/search') {
        return { values: [{ id: 'raw-id-1', whole_identifier: 'DEMO-123',
          project: { identifier: 'DEMO' }, is_deleted: 0 }] };
      }
      if (method === 'GET' && endpoint === '/v2/pjm/workitems/raw-id-1') {
        return {
          id: 'raw-id-1', title: f.input.title, description: '<p>Updated diagnosis</p>',
          project: { id: 'project-1', identifier: 'DEMO' }, type: { group: 'bug' },
        };
      }
      if (method === 'GET' && endpoint === '/v1/attachments') return { values: [] };
      if (method === 'POST' && endpoint === '/v1/attachments') throw new Error('upload failed');
      throw new Error(`Unexpected request: ${method} ${endpoint}`);
    },
  };
  try {
    const report = validateUpdate({ ...f.input, assignee: null, priority: null, severity: null });
    const result = await updateExisting(client, report, false);
    assert.equal(result.status, 'partial');
    assert.equal(result.failed.length, 1);
    assert.equal(result.attachmentsVerified, false);
  } finally {
    f.cleanup();
  }
});

test('stops after an uncertain PATCH when read-back does not match', async () => {
  const f = fixture();
  let patches = 0;
  let uploads = 0;
  const client = {
    async request(method, endpoint) {
      if (method === 'POST' && endpoint === '/v2/pjm/workitems/search') {
        return { values: [{ id: 'raw-id-1', whole_identifier: 'DEMO-123',
          project: { identifier: 'DEMO' }, is_deleted: 0 }] };
      }
      if (method === 'GET' && endpoint === '/v2/pjm/workitems/raw-id-1') {
        return {
          id: 'raw-id-1', title: 'Old', description: '<p>Old</p>',
          project: { id: 'project-1', identifier: 'DEMO' }, type: { group: 'bug' },
        };
      }
      if (method === 'GET' && endpoint === '/v1/attachments') return { values: [] };
      if (method === 'PATCH' && endpoint === '/v1/project/work_items/raw-id-1') {
        patches += 1;
        throw new Error('timeout');
      }
      if (method === 'POST' && endpoint === '/v1/attachments') uploads += 1;
      throw new Error(`Unexpected request: ${method} ${endpoint}`);
    },
  };
  try {
    const report = validateUpdate({ ...f.input, assignee: null, priority: null, severity: null });
    await assert.rejects(updateExisting(client, report, false), /Update uncertain/);
    assert.equal(patches, 1);
    assert.equal(uploads, 0);
  } finally {
    f.cleanup();
  }
});
