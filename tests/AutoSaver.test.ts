import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { AutoSaver } from "../src/editor/AutoSaver.ts";

const options = { delay: () => 500, maxWait: 4000, retryDelay: 2000, onError: () => undefined };

/** Lets the promises that are ready run. */
const settle = async () => {
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
};

const advance = async (milliseconds: number) => {
    mock.timers.tick(milliseconds);
    await settle();
};

beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
});

test("saves once after a pause", async () => {
    const save = mock.fn(async () => undefined);
    const saver = new AutoSaver(save, options);
    saver.changed();
    await advance(400);
    saver.changed();
    await advance(499);
    assert.equal(save.mock.callCount(), 0);
    await advance(1);
    assert.equal(save.mock.callCount(), 1);
    await advance(10_000);
    assert.equal(save.mock.callCount(), 1);
});

test("saves during continuous typing at least every four seconds", async () => {
    const saved: number[] = [];
    const saver = new AutoSaver(async () => void saved.push(Date.now()), options);
    for (let i = 0; i < 100; i++) {
        saver.changed();
        await advance(100);
    }
    assert.deepEqual(saved, [4000, 8000]);
});

test("a change during a save is saved after it, and never at the same time", async () => {
    let text = "a";
    const saved: string[] = [];
    let finish: () => void = () => undefined;
    const saver = new AutoSaver(() => {
        saved.push(text);
        return new Promise(resolve => {
            finish = resolve;
        });
    }, options);
    saver.changed();
    await advance(500);
    text = "b";
    saver.changed();
    await advance(10_000);
    assert.deepEqual(saved, ["a"]);
    finish();
    await settle();
    await advance(500);
    assert.deepEqual(saved, ["a", "b"]);
});

test("flush waits for the running save and saves the latest change", async () => {
    let text = "a";
    const saved: string[] = [];
    const finish: (() => void)[] = [];
    const saver = new AutoSaver(() => {
        saved.push(text);
        return new Promise(resolve => finish.push(resolve));
    }, options);
    saver.changed();
    await advance(500);
    text = "b";
    saver.changed();
    let flushed = false;
    const flush = saver.flush().then(() => {
        flushed = true;
    });
    finish[0]();
    await settle();
    assert.deepEqual(saved, ["a", "b"]);
    assert.equal(flushed, false);
    finish[1]();
    await flush;
});

test("a failed save is reported and tried again", async () => {
    let working = false;
    const onError = mock.fn();
    const save = mock.fn(async () => {
        if (!working) {
            throw new Error("disk full");
        }
    });
    const saver = new AutoSaver(save, { ...options, onError });
    saver.changed();
    await advance(500);
    assert.equal(onError.mock.callCount(), 1);
    await assert.rejects(saver.flush(), /disk full/);
    working = true;
    await advance(2000);
    assert.equal(save.mock.callCount(), 3);
    await saver.flush();
    assert.equal(save.mock.callCount(), 3);
});

test("nothing is saved after dispose", async () => {
    const save = mock.fn(async () => undefined);
    const saver = new AutoSaver(save, options);
    saver.changed();
    saver.dispose();
    await advance(10_000);
    assert.equal(save.mock.callCount(), 0);
});
