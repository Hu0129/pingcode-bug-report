'use strict';

const fs = require('node:fs');
const path = require('node:path');

const core = require('@metaphorli/pingcode-cli/scripts/core.js');

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`);
  return value.trim();
}

function existingFile(value, label) {
  const file = requiredText(value, label);
  if (!path.isAbsolute(file)) throw new Error(`${label} must be an absolute path`);
  const resolved = path.resolve(file);
  if (!fs.statSync(resolved).isFile()) throw new Error(`${label} must be a file`);
  return resolved;
}

function validateUpdate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Update must be an object');
  const report = {
    identifier: requiredText(raw.identifier, 'identifier'),
    project: requiredText(raw.project, 'project'),
    title: requiredText(raw.title, 'title'),
    descriptionFile: existingFile(raw.descriptionFile, 'descriptionFile'),
    assignee: raw.assignee ? requiredText(raw.assignee, 'assignee') : null,
    priority: raw.priority ? requiredText(raw.priority, 'priority') : null,
    severity: raw.severity ? requiredText(raw.severity, 'severity') : null,
  };
  if (!/^[A-Z][A-Z0-9]{1,9}-\d+$/.test(report.identifier)) {
    throw new Error('identifier must look like DEMO-123');
  }
  if (raw.replaceDescription !== true) {
    throw new Error('replaceDescription: true is required for an existing description');
  }
  if (!Array.isArray(raw.attachments || [])) throw new Error('attachments must be an array');
  report.attachments = (raw.attachments || []).map((entry, index) => ({
    file: existingFile(entry.path, `attachments[${index}].path`),
    title: requiredText(entry.title || path.basename(entry.path), `attachments[${index}].title`),
  }));
  const titles = report.attachments.map((entry) => entry.title);
  if (new Set(titles).size !== titles.length) throw new Error('Attachment titles must be unique');
  return report;
}

function unique(items, label, predicate) {
  const matches = items.filter(predicate);
  if (matches.length !== 1) throw new Error(`${label} resolved to ${matches.length} matches`);
  return matches[0];
}

function preserveImageTags(previous, replacement) {
  const images = String(previous || '').match(/<img\b[^>]*>/gi) || [];
  const missing = images.filter((tag) => !replacement.includes(tag));
  return replacement + (missing.length ? '<p><strong>原有图片：</strong></p>' + missing.join('') : '');
}

async function resolveExisting(client, report) {
  const result = await client.request('POST', '/v2/pjm/workitems/search', null, {
    mode: 'query',
    payload: { keywords: report.identifier, page_size: 100, page_index: 0 },
  });
  const summary = unique(core.pageValues(result), 'work item', (item) =>
    item.whole_identifier === report.identifier &&
    [item.project?.identifier, item.project?.name].includes(report.project) &&
    !item.is_deleted);
  const item = await client.request('GET', `/v2/pjm/workitems/${summary.id}`);
  if (item.id !== summary.id ||
      ![item.project?.identifier, item.project?.name].includes(report.project) ||
      item.type?.group !== 'bug') {
    throw new Error('Resolved work item does not match the requested project and bug type');
  }
  return item;
}

async function buildPatch(client, item, report) {
  const body = {
    title: report.title,
    description: preserveImageTags(item.description, fs.readFileSync(report.descriptionFile, 'utf8')),
  };
  if (report.assignee) {
    const people = core.pageValues(await core.cacheUsers(client, item.project.id))
      .map((member) => member.user).filter(Boolean);
    body.assignee_id = unique(people, `assignee ${report.assignee}`, (user) =>
      [user.id, user.name, user.display_name].includes(report.assignee)).id;
  }
  if (report.priority) {
    const priorities = core.pageValues(await core.cacheWorkItemPriorities(client, item.project.id));
    body.priority_id = unique(priorities, `priority ${report.priority}`, (option) =>
      [option.id, option.name].includes(report.priority)).id;
  }
  if (report.severity) {
    const properties = core.pageValues(await core.cacheWorkItemProperties(client, item.project.id, 'bug'));
    const severity = unique(properties, 'severity property', (property) => property.id === 'severity');
    const option = unique(severity.options || [], `severity ${report.severity}`, (value) =>
      [value._id, value.id, value.text].includes(report.severity));
    body.properties = { severity: option._id || option.id };
  }
  return body;
}

function fieldsMatch(item, body) {
  return item.title === body.title &&
    item.description === body.description &&
    (!body.assignee_id || item.assignee?.id === body.assignee_id) &&
    (!body.priority_id || item.priority?.id === body.priority_id) &&
    (!body.properties || item.properties?.severity === body.properties.severity);
}

function attachmentPlan(existing, requested) {
  return requested.map((entry) => {
    const size = fs.statSync(entry.file).size;
    const matches = existing.filter((attachment) => attachment.title === entry.title);
    if (matches.some((attachment) => attachment.size !== size)) {
      throw new Error(`Attachment title exists with another size: ${entry.title}`);
    }
    return { ...entry, size, action: matches.length ? 'skip' : 'upload' };
  });
}

async function updateExisting(client, report, dryRun) {
  const item = await resolveExisting(client, report);
  const body = await buildPatch(client, item, report);
  const principal = { principal_type: 'work_item', principal_id: item.id };
  const before = core.pageValues(await client.request('GET', '/v1/attachments', principal));
  const plan = attachmentPlan(before, report.attachments);
  const result = {
    status: dryRun ? 'preview' : 'updated',
    identifier: report.identifier,
    id: item.id,
    oldTitle: item.title,
    title: body.title,
    patchNeeded: !fieldsMatch(item, body),
    preservedImageTags: (String(item.description || '').match(/<img\b[^>]*>/gi) || []).length,
    attachments: plan.map(({ title, size, action }) => ({ title, size, action })),
  };
  if (dryRun) return result;

  if (result.patchNeeded) {
    try {
      await client.request('PATCH', `/v1/project/work_items/${item.id}`, null, body);
    } catch (error) {
      const saved = await client.request('GET', `/v2/pjm/workitems/${item.id}`);
      if (!fieldsMatch(saved, body)) {
        throw new Error(`Update uncertain; read-back did not match. Stop without retry: ${error.message}`);
      }
    }
  }
  const saved = await client.request('GET', `/v2/pjm/workitems/${item.id}`);
  result.fieldsVerified = fieldsMatch(saved, body);
  if (!result.fieldsVerified) throw new Error('Saved fields did not match; stop before uploading attachments');

  result.uploaded = [];
  result.failed = [];
  for (const entry of plan.filter((part) => part.action === 'upload')) {
    try {
      const form = core.buildFileUploadForm(entry.file, entry.title);
      const attachment = await client.request('POST', '/v1/attachments', principal, form);
      result.uploaded.push({ title: entry.title, id: attachment.id });
    } catch (error) {
      result.failed.push({ title: entry.title, error: error.message });
    }
  }
  const after = core.pageValues(await client.request('GET', '/v1/attachments', principal));
  result.attachmentsVerified = attachmentPlan(after, report.attachments)
    .every((entry) => entry.action === 'skip');
  if (result.failed.length || !result.attachmentsVerified) result.status = 'partial';
  return result;
}

async function main(argv) {
  const inputIndex = argv.indexOf('--input');
  if (inputIndex < 0 || !argv[inputIndex + 1] ||
      (argv.includes('--dry-run') === argv.includes('--submit'))) {
    throw new Error('Usage: node update_existing.js --input report.json (--dry-run | --submit)');
  }
  const report = validateUpdate(JSON.parse(fs.readFileSync(argv[inputIndex + 1], 'utf8')));
  const client = new core.PingCodeClient({
    token: process.env.PINGCODE_ACCESS_TOKEN,
    client_id: process.env.PINGCODE_CLIENT_ID,
    client_secret: process.env.PINGCODE_CLIENT_SECRET,
    base_url: process.env.PINGCODE_BASE_URL,
    grant_type: process.env.PINGCODE_GRANT_TYPE || 'auto',
    token_cache: process.env.PINGCODE_TOKEN_CACHE,
    workspace_cache: process.env.PINGCODE_WORKSPACE_CACHE || null,
  });
  const result = await updateExisting(client, report, argv.includes('--dry-run'));
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'partial') process.exitCode = 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`PingCode existing bug update: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { validateUpdate, preserveImageTags, attachmentPlan, updateExisting, main };
