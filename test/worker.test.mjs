import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createTestHarness } from "wrangler";

const BASE = "https://labelcache.test";
const SKOS_CONCEPT = "http://www.w3.org/2004/02/skos/core#Concept"; // untagged in the sample
const DCTERMS_TITLE = "http://purl.org/dc/terms/title"; // en-tagged in the sample

function labelUrl(iri, lang) {
  const q = new URLSearchParams({ iri });
  if (lang) q.set("lang", lang);
  return `${BASE}/label?${q.toString()}`;
}

// wrangler.toml pins ENVIRONMENT=production, which disables /dev/seed. Override it
// so the suite can seed the emulated R2. The Worker runs in workerd, the same
// runtime that production uses.
const server = createTestHarness({
  workers: [{
    configPath: new URL("../wrangler.toml", import.meta.url),
    vars: { ENVIRONMENT: "test" },
    secrets: { PURGE_TOKEN: "test-token" },
  }],
});

before(async () => {
  await server.listen();
  const res = await server.fetch(`${BASE}/dev/seed`);
  assert.equal(res.status, 200);
});

after(() => server.close());

describe("/label", () => {
  it("resolves an untagged IRI on a no-lang request", async () => {
    const res = await server.fetch(labelUrl(SKOS_CONCEPT));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "application/ld+json");
    const body = await res.json();
    assert.equal(body["@id"], SKOS_CONCEPT);
    // untagged literal -> JSON-LD @none key
    assert.deepEqual(body.prefLabel, { "@none": "Concept" });
    assert.ok(body["@context"].includes("/context/labels-v1.json"));
  });

  it("keeps each predicate as its own term, not coerced to prefLabel", async () => {
    const res = await server.fetch(labelUrl(SKOS_CONCEPT));
    const body = await res.json();
    // Concept carries prefLabel + rdfs:label + a multi-valued altLabel; each stays
    // under its own term and the multi-valued one is an array (consumer picks).
    assert.deepEqual(body.prefLabel, { "@none": "Concept" });
    assert.deepEqual(body.label, { "@none": "Concept" });
    assert.deepEqual(body.altLabel, { "@none": ["Idea", "Notion"] });
  });

  it("404s a no-lang request when only a tagged label exists", async () => {
    const res = await server.fetch(labelUrl(DCTERMS_TITLE)); // only en exists
    assert.equal(res.status, 404);
  });

  it("resolves a tagged IRI with ?lang=en", async () => {
    const res = await server.fetch(labelUrl(DCTERMS_TITLE, "en"));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.prefLabel.en, "Title");
  });

  it("404s ?lang=en when only an untagged label exists", async () => {
    const res = await server.fetch(labelUrl(SKOS_CONCEPT, "en"));
    assert.equal(res.status, 404);
  });

  it("sets short browser / long edge Cache-Control + Cache-Tag on hits", async () => {
    const res = await server.fetch(labelUrl(SKOS_CONCEPT));
    assert.ok(res.headers.get("Cache-Control").includes("max-age=3600"));
    assert.ok(res.headers.get("Cache-Control").includes("s-maxage=31536000"));
    assert.ok(res.headers.get("Cache-Control").includes("stale-while-revalidate=604800"));
    const tag = res.headers.get("Cache-Tag") ?? "";
    assert.equal(tag, "labels");
  });

  it("404s an unknown IRI", async () => {
    const res = await server.fetch(labelUrl("http://example.org/nope#Thing"));
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error, "not_found");
  });

  it("400s when ?iri= is missing", async () => {
    const res = await server.fetch(`${BASE}/label`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "missing_param");
  });

  it("rejects unknown and repeated query parameters", async () => {
    const unknown = await server.fetch(`${labelUrl(SKOS_CONCEPT)}&nonce=123`);
    assert.equal(unknown.status, 400);

    const repeated = await server.fetch(`${labelUrl(SKOS_CONCEPT)}&iri=${encodeURIComponent(SKOS_CONCEPT)}`);
    assert.equal(repeated.status, 400);
  });

  it("preserves a literal percent escape instead of decoding it twice", async () => {
    const iri = "https://example.org/a%2Fb";
    const res = await server.fetch(labelUrl(iri));
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.iri, iri);
  });

  it("rejects invalid IRI schemes and malformed language tags", async () => {
    const badIri = await server.fetch(`${BASE}/label?iri=urn%3Aexample%3Aterm`);
    assert.equal(badIri.status, 400);
    const badLang = await server.fetch(`${labelUrl(SKOS_CONCEPT)}&lang=en/au`);
    assert.equal(badLang.status, 400);
  });

  it("rejects ?lang=und (the internal untagged-storage segment)", async () => {
    const res = await server.fetch(`${labelUrl(SKOS_CONCEPT)}&lang=und`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_param");
  });
});

describe("/context/labels-v1.json", () => {
  it("serves the JSON-LD context document", async () => {
    const res = await server.fetch(`${BASE}/context/labels-v1.json`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body["@context"].skos, "http://www.w3.org/2004/02/skos/core#");
  });

  it("stays browser-immutable (versioned URL never changes content)", async () => {
    const res = await server.fetch(`${BASE}/context/labels-v1.json`);
    assert.ok(res.headers.get("Cache-Control").includes("immutable"));
  });
});

describe("method handling", () => {
  it("405s a non-GET method", async () => {
    const res = await server.fetch(`${BASE}/label?iri=${encodeURIComponent("https://schema.org/name")}`, {
      method: "POST",
    });
    assert.equal(res.status, 405);
  });

  it("supports CORS and HEAD on public read routes only", async () => {
    const options = await server.fetch(`${BASE}/label`, { method: "OPTIONS" });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal(options.headers.get("Allow"), "GET, HEAD, OPTIONS");

    const head = await server.fetch(labelUrl(SKOS_CONCEPT), { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal(await head.text(), "");

    const admin = await server.fetch(`${BASE}/admin/purge`, { method: "OPTIONS" });
    assert.equal(admin.status, 405);
    assert.equal(admin.headers.get("Access-Control-Allow-Origin"), null);
  });
});

describe("/admin/purge", () => {
  it("401s without a valid token", async () => {
    const res = await server.fetch(`${BASE}/admin/purge?tags=all`, { method: "POST" });
    assert.equal(res.status, 401);
  });

  it("purges with a valid token", async () => {
    const res = await server.fetch(`${BASE}/admin/purge?tags=labels`, {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.purged, ["labels"]);
  });

  it("405s a GET on the purge endpoint", async () => {
    const res = await server.fetch(`${BASE}/admin/purge`);
    assert.equal(res.status, 405);
  });

  it("uses the scoped data tags by default", async () => {
    const res = await server.fetch(`${BASE}/admin/purge`, {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.purged, ["labels", "context"]);
  });
});
