// Loads the stage's data files. Everything comes from data/ on this page's own
// origin. A file that is missing or unreadable stays null: the scenes say so
// instead of filling the gap.

const ROOT = 'data/';

// name -> path under data/. `flagged` files must carry "fixture": false to count as real data.
const FILES = {
  manifest: { path: 'manifest.json', flagged: true },
  chain: { path: 'chain.json', flagged: true },
  recording: { path: 'sensor-recorded.json', flagged: true },
  reconciliation: { path: 'reconciliation.json', flagged: true },
  evidenceA: { path: 'evidence/village-a/evidence.json', flagged: false },
  evidenceB: { path: 'evidence/village-b/evidence.json', flagged: false },
  exampleMeta: { path: 'evidence/example-burn/meta.json', flagged: true },
  exampleAnalysis: { path: 'evidence/example-burn/analysis.json', flagged: true },
  plotCMeta: { path: 'evidence/plot-c/meta.json', flagged: true },
  plotCAnalysis: { path: 'evidence/plot-c/analysis.json', flagged: true },
};

async function getJson(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

/**
 * @returns {Promise<{root: string, missing: string[], notReal: string[], assets: string[]} & Record<string, any>>}
 * `notReal` lists loaded files that are marked as stand-ins ("fixture": true) or
 * that do not say they are real.
 */
export async function loadData() {
  const names = Object.keys(FILES);
  const [bodies, assetList] = await Promise.all([
    Promise.all(names.map((n) => getJson(ROOT + FILES[n].path))),
    getJson('assets/index.json'),
  ]);
  const out = { root: ROOT, missing: [], notReal: [], assets: [] };
  names.forEach((name, i) => {
    const body = bodies[i];
    out[name] = body;
    if (!body) {
      out.missing.push(FILES[name].path);
    } else if (body.fixture === true || (FILES[name].flagged && body.fixture !== false)) {
      out.notReal.push(FILES[name].path);
    }
  });
  if (assetList && Array.isArray(assetList.files)) {
    out.assets = assetList.files.filter((f) => typeof f === 'string');
  }
  return out;
}

export const dataUrl = (rel) => ROOT + rel;
