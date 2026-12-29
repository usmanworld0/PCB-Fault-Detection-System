const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createClient } = require("@supabase/supabase-js");
const { NextRequest } = require("next/server");
const { loadTs } = require("./load-ts.cjs");
const repository = loadTs("src/lib/server/inspectionRepository.ts");
const id = "167c58cf-4ea3-4f10-bd96-09baf45c5d6c";
const row = {
  id, captured_at: "2026-10-02T23:33:18Z", created_at: "2026-10-03T00:00:00Z",
  source: "board.jpg", model: "yolov8n", status: "FAIL", local_id: 8,
  image_url: "https://example.test/original.jpg", pcb_id: "PCB_001",
  defects: [{ id: "d1", class: "open_circuit", confidence: 0, severity: "Critical", box_2d: [1, 2, 3, 4] }],
};

function database(reply = [row], total = reply.length) {
  const requests = [];
  const client = createClient("https://example.supabase.co", "test-publishable-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      requests.push({ url: new URL(input), init });
      return new Response(JSON.stringify(reply), {
        status: 200,
        headers: { "Content-Type": "application/json", "Content-Range": `0-${Math.max(0, reply.length - 1)}/${total}` },
      });
    } },
  });
  return { client, requests };
}

test("lists joined records, counts all matches, and uses stable server pagination", async () => {
  const { client, requests } = database([row], 9);
  const result = await repository.listInspections(client, new URLSearchParams({ limit: "1", offset: "2" }));
  assert.equal(result.total, 9);
  assert.equal(result.items[0].defect_count, 1);
  const query = requests[0].url.searchParams;
  assert.equal(query.get("limit"), "1");
  assert.equal(query.get("offset"), "2");
  assert.equal(query.get("order"), "captured_at.desc,id.desc");
  assert.equal(query.get("select"), "*,defects(*)");
});

test("defect aliases filter parent inspections before count/range and preserve all defects", async () => {
  const { client, requests } = database([row], 3);
  const result = await repository.listInspections(client, new URLSearchParams({ defect_class: "Open Circuit", limit: "1" }));
  const query = requests[0].url.searchParams;
  assert.match(query.get("select"), /defects\(\*\),matching_defects:defects!inner\(class\)/);
  assert.match(query.get("matching_defects.or"), /class.ilike.open_circuit/);
  assert.equal(result.total, 3);
  assert.equal(result.items[0].defect_count, 1);
});

test("full inspection UUIDs are searchable and date-only end dates include the whole day", async () => {
  const { client, requests } = database();
  await repository.listInspections(client, new URLSearchParams({ search: id, date_to: "2026-10-02" }));
  const query = requests[0].url.searchParams;
  assert.match(query.get("or"), new RegExp(`id.eq.${id}`));
  assert.equal(query.get("captured_at"), "lte.2026-10-02T23:59:59.999Z");
});

test("inspector scope remains present alongside user filters", async () => {
  const { client, requests } = database();
  await repository.listInspections(client, new URLSearchParams({ operator_email: "other@example.test" }), "inspector@example.test");
  assert.deepEqual(requests[0].url.searchParams.getAll("operator_email"), ["eq.inspector@example.test", "eq.other@example.test"]);
});

test("invalid pagination and dates fail before a database request", async () => {
  const { client, requests } = database();
  for (const params of [{ limit: "NaN" }, { limit: "201" }, { offset: "-1" }, { offset: "1.5" }, { date_from: "invalid" }]) {
    await assert.rejects(repository.listInspections(client, new URLSearchParams(params)), { status: 400 });
  }
  assert.equal(requests.length, 0);
});

test("details retain actual timestamps, local IDs, zero confidence, and legacy boxes", async () => {
  const detail = repository.toInspectionDetail(row);
  assert.equal(detail.created_at, row.created_at);
  assert.equal(detail.local_id, 8);
  assert.equal(detail.defects[0].confidence, 0);
  assert.equal(detail.defects[0].class, "open");
  assert.deepEqual([detail.defects[0].box_x1, detail.defects[0].box_y1, detail.defects[0].box_x2, detail.defects[0].box_y2], [1, 2, 3, 4]);
  assert.equal(detail.annotated_url, row.image_url);
});

test("missing records produce 404 and database failures propagate", async () => {
  await assert.rejects(repository.findInspection(database([]).client, id), { status: 404 });
  const { client } = database({ message: "permission denied", code: "42501" });
  client.rest.fetch = async () => new Response(JSON.stringify({ message: "permission denied", code: "42501" }), { status: 403 });
  await assert.rejects(repository.listInspections(client, new URLSearchParams()), { code: "42501" });
});

test("PCB frames continue beyond 200 records through the shared API", async () => {
  const calls = [];
  const api = loadTs("src/lib/api/inspections.ts", {
    "./client": { sameOriginApiFetch: async (url) => {
      calls.push(url);
      const offset = Number(new URL(url, "https://example.test").searchParams.get("offset"));
      return { total: 201, items: Array.from({ length: offset === 0 ? 200 : 1 }, (_, i) => ({ id: String(offset + i), image_index: 201 - offset - i })) };
    } },
  });
  const frames = await api.getSubInspections("PCB/001");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /offset=200/);
  assert.equal(frames.length, 201);
  assert.equal(frames[0].image_index, 1);
});

test("the route rejects missing sessions and uses user-scoped credentials without a service key", async () => {
  const { client, requests } = database();
  client.auth.getUser = async () => ({ data: { user: { email: "reader@example.test", app_metadata: {}, user_metadata: { role: "admin" } } }, error: null });
  const originalFrom = client.from.bind(client);
  client.from = (table) => table === "users"
    ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "viewer", is_active: true }, error: null }) }) }) }
    : originalFrom(table);
  const tokens = [];
  const route = loadTs("src/app/api/data/[resource]/route.ts", {
    "@/lib/supabaseServer": { getSupabaseForToken: (token) => { tokens.push(token); return client; } },
  });
  assert.equal((await route.GET(new NextRequest("https://example.test/api/data/inspections"))).status, 401);
  const response = await route.POST(new NextRequest("https://example.test/api/data/inspections", {
    method: "POST", body: JSON.stringify({ session_token: "valid-session" }), headers: { "Content-Type": "application/json" },
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items[0].id, id);
  assert.deepEqual(tokens, ["valid-session"]);
  assert.equal(requests.length, 1);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
});

test("temporary Auth failures preserve the session while invalid tokens return 401", async () => {
  for (const [authStatus, expectedStatus] of [[503, 503], [429, 503], [403, 401], [401, 401]]) {
    const route = loadTs("src/app/api/data/[resource]/route.ts", {
      "@/lib/supabaseServer": { getSupabaseForToken: () => ({
        auth: { getUser: async () => ({ data: {}, error: { status: authStatus } }) },
      }) },
    });
    const response = await route.GET(new NextRequest("https://example.test/api/data/inspections", {
      headers: { "x-session-token": "test-session" },
    }));
    assert.equal(response.status, expectedStatus);
  }
});

test("legacy oversized sessions are renewed before sending inspection requests", async (t) => {
  const originalToken = "x".repeat(145_000);
  const nextToken = "refreshed-session";
  const store = new Map();
  const localStorage = {
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const originalWindow = globalThis.window;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  globalThis.window = { location: { pathname: "/inspections" } };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
  t.after(() => {
    globalThis.window = originalWindow;
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  });
  const refresh = t.mock.fn(async () => ({ data: { session: { access_token: nextToken } } }));
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(JSON.parse(options.body).session_token, nextToken);
    return Response.json({ items: [row], total: 1 });
  });
  const api = loadTs("src/lib/api/client.ts", {
    "@/lib/supabase": { getSupabase: () => ({ auth: {
      getSession: async () => ({ data: { session: { access_token: originalToken } } }),
      refreshSession: refresh,
    } }) },
  });
  const result = await api.sameOriginApiFetch("/api/data/inspections");
  assert.equal(result.total, 1);
  assert.equal(refresh.mock.callCount(), 1);
});

test("an oversized JWT returns a specific error before calling Supabase", async () => {
  const route = loadTs("src/app/api/data/[resource]/route.ts", {
    "@/lib/supabaseServer": { getSupabaseForToken: () => assert.fail("JWT must not reach Supabase") },
  });
  const response = await route.POST(new NextRequest("https://example.test/api/data/inspections", {
    method: "POST", body: JSON.stringify({ session_token: "x".repeat(145_000) }),
    headers: { "Content-Type": "application/json" },
  }));
  assert.equal(response.status, 431);
  assert.match((await response.json()).error, /session is too large/i);
});

test("user-editable metadata cannot override an inactive profile", async () => {
  const route = loadTs("src/app/api/data/[resource]/route.ts", {
    "@/lib/supabaseServer": { getSupabaseForToken: () => ({
      auth: { getUser: async () => ({ data: { user: { email: "reader@example.test", user_metadata: { role: "admin" } } }, error: null }) },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { is_active: false }, error: null }) }) }) }),
    }) },
  });
  const response = await route.GET(new NextRequest("https://example.test/api/data/inspections", {
    headers: { "x-session-token": "test-session" },
  }));
  assert.equal(response.status, 403);
});
