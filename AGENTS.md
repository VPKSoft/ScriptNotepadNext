# AGENTS.md

Rules for AI agents and other automated contributors working in this repository.

## Changes to master

- Every change to `master` goes through a pull request. Never commit to `master` or push to it directly: make a branch, push it and open a pull request.
- Pull requests are merged only with **Rebase and merge** (`gh pr merge --rebase`). Merge commits and squash merging are turned off in the repository, so don't use them or work around them.
- A pull request that changes the program also updates the version in the same pull request: `npm run new-version -- patch` for fixes, `minor` for new features, `major` for breaking changes. Add the change under "Unreleased" in CHANGELOG.md first; the script moves it under the new version. Pull requests that change only documentation, tests or workflows keep the version.
- A pull request that changes the version (`npm run new-version`) starts a release when it is merged: the "Tag a new version" workflow tags it `v1.2.3` and starts the release workflow. Don't tag it yourself.

See [CLAUDE.md](CLAUDE.md) for the commands, the architecture and the other conventions of the project.
