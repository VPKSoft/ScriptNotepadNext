import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, msiVersion, next, parse, releaseChangelog } from "../scripts/semver.mjs";

test("versions are read by the rules of semver.org", () => {
    assert.deepEqual(parse("1.2.3-beta.10"), { major: 1, minor: 2, patch: 3, prerelease: ["beta", 10] });
    for (const wrong of ["1.2", "01.2.3", "1.2.3-", "1.2.3-01", "v1.2.3", "1.2.3+build", "256.0.0"]) {
        assert.throws(() => parse(wrong), wrong);
    }
});

test("versions are in the order of semver.org", () => {
    const ordered = [
        "1.0.0-alpha",
        "1.0.0-alpha.1",
        "1.0.0-alpha.beta",
        "1.0.0-beta",
        "1.0.0-beta.2",
        "1.0.0-beta.11",
        "1.0.0-rc.1",
        "1.0.0",
        "1.0.1",
        "1.1.0",
        "2.0.0",
    ];
    for (let index = 1; index < ordered.length; index++) {
        assert.ok(compare(ordered[index - 1], ordered[index]) < 0, `${ordered[index - 1]} < ${ordered[index]}`);
        assert.ok(compare(ordered[index], ordered[index - 1]) > 0);
    }
    assert.equal(compare("1.0.0", "1.0.0"), 0);
});

test("the next version is the one npm version gives", () => {
    assert.equal(next("0.1.0", "patch"), "0.1.1");
    assert.equal(next("0.1.0", "minor"), "0.2.0");
    assert.equal(next("0.1.0", "major"), "1.0.0");
    assert.equal(next("1.0.1-beta.2", "patch"), "1.0.1");
    assert.equal(next("1.1.0-beta.2", "minor"), "1.1.0");
    assert.equal(next("2.0.0-rc.1", "major"), "2.0.0");
    assert.equal(next("1.1.0-beta.2", "major"), "2.0.0");
    assert.equal(next("0.9.0", "premajor", "rc"), "1.0.0-rc.0");
    assert.equal(next("0.9.0", "preminor"), "0.10.0-beta.0");
    assert.equal(next("1.0.0-beta.1", "prerelease"), "1.0.0-beta.2");
    assert.equal(next("1.0.0-beta", "prerelease"), "1.0.0-beta.0");
    assert.equal(next("1.0.0", "prerelease"), "1.0.1-beta.0");
    assert.equal(next("0.9.0", "1.0.0"), "1.0.0");
    assert.throws(() => next("1.0.0", "1.0.0-rc.1"), /isn't later/);
    assert.throws(() => next("1.0.0", "huge"), /isn't a version/);
});

test("the Windows installer gets a version of numbers only", () => {
    assert.equal(msiVersion("1.2.3"), undefined);
    assert.equal(msiVersion("1.2.3-beta.4"), "1.2.3");
});

test("the unreleased changes get the version", () => {
    const changelog = "# Changes\n\n## Unreleased\n\n- New\n\n## 0.1.0 - 2026-12-01\n";
    assert.equal(
        releaseChangelog(changelog, "0.2.0", "2026-12-15"),
        "# Changes\n\n## Unreleased\n\n## 0.2.0 - 2026-12-15\n\n- New\n\n## 0.1.0 - 2026-12-01\n"
    );
    assert.throws(() => releaseChangelog(changelog, "0.1.0", "2026-12-15"), /already has/);
    assert.throws(() => releaseChangelog("# Changes\n", "0.2.0", "2026-12-15"), /no "## Unreleased"/);
});
