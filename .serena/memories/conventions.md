# Source and tests

- Keep new shared code compatible with strict TypeScript and unchecked indexed access. Follow nearby two-space indentation, double quotes and semicolons.
- Node runs unit tests directly using type stripping. Use erasable syntax and explicit relative `.ts` imports throughout modules loaded by those tests. Avoid enums, namespaces and constructor parameter properties there.
- Keep pure transforms testable separately from React and site access. Put Node tests next to the implementation as `*.test.ts`. Check the root test globs for new folders.
