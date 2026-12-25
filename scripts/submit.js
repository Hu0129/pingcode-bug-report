'use strict';

const fs = require('node:fs');
const path = require('node:path');

const core = require('@metaphorli/pingcode-cli/scripts/core.js');
const { createClient } = require('./client.js');
const AREA_NAMES = { frontend: '前端', backend: '后端', both: '前后端' };
const DEFAULT_DEVELOPER_PROPERTIES = { frontend: 'qianduankaifa', backend: 'houduankaifa' };

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`);
  return value.trim();
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function imageFormatHeader(header) {
  if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpeg';
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function imageFormat(file) {
  const fd = fs.openSync(file, 'r');
  const header = Buffer.alloc(12);
  try {
    fs.readSync(fd, header, 0, 12, 0);
  } finally {
    fs.closeSync(fd);
  }
  const format = imageFormatHeader(header);
  if (format) return format;
  throw new Error(`Unsupported image format: ${path.basename(file)}`);
}

function validateReport(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Report must be an object');
  const report = { ...raw };
  for (const key of ['project', 'title', 'scene', 'actual', 'expected', 'priority', 'severity']) {
    report[key] = requiredText(report[key], key);
  }
  if (!Object.hasOwn(AREA_NAMES, report.area)) throw new Error('area must be frontend, backend, or both');
  if (!Array.isArray(report.images) || report.images.length === 0) throw new Error('At least one image is required');
  report.images = report.images.map((file) => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Image paths must be absolute');
    const full = path.resolve(file);
    const stats = fs.statSync(full);
    if (!stats.isFile() || stats.size === 0) throw new Error(`Empty image: ${full}`);
    imageFormat(full);
    return full;
  });
  report.links = report.links || [];
  if (!Array.isArray(report.links)) throw new Error('links must be an array');
  report.links = report.links.map((value) => {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Evidence links must be HTTP(S) URLs without embedded credentials');
    }
    return url.href;
  });
  report.materialId = report.materialId ? requiredText(report.materialId, 'materialId') : null;
  report.assignee = report.assignee ? requiredText(report.assignee, 'assignee') : null;
  for (const key of ['frontendDevelopers', 'backendDevelopers']) {
    report[key] = report[key] || [];
    if (!Array.isArray(report[key])) throw new Error(`${key} must be an array`);
    report[key] = report[key].map((name) => requiredText(name, key));
  }
  if (report.area === 'frontend' && report.backendDevelopers.length) {
    throw new Error('Backend developers conflict with frontend area');
  }
  if (report.area === 'backend' && report.frontendDevelopers.length) {
    throw new Error('Frontend developers conflict with backend area');
  }
  if (report.developerPropertyIds !== undefined &&
      (!report.developerPropertyIds || typeof report.developerPropertyIds !== 'object' ||
        Array.isArray(report.developerPropertyIds))) {
    throw new Error('developerPropertyIds must be an object');
  }
  report.developerPropertyIds = { ...DEFAULT_DEVELOPER_PROPERTIES,
    ...(report.developerPropertyIds || {}) };
  for (const key of ['frontend', 'backend']) {
    report.developerPropertyIds[key] = requiredText(report.developerPropertyIds[key],
      `developerPropertyIds.${key}`);
  }
  if (report.developerPropertyIds.frontend === report.developerPropertyIds.backend) {
    throw new Error('Developer property IDs must be distinct');
  }
  report.severityPropertyId = report.severityPropertyId ?
    requiredText(report.severityPropertyId, 'severityPropertyId') : 'severity';
  const prefix = `[${AREA_NAMES[report.area]}]`;
  report.title = report.title.startsWith(prefix) ? report.title : prefix + report.title;
  return report;
}

function buildDescription(report, inlineImages = []) {
  const paragraph = (name, text) => `<p><strong>${name}：</strong>${escapeHtml(text)}</p>`;
  const byFile = new Map(inlineImages.map((image) => [image.file, image]));
  const evidence = report.images.map((file, index) => {
    const name = escapeHtml(path.basename(file));
    const image = byFile.get(file);
    if (!image) return `<p>截图${index + 1}：${name}（上传中）</p>`;
    const src = escapeHtml(image.url);
    const origin = image.originUrl ? ` originUrl="${escapeHtml(image.originUrl)}"` : '';
    return `<p>截图${index + 1}：${name}</p>` +
      `<img src="${src}"${origin} alt="${name}" size="${image.size}" style="text-align: center;" />`;
  });
  if (report.materialId) evidence.push(`<p>材料编号：${escapeHtml(report.materialId)}</p>`);
  for (const link of report.links) {
    evidence.push(`<p>链接：<a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`);
  }
  return [
    paragraph('场景', report.scene),
    paragraph('实际', report.actual),
    paragraph('预期', report.expected),
    '<p><strong>证据：</strong></p>',
    ...evidence,
  ].join('');
}

async function uploadPublicImage(client, file) {
  const mime = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }[imageFormat(file)];
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(file)], { type: mime }), path.basename(file));
  const image = await client.request('POST', '/v2/public_images', null, form);
  const url = new URL(image.src);
  if (!image.id || url.protocol !== 'https:' || url.host !== 'atlas.pingcode.com' ||
      url.pathname !== `/files/public/${image.id}` || url.search || url.hash) {
    throw new Error(`Unexpected rich-text image response for ${path.basename(file)}`);
  }
  return {
    file, id: image.id, url: url.href, originUrl: `${url.href}/origin-url`,
    size: image.size || fs.statSync(file).size,
  };
}

async function verifyPublicImage(src, token) {
  if (!token) throw new Error('Work item did not return a public image token');
  const url = new URL(src);
  if (url.protocol !== 'https:' || url.host !== 'atlas.pingcode.com' ||
      !url.pathname.startsWith('/files/public/') || url.search || url.hash) {
    throw new Error('Unexpected rich-text image address');
  }
  url.searchParams.set('token', token);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Rich-text image could not be read');
  }
  const reader = response.body.getReader();
  let header = Buffer.alloc(0);
  try {
    while (header.length < 12) {
      const chunk = await reader.read();
      if (chunk.done) break;
      header = Buffer.concat([header, Buffer.from(chunk.value)]).subarray(0, 12);
    }
  } finally {
    await reader.cancel();
  }
  if (!imageFormatHeader(header)) throw new Error('Rich-text image did not return image bytes');
  return true;
}

function unique(items, label, predicate) {
  const matches = items.filter(predicate);
  if (matches.length !== 1) throw new Error(`${label} resolved to ${matches.length} matches`);
  return matches[0];
}

async function resolveBody(client, report) {
  const projects = core.pageValues(await core.cacheProjects(client));
  const project = unique(projects, 'project', (p) =>
    [p.id, p.identifier, p.name].includes(report.project));
  const projectId = project.id;
  const priorities = core.pageValues(await core.cacheWorkItemPriorities(client, projectId));
  const priority = unique(priorities, 'priority', (p) => [p.id, p.name].includes(report.priority));
  const properties = core.pageValues(await core.cacheWorkItemProperties(client, projectId, 'bug'));
  const severityProperty = unique(properties, 'severity property', (p) =>
    p.id === report.severityPropertyId);
  const severity = unique(severityProperty.options || [], 'severity', (o) =>
    [o._id, o.id, o.text].includes(report.severity));
  const body = {
    title: report.title,
    project_id: projectId,
    type_id: 'bug',
    priority_id: priority.id,
    description: buildDescription(report),
    properties: { [report.severityPropertyId]: severity._id || severity.id },
  };
  const requestedDevelopers = {
    frontend: report.frontendDevelopers,
    backend: report.backendDevelopers,
  };
  if (report.assignee || report.frontendDevelopers.length || report.backendDevelopers.length) {
    const people = core.pageValues(await core.cacheUsers(client, projectId))
      .map((member) => member.user).filter(Boolean);
    const userId = (name) => unique(people, `user ${name}`, (u) =>
      [u.id, u.name, u.display_name].includes(name)).id;
    if (report.assignee) body.assignee_id = userId(report.assignee);
    for (const [area, names] of Object.entries(requestedDevelopers)) {
      if (!names.length) continue;
      const fieldId = report.developerPropertyIds[area];
      unique(properties, `developer property ${fieldId}`, (property) => property.id === fieldId);
      body.properties[fieldId] = names.map(userId);
    }
  }
  return { body, project: project.name };
}

async function existingItems(client, body) {
  const result = await client.request('POST', '/v2/pjm/workitems/search', null, {
    mode: 'query',
    payload: { keywords: body.title, page_size: 100, page_index: 0 },
  });
  return core.pageValues(result).filter((item) =>
    item.title === body.title && item.project?.id === body.project_id && !item.is_deleted);
}

async function submit(client, report, dryRun, {
  uploadImage = uploadPublicImage,
  verifyImage = verifyPublicImage,
} = {}) {
  const { body, project } = await resolveBody(client, report);
  if (dryRun) {
    return {
      status: 'preview', project, title: body.title, priorityId: body.priority_id,
      severityId: body.properties[report.severityPropertyId], assigneeId: body.assignee_id || null,
      frontendIds: body.properties[report.developerPropertyIds.frontend] || [],
      backendIds: body.properties[report.developerPropertyIds.backend] || [],
      imageNames: report.images.map((file) => path.basename(file)), description: body.description,
      imageUpload: '/v2/public_images',
    };
  }
  const duplicates = await existingItems(client, body);
  if (duplicates.length) {
    throw new Error(`An item with this exact title already exists: ${duplicates.map((i) => i.whole_identifier).join(', ')}`);
  }
  const images = [];
  for (const file of report.images) images.push(await uploadImage(client, file));
  body.description = buildDescription(report, images);
  if (body.description.length > 65536) throw new Error('Description exceeds the PingCode limit');
  const item = await client.request('POST', '/v1/project/work_items', null, body);
  const outcome = {
    status: 'created', id: item.id, identifier: item.identifier,
    images: images.map((image) => ({ name: path.basename(image.file), id: image.id })),
    inlineVerified: false, imageReadable: false, verified: false,
  };
  try {
    const saved = await client.request('GET', `/v2/pjm/workitems/${item.id}`,
      { include_public_image_token: 'description' });
    const developersVerified = ['frontend', 'backend'].every((area) => {
      const expected = body.properties[report.developerPropertyIds[area]];
      if (!expected) return true;
      const actual = saved.properties?.[report.developerPropertyIds[area]];
      return Array.isArray(actual) && actual.length === expected.length &&
        expected.every((id) => actual.some((person) => (person?.id || person) === id));
    });
    outcome.verified = saved.id === item.id &&
      saved.priority?.id === body.priority_id &&
      saved.properties?.[report.severityPropertyId] ===
        body.properties[report.severityPropertyId] &&
      (!body.assignee_id || saved.assignee?.id === body.assignee_id) && developersVerified;
    outcome.inlineVerified = images.every((image) =>
      saved.description?.includes(`<img src="${escapeHtml(image.url)}"`));
    if (outcome.inlineVerified) {
      outcome.imageReadable = (await Promise.all(images.map((image) =>
        verifyImage(image.url, saved.public_image_token)))).every(Boolean);
    }
  } catch (error) {
    outcome.verificationError = error.message;
  }
  if (!outcome.verified || !outcome.inlineVerified || !outcome.imageReadable) outcome.status = 'partial';
  return outcome;
}

async function main(argv) {
  const inputIndex = argv.indexOf('--input');
  if (inputIndex < 0 || !argv[inputIndex + 1] ||
      (argv.includes('--dry-run') === argv.includes('--submit'))) {
    throw new Error('Usage: node submit.js --input report.json (--dry-run | --submit)');
  }
  const report = validateReport(JSON.parse(fs.readFileSync(argv[inputIndex + 1], 'utf8')));
  const client = createClient();
  const result = await submit(client, report, argv.includes('--dry-run'));
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'partial') process.exitCode = 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`PingCode bug submission: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  validateReport, buildDescription, uploadPublicImage, verifyPublicImage, resolveBody, submit, main,
};
