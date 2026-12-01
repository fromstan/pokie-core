# Agent notes

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run test:packaging
```

Generated game packages and the CLI/Studio consume this package from npm, never from a sibling checkout.

## Releases

Releases happen only on an explicit request, never on every push.

1. On `develop`, bump the version with `npm version <patch|minor|major> --no-git-tag-version`.
2. Commit the bump.
3. Merge `develop` into `master` and run the full checks there.
4. Create the annotated `vX.Y.Z` tag on the `master` merge commit, not on `develop`.
5. Publish `@fromstan/pokie-core` first, then verify the registry.
6. Never commit npm tokens; check `npm whoami` before publishing.

The detailed release order and smoke test live in
[`fromstan/pokie/RELEASING.md`](https://github.com/fromstan/pokie/blob/develop/RELEASING.md).
