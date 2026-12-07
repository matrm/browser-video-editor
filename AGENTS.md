# Context: Browser Video Editor

A browser-based video editor.

## Project Structure

- **`src/main.ts`** - Application entry point.
- **`src/core/`** - Domain model: project and clip types and operations, timeline selectors, math, time, crop helpers.
- **`src/media/`** - Loading local media, decoding frames and audio, and generating visual effects.
- **`src/export/`** - Export pipeline: the shared render plan and geometry, FFmpeg and WebCodecs video export, audio export, and in-browser GIF encoding.
- **`src/ui/`** - DOM views and the editor store, with shared styles in `src/styles.css`.
- **`src/types/`** - Ambient type declarations for third party modules.
- Unit tests live next to the modules they cover and run with `npm test`.

## Key Notes

- Mediabunny pins an older `@types/dom-webcodecs` whose declarations duplicate the WebCodecs types that TypeScript's DOM library already provides, so `package.json` overrides it to a compatible version. Remove the override once Mediabunny depends on `0.1.19` or newer.

## Conventions

- The following files and directories require the user's permission before editing: `package.json`, `tsconfig.json`, `.github/workflows/deploy.yml`.
- Avoid hardcoding values as much as reasonably possible.
- Never reference line numbers, non example dates, issue numbers, or workflow items in commit messages, tests, or code.
- Comments shouldn't reference older versions of the codebase unless the context is backwards compatibility.
- Comments should avoid holding constants so they don't violate the DRY principle (Don't Repeat Yourself), which prevents having to update the comments as often after changing the code. Explain behavior instead, name a constant only when there is no other way, and exact numbers are fine when the context calls for them.
- Comment style: Use `/** ... */` JSDoc only for public method documentation describing the API contract (parameters, return values, purpose). All other comments, including internal implementation notes, design decisions, test documentation, benchmark comments, and section headers, must use the `// ` prefix, except CSS comments may use `/* ... */` block syntax. Inline single-word comments inside code blocks (e.g., `catch (e) { /* expected */ }`) are an exception and may remain `/* */` for readability.
- The em dash character (U+2014) must not be used anywhere in the codebase.
- Keep this file (AGENTS.md) from containing stale information.
- If you need a temporary directory for testing stuff use ./temp/ so everything is contained in this directory and there's no permission issues from accessing anything outside.
