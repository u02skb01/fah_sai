// A validator for the subset of JSON Schema that telemetry.schema.json uses. No dependency.
// An unsupported keyword throws, so a schema change we cannot check fails loudly.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(here, '..', 'schema', 'telemetry.schema.json');

const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description']);
const SUPPORTED = new Set([
  'type', 'required', 'additionalProperties', 'properties', 'const', 'enum',
  'pattern', 'format', 'minimum', 'maximum', 'items',
]);

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function typeOk(type, v) {
  switch (type) {
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'boolean': return typeof v === 'boolean';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'null': return v === null;
    default: throw new Error(`schema: unsupported type "${type}"`);
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Throws if the schema uses a keyword this validator does not implement. */
export function assertSupported(schema, at = '#') {
  if (schema === true || schema === false) return;
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) throw new Error(`schema: not an object at ${at}`);
  for (const key of Object.keys(schema)) {
    if (ANNOTATIONS.has(key)) continue;
    if (!SUPPORTED.has(key)) throw new Error(`schema: unsupported keyword "${key}" at ${at}`);
  }
  if (schema.format !== undefined && schema.format !== 'date-time') throw new Error(`schema: unsupported format "${schema.format}" at ${at}`);
  if (schema.properties) for (const [k, s] of Object.entries(schema.properties)) assertSupported(s, `${at}/properties/${k}`);
  if (schema.items !== undefined) assertSupported(schema.items, `${at}/items`);
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties === 'object') {
    assertSupported(schema.additionalProperties, `${at}/additionalProperties`);
  }
}

/** Returns a list of error strings; empty means valid. */
export function validate(schema, value, at = '') {
  const errors = [];
  const where = at || '(root)';
  if (schema === true) return errors;
  if (schema === false) return [`${where}: not allowed`];

  if (schema.type !== undefined && !typeOk(schema.type, value)) {
    errors.push(`${where}: expected ${schema.type}`);
    return errors; // further checks would only add noise
  }
  if ('const' in schema && !same(schema.const, value)) errors.push(`${where}: must equal ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e) => same(e, value))) errors.push(`${where}: must be one of ${JSON.stringify(schema.enum)}`);

  if (typeof value === 'string') {
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errors.push(`${where}: does not match ${schema.pattern}`);
    if (schema.format === 'date-time' && !(RFC3339.test(value) && !Number.isNaN(Date.parse(value)))) errors.push(`${where}: not a date-time`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${where}: below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${where}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, i) => errors.push(...validate(schema.items, item, `${at}/${i}`)));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties || {};
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${where}: missing "${key}"`);
    }
    for (const [key, v] of Object.entries(value)) {
      if (key in props) errors.push(...validate(props[key], v, `${at}/${key}`));
      else if (schema.additionalProperties === false) errors.push(`${where}: unexpected "${key}"`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        errors.push(...validate(schema.additionalProperties, v, `${at}/${key}`));
      }
    }
  }
  return errors;
}

let cached = null;
export function telemetrySchema() {
  if (!cached) {
    cached = JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
    assertSupported(cached);
  }
  return cached;
}

/** Errors for one telemetry record; empty means it may be written and served. */
export function validateRecord(record) {
  return validate(telemetrySchema(), record);
}
