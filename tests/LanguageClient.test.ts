import assert from "node:assert/strict";
import { test } from "node:test";
import { CancelledError, LanguageClient } from "../src/editor/LanguageClient.ts";

type Sent = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number } };

const connect = (options: { onRequest?: (method: string) => unknown } = {}) => {
    const sent: Sent[] = [];
    const notifications: [string, unknown][] = [];
    const client = new LanguageClient({
        send: async message => {
            sent.push(JSON.parse(message));
        },
        onNotification: (method, params) => notifications.push([method, params]),
        onRequest: options.onRequest,
    });
    return { client, sent, notifications };
};

const settled = () => new Promise(resolve => setTimeout(resolve));

test("a response settles its request", async () => {
    const { client, sent } = connect();
    const first = client.request("first", { a: 1 });
    const second = client.request("second", null);
    assert.equal(sent[0].method, "first");
    assert.deepEqual(sent[0].params, { a: 1 });
    assert.notEqual(sent[0].id, sent[1].id);

    client.receive(JSON.stringify({ jsonrpc: "2.0", id: sent[1].id, result: "two" }));
    client.receive(JSON.stringify({ jsonrpc: "2.0", id: sent[0].id, result: "one" }));
    assert.equal(await first, "one");
    assert.equal(await second, "two");
});

test("errors reject their request", async () => {
    const { client, sent } = connect();
    const failed = client.request("failed", null);
    const cancelled = client.request("cancelled", null);
    client.receive(JSON.stringify({ id: sent[0].id, error: { code: -32603, message: "broken" } }));
    client.receive(JSON.stringify({ id: sent[1].id, error: { code: -32800, message: "cancelled" } }));
    await assert.rejects(failed, (error: Error) => error.message === "broken" && !(error instanceof CancelledError));
    await assert.rejects(cancelled, CancelledError);
});

test("a cancelled request is cancelled in the server", async () => {
    const { client, sent } = connect();
    let cancel = () => undefined as void;
    const request = client.request("slow", null, { onCancellationRequested: listener => (cancel = listener) });
    cancel();
    assert.deepEqual(sent[1], { jsonrpc: "2.0", method: "$/cancelRequest", params: { id: sent[0].id } });
    client.receive(JSON.stringify({ id: sent[0].id, error: { code: -32800, message: "cancelled" } }));
    await assert.rejects(request, CancelledError);
});

test("notifications are passed on", () => {
    const { client, notifications } = connect();
    client.receive(JSON.stringify({ method: "textDocument/publishDiagnostics", params: { uri: "file:///a" } }));
    client.receive("not JSON");
    assert.deepEqual(notifications, [["textDocument/publishDiagnostics", { uri: "file:///a" }]]);
});

test("the server's requests are answered", async () => {
    const { client, sent } = connect({ onRequest: method => (method === "custom" ? { ok: true } : undefined) });
    client.receive(JSON.stringify({ id: 7, method: "workspace/configuration", params: { items: [{}, {}] } }));
    client.receive(JSON.stringify({ id: "x", method: "client/registerCapability", params: {} }));
    client.receive(JSON.stringify({ id: 8, method: "custom" }));
    client.receive(JSON.stringify({ id: 9, method: "unknown" }));
    await settled();
    // The answers may come in any order.
    const answer = (id: number | string) => sent.find(message => message.id === id);
    assert.equal(sent.length, 4);
    assert.deepEqual(answer(7), { jsonrpc: "2.0", id: 7, result: [null, null] });
    assert.deepEqual(answer("x"), { jsonrpc: "2.0", id: "x", result: null });
    assert.deepEqual(answer(8), { jsonrpc: "2.0", id: 8, result: { ok: true } });
    assert.equal(answer(9)?.error?.code, -32601);
});

test("closing fails the waiting requests", async () => {
    const { client, sent } = connect();
    const waiting = client.request("waiting", null);
    client.close();
    await assert.rejects(waiting, /stopped/);
    await assert.rejects(client.request("later", null), /stopped/);
    assert.equal(sent.length, 1);
});
