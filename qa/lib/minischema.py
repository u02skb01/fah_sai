"""Small validator for the JSON Schema subset used by shared/schemas/*.json.

Supports: type, required, properties, additionalProperties (false or schema),
const, enum, pattern, format: date-time, minimum, maximum, items, minItems.
Any other keyword in a schema raises, so a schema change cannot be silently
ignored.
"""
import math
import re

KNOWN = {"$schema", "$id", "title", "description", "type", "required", "properties", "additionalProperties",
         "const", "enum", "pattern", "format", "minimum", "maximum", "items", "minItems"}

DATE_TIME = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")


def _type_ok(v, t):
    if t == "object":
        return isinstance(v, dict)
    if t == "array":
        return isinstance(v, list)
    if t == "string":
        return isinstance(v, str)
    if t == "boolean":
        return isinstance(v, bool)
    if t == "null":
        return v is None
    if t == "number":
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    if t == "integer":
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and float(v).is_integer()
    raise ValueError("unsupported type " + repr(t))


def validate(v, schema, path=""):
    """Return a list of error strings (empty when valid)."""
    errs = []
    unknown = set(schema) - KNOWN
    if unknown:
        raise ValueError("schema keyword(s) not supported by qa/lib/minischema.py: %s" % sorted(unknown))
    p = path or "/"
    if "const" in schema and (v != schema["const"] or type(v) is not type(schema["const"])):
        errs.append("%s: expected const %r, got %r" % (p, schema["const"], v))
    if "enum" in schema and not any(v == e and type(v) is type(e) for e in schema["enum"]):
        errs.append("%s: %r not in %r" % (p, v, schema["enum"]))
    if "type" in schema:
        types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_type_ok(v, t) for t in types):
            errs.append("%s: expected %s, got %r" % (p, "/".join(types), v))
            return errs
    if isinstance(v, str):
        if "pattern" in schema and not re.search(schema["pattern"], v):
            errs.append("%s: %r does not match %s" % (p, v, schema["pattern"]))
        if schema.get("format") == "date-time" and not DATE_TIME.match(v):
            errs.append("%s: %r is not an RFC 3339 date-time" % (p, v))
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if "minimum" in schema and v < schema["minimum"]:
            errs.append("%s: %r below minimum %r" % (p, v, schema["minimum"]))
        if "maximum" in schema and v > schema["maximum"]:
            errs.append("%s: %r above maximum %r" % (p, v, schema["maximum"]))
    if isinstance(v, dict):
        props = schema.get("properties", {})
        for k in schema.get("required", []):
            if k not in v:
                errs.append("%s: missing required key %r" % (p, k))
        for k, sub in v.items():
            if k in props:
                errs += validate(sub, props[k], path + "/" + k)
            elif schema.get("additionalProperties") is False:
                errs.append("%s: unexpected key %r" % (p, k))
            elif isinstance(schema.get("additionalProperties"), dict):
                errs += validate(sub, schema["additionalProperties"], path + "/" + k)
    if isinstance(v, list):
        if "minItems" in schema and len(v) < schema["minItems"]:
            errs.append("%s: fewer than %d items" % (p, schema["minItems"]))
        if "items" in schema:
            for i, item in enumerate(v):
                errs += validate(item, schema["items"], "%s/%d" % (path, i))
    return errs
