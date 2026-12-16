# AGENTS.md

Rules for AI agents and other automated contributors working in this repository.

## Changes to master

- Every change to `master` goes through a pull request. Never commit to `master` or push to it directly: make a branch, push it and open a pull request.
- Pull requests are merged only with **Rebase and merge** (`gh pr merge --rebase`). Merge commits and squash merging are turned off in the repository, so don't use them or work around them.
- A pull request that changes what the program does for its users also updates the version in the same pull request: `npm run new-version -- patch` for fixes, `minor` for new features, `major` for breaking changes. Add the change under "Unreleased" in CHANGELOG.md first; the script moves it under the new version. Pull requests that users wouldn't notice keep the version and add nothing to CHANGELOG.md: documentation, tests, workflows, and code changes that leave the behaviour as it was, such as refactoring, formatting, renaming or moving code, and lint or build configuration. When unsure, ask whether the release notes would have anything to tell users; if not, don't change the version.
- A pull request that changes the version (`npm run new-version`) starts a release when it is merged: the "Tag a new version" workflow tags it `v1.2.3` and starts the release workflow. Don't tag it yourself.

## React components

Every component file in `src/` has the same layout, in this order:

1. The imports.
2. The props type, named after the component: `type EditorPageProps = { ... } & CommonProps;`.
3. The component: `let EditorPage = ({ className, id, ... }: EditorPageProps) => { ... };`.
4. Its styles, assigned to the same name: ``EditorPage = styled(EditorPage)`...`;``.
5. Everything else: other types, constants and helper functions.
6. The exports, last: `export { EditorPage };` (and `export type { ... };` for types other files need).

- Declare the component with `let` only because it is reassigned with `styled`; a component that isn't styled or otherwise reassigned uses `const`.
- Helpers in part 5 are declared after the component, so a styled template must not read them when the module loads: wrap such a value in a function (`${() => HEIGHT}px`), or keep it inside the component.
- Use a literal class name (`classNames("EditorPage", className)`), not `EditorPage.name`, which is the styled component's after the reassignment.
- Only named exports, and no aliases: no `export default`, no `export { A as B }`, no `import { A as B }`. Give things the name they are used by instead.
- An element with more than one prop has each prop on its own line. Biome's formatter does this (`attributePosition: "multiline"` in `biome.json`), so `npm run lint-fix` fixes it and `npm run lint` reports it.
- `CommonProps` (`src/components/Types.ts`) has a required `id`, so every component gets an id where it is used. Put it on the component's root element, and derive the ids of repeated or inner elements from it (`` `${id}-button-${index}` ``), so ids stay unique in the page.

See [CLAUDE.md](CLAUDE.md) for the commands, the architecture and the other conventions of the project.
