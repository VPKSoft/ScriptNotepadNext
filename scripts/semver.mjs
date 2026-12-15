// Semantic versions (https://semver.org) for scripts/version.mjs. Pure functions, tested in tests/Version.test.ts.

// The pattern recommended by semver.org, without build metadata, which installers can't use.
const pattern =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;

/**
 * Reads a version such as "1.2.3" or "1.2.3-beta.1".
 * @returns {{ major: number, minor: number, patch: number, prerelease: (string | number)[] }}
 */
export const parse = text => {
    const match = pattern.exec(text);
    if (match === null) {
        throw new Error(`${text} isn't a version such as 1.2.3 or 1.2.3-beta.1`);
    }
    const [, major, minor, patch, prerelease] = match;
    const version = {
        major: Number(major),
        minor: Number(minor),
        patch: Number(patch),
        prerelease: prerelease === undefined ? [] : prerelease.split(".").map(id => (/^\d+$/.test(id) ? Number(id) : id)),
    };
    // The Windows installer (MSI) can't have larger numbers.
    if (version.major > 255 || version.minor > 255 || version.patch > 65535) {
        throw new Error(`${text} is too large for the Windows installer: at most 255.255.65535`);
    }
    return version;
};

export const format = ({ major, minor, patch, prerelease }) =>
    `${major}.${minor}.${patch}${prerelease.length > 0 ? `-${prerelease.join(".")}` : ""}`;

/** Compares two versions by the rules of semver.org: a negative number if a is earlier. */
export const compare = (a, b) => {
    const [x, y] = [parse(a), parse(b)];
    for (const field of ["major", "minor", "patch"]) {
        if (x[field] !== y[field]) {
            return x[field] - y[field];
        }
    }
    // A release comes after its pre-releases.
    if (x.prerelease.length === 0 || y.prerelease.length === 0) {
        return y.prerelease.length - x.prerelease.length;
    }
    for (let index = 0; index < Math.max(x.prerelease.length, y.prerelease.length); index++) {
        const [p, q] = [x.prerelease[index], y.prerelease[index]];
        if (p === undefined || q === undefined) {
            return p === undefined ? -1 : 1;
        }
        if (p !== q) {
            if (typeof p === "number" && typeof q === "number") {
                return p - q;
            }
            // Numbers come before words.
            if (typeof p === "number" || typeof q === "number") {
                return typeof p === "number" ? -1 : 1;
            }
            return p < q ? -1 : 1;
        }
    }
    return 0;
};

/**
 * The next version, as `npm version` gives it.
 * - "major", "minor", "patch": the next release. A pre-release of that release becomes the release itself,
 *   e.g. a patch of 1.0.1-beta.2 is 1.0.1 and a major of 2.0.0-rc.1 is 2.0.0.
 * - "prerelease": the next pre-release, e.g. 1.0.0-beta.1 → 1.0.0-beta.2, or 1.0.0 → 1.0.1-<id>.0.
 * - "premajor", "preminor", "prepatch": the first pre-release of the next release, e.g. 1.2.3 → 2.0.0-<id>.0.
 * - A version: that version, which must be later than the current one.
 */
export const next = (current, change, id = "beta") => {
    const version = parse(current);
    const { major, minor, patch, prerelease } = version;
    const pre = prerelease.length > 0;
    const first = [id, 0];
    switch (change) {
        case "major":
            return format({ major: pre && minor === 0 && patch === 0 ? major : major + 1, minor: 0, patch: 0, prerelease: [] });
        case "minor":
            return format({ major, minor: pre && patch === 0 ? minor : minor + 1, patch: 0, prerelease: [] });
        case "patch":
            return format({ major, minor, patch: pre ? patch : patch + 1, prerelease: [] });
        case "premajor":
            return format({ major: major + 1, minor: 0, patch: 0, prerelease: first });
        case "preminor":
            return format({ major, minor: minor + 1, patch: 0, prerelease: first });
        case "prepatch":
            return format({ major, minor, patch: patch + 1, prerelease: first });
        case "prerelease": {
            if (!pre) {
                return format({ major, minor, patch: patch + 1, prerelease: first });
            }
            const last = prerelease[prerelease.length - 1];
            const ids = typeof last === "number" ? [...prerelease.slice(0, -1), last + 1] : [...prerelease, 0];
            return format({ major, minor, patch, prerelease: ids });
        }
        default: {
            const wanted = format(parse(change));
            if (compare(wanted, current) <= 0) {
                throw new Error(`${wanted} isn't later than ${current}`);
            }
            return wanted;
        }
    }
};

/** The version of the Windows installer (MSI), which must be numbers only; `undefined` if the version is one. */
export const msiVersion = text => {
    const { major, minor, patch, prerelease } = parse(text);
    return prerelease.length === 0 ? undefined : `${major}.${minor}.${patch}`;
};

/** Moves the changes under "Unreleased" in CHANGELOG.md under a heading for the version. */
export const releaseChangelog = (changelog, version, date) => {
    const heading = /^## \[?Unreleased\]?[^\n]*\n/m;
    if (!heading.test(changelog)) {
        throw new Error('CHANGELOG.md has no "## Unreleased" heading');
    }
    if (new RegExp(`^## \\[?${version.replace(/\./g, "\\.")}\\]?(\\s|$)`, "m").test(changelog)) {
        throw new Error(`CHANGELOG.md already has ${version}`);
    }
    return changelog.replace(heading, `## Unreleased\n\n## ${version} - ${date}\n`);
};
