---
name: sow
description: >
  Use this skill when the user wants to set up a new TypeScript project or add
  standard tooling to an existing one. Triggers on phrases like "set up this repo",
  "initialize the project", "add linting", "scaffold this", "set up tooling",
  "configure typescript", or "sow".
metadata:
  author: Mark Anthony Cianfrani
  version: "1.0"
---

# Sow - TypeScript Project Setup

This skill bootstraps any typescript project with a modern set of lightning fast deterministic set of rules and guardrails: oxlint for linting, oxfmt for formatting, and strict TypeScript configuration. Type-aware linting ships on — the `lint` script runs with `--type-aware` backed by tsrs (see "Type-Aware Linting" below)

## Dependencies

Dev dependencies to install:

- `@cianfrani/oxlint-config`
- `oxlint`
- `tsrs`
- `oxfmt`
- `typescript`
- `@j178/prek`
- `knip`

## Detection Phase

First, assess the current state:

1. **Check for package.json** - Does one exist? Is a package-manager lockfile present?
2. **Check for existing linting** - Is there eslint, prettier, biome, or other tooling?
3. **Check for tsconfig.json** - Does one exist? If it sets `emitDecoratorMetadata: true`, set `"typescript/consistent-type-imports": "off"` — oxlint's `--fix` rewrites value imports to `import type` and erases the emitted metadata ([typescript-eslint#10200](https://github.com/typescript-eslint/typescript-eslint/issues/10200)).
4. **Check for .gitignore** - Does one exist, and does it ignore `node_modules`? oxlint walks the working tree and obeys `.gitignore`. Without `node_modules` ignored, the default lint command hangs trying to lint every dependency.
5. **Check for existing Knip/dead-code tooling** - Look for `knip.json`, `knip.jsonc`, `.knip.json`, `knip.ts`, `package.json#knip`, `depcheck`, `ts-prune`, or similar tools. If Knip already exists, preserve it and tune from findings rather than replacing it.
6. **Check for existing lint/format tooling and ask before changing it** - If eslint, prettier, biome, or similar is configured, ask the user now, before anything is installed or written:

   > I found existing [eslint/prettier/etc] configuration. Would you like me to:
   >
   > 1. Remove it and use oxlint/oxfmt instead
   > 2. Keep it alongside the new tooling
   > 3. Skip linting/formatting setup

   The answer decides how steps 1, 2 and 4 play out, so record it before moving on.

## Package Manager

Detect the package manager from the lockfile.

If no lockfile exists or multiple are present, ask the user which they prefer.

## Setup Steps

### 1. Install Dependencies

Add all seven as dev dependencies with the detected package manager:

```
@cianfrani/oxlint-config oxlint tsrs oxfmt typescript @j178/prek knip
```

The install saves `tsrs` as a range. Change it to the exact installed version in `package.json` before committing (reason in step 5).

`@cianfrani/oxlint-config` is a private package. A 404 from the registry means the project is not configured to read the registry that publishes it: the package manager exits 1 and installs **none** of the listed packages. Fix the registry (an `.npmrc` scoped to `@cianfrani`) or fall back to a `git+ssh://` dependency, then retry the command.

### 2. Create/Update Configs

Copy configs from the `references/` folder:

- `references/oxlintrc.json` → `.oxlintrc.json` (a thin stub — it `extends` the base config shipped in `@cianfrani/oxlint-config`; only per-project overrides live in the stub)
- `references/oxfmtrc.json` → `.oxfmtrc.json`
- `references/tsconfig.json` → `tsconfig.json`

The lint posture itself — error-only categories, the deliberate `"off"` list, complexity guardrails, test overrides, and the 12 quality rules — is **not copied**: it ships in `packages/oxlint-config/base.json` inside `@cianfrani/oxlint-config` (this repo is the source). The stub `extends` it; updates flow through the package manager, not through re-copying configs. If the project disagrees with the posture, the stub overrides — for example, if its tsconfig sets `emitDecoratorMetadata: true`, the stub sets `"typescript/consistent-type-imports": "off"`.

**Lint config posture.** Error, never warn — warnings are noise that gets ignored; either it's an issue or it isn't, so every enabled category (`correctness`, `suspicious`, `pedantic`, `style`, `perf`) and every explicit rule is `"error"`. Findings get fixed or suppressed with an explicit `// oxlint-disable` comment, never tolerated as background noise. The `"off"` rules are intentional — they kill formatter conflicts, wrong-environment rules, mutually-exclusive pairs that ping-pong under `--fix`, and cross-plugin double-reporting. The ping-pong pairs are: `no-ternary`/`prefer-ternary`, and the vitest `prefer-to-be-truthy`/`prefer-to-be-falsy` (which autofix `toBe(true)`→`toBeTruthy()`) vs `prefer-strict-boolean-matchers` (which autofixes it straight back) — all three sit in the Style category, so `style: error` turns them on together; disabling the two deprecated aliases keeps the strict matcher and ends the war. Don't re-enable an off without checking why it's off. One invisible trap: `plugins` _overwrites_ oxlint's defaults instead of extending them, so the list must name every default too (`eslint`, `typescript`, `unicorn`, `oxc`) — drop `oxc` and you silently lose its rules.

The stub `extends` the package config. Both the `extends` path and the package's `jsPlugins` path resolve against the file that names them, so the plugin loads through the stub with nothing copied. One thing the stub does **not** get is the extended config's `ignorePatterns` (measured on oxlint 1.97). That is invisible to consumers: oxlint has no built-in `node_modules` skip and obeys `.gitignore` instead, so once `node_modules/` is ignored (step 2a) the plugin files are never discovered. Only a repo that keeps the package source in-tree (this repo) needs a path-specific `ignorePatterns` entry in its own stub.

Two rules are worth knowing about before the first `--type-aware` run on an existing codebase, because they tend to produce most of the findings and are reasonable to turn off in the stub with a reason: `typescript/prefer-readonly-parameter-types` (fires on nearly every parameter) and `unicorn/no-null` (every `return null` sentinel; its fix is a semantic change, not a tidy-up). Treat them like any other posture disagreement: override in the stub, don't rewrite working code to satisfy a linter.

For tsconfig, make two adjustments:

- **Runtime types.** The reference config declares no runtime, so `tsc` fails on `console`, `process` and `fetch` until the project has types for one. For Node (or Bun), install `@types/node` (Bun projects can use `bun-types` instead) and add `"types": ["node"]` to `compilerOptions`; without it, type-aware lint also reports `no-unsafe-call` noise on every unresolved global instead of the real finding. For a browser project, add `"DOM"` to `lib` instead.
- Adjust the `@src/*` path mapping to match the project structure. The config has no `baseUrl` — TypeScript 6.0 deprecated it and TypeScript 7 does not support it, so `paths` values are relative (`./src/*`) and resolve from the tsconfig's location.\*

> \* **Version floors.** Relative `paths` without `baseUrl` works on TS 4.1+. This config's real floor is higher: `lib: ["ES2023"]` needs TS 5.0+, and `moduleResolution: nodenext` needs 4.7+. Dropping `baseUrl` did not lower compatibility — the old config already required 5.0+. To support an older TS, lower `lib` (e.g. `ES2022` reaches back to 4.7); the relative `paths` are fine down to 4.1.

### 2a. Ensure a .gitignore

The project **must** have a `.gitignore` that ignores `node_modules` (also ignore build output: `dist/`, `build/`, `coverage/`, and `.env`). oxlint obeys `.gitignore` to decide what to skip. Without `node_modules` ignored, `oxlint` walks the entire dependency tree and hangs. If a `.gitignore` exists, append the missing entries; otherwise create one.

### 2b. Quality plugin (anti-slop rules)

The 12 quality rules ship **inside `@cianfrani/oxlint-config`** — `packages/oxlint-config/quality/` in this repo, loaded by `jsPlugins` in `base.json`, adapted from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) via [nkzw-tech/oxlint-config](https://github.com/nkzw-tech/oxlint-config) (MIT). The rule table with what each one catches lives in `packages/oxlint-config/README.md` — keep that README updated when touching the rules; scaffolded projects read it through the package.

What matters at scaffold time:

- They are plain-AST rules — they run in the default syntactic `oxlint` pass, no type-aware backend. The package declares `oxlint >= 1.94` as its peer (the `jsPlugins` API is alpha but stable in practice for these rules).
- Nothing to copy — installing the dependency and `extends`-ing `base.json` wires everything. Updates flow through the package manager, not through re-vendoring.
- They are report-only (no autofixes) — they can't oscillate under `--fix`, and `--fix` convergence was verified (fixpoint after one pass, stable across an oxfmt round-trip). One interaction to know: inside a reducer, `unicorn/prefer-spread` co-fires with `quality/no-reduce-accumulator-copy`, and its suggested fix (`[...acc, x]`) still copies the accumulator — use `flatMap` or an iterator pipeline to satisfy both.
- `base.json` sets `ignorePatterns: ["quality/**"]` — the plugin is vendor code that would otherwise trip style rules (`unicorn/no-null` and friends). That entry only applies when `base.json` is the config in use; a stub that `extends` it does not inherit it (see step 2), and consumers do not need it, because their `.gitignore` already keeps oxlint out of `node_modules`.
- Knip: scaffolded projects never need an ignore — the plugin ships inside `node_modules`, which Knip skips. Only this repo (armor), where the plugin source sits in-tree, would add `"ignoreFiles": ["packages/oxlint-config/quality/**"]`.

### 3. Add Package Scripts

Merge scripts from `references/package-scripts.json` into the project's `package.json`. The scripts hold bare tool commands (`"check": "tsc --noEmit"`), so copy them as they are and run them with the detected package manager's script runner.

The reference scripts define `lint`, `lint:fix`, `format` and `format:check`. If the project chose to keep an existing linter or formatter (Detection step 6, option 2), do not overwrite its scripts of the same names: give the new ones distinct names (`oxlint`, `oxlint:fix`, `oxfmt`, `oxfmt:check`) and leave `lint` and `format` pointing at the tools the project already runs.

After installing, set `tsrs` to an exact version in `package.json` (the install command saves a range).

### 4. Handle Existing Tooling

Detection step 6 already asked the user what to do about existing tooling. Carry out that choice here (if they chose to skip, uninstall the lint and format dev dependencies added in step 1 and remove the configs from step 2). To remove ESLint or Prettier entirely, delete:

- `.eslintrc*`, `eslint.config.*`
- `.prettierrc*`, `prettier.config.*`
- Related packages from dependencies

### 5. Type-Aware Linting (on by default)

The scaffolded `lint` script ships with `--type-aware`, backed by **tsrs** — a Rust port of the TypeScript 7 compiler that also ships `tsrs-lint`, the backend oxlint drives (oxlint auto-detects it when installed; `oxlint-tsgolint` is the older Go backend, same flags). The curated type-aware rules (`no-floating-promises`, `no-misused-promises`, `no-unnecessary-type-assertion`, `no-unnecessary-condition`, `prefer-nullish-coalescing`, `prefer-optional-chain`, `strict-void-return`, `consistent-type-exports`, `no-deprecated`) live in `base.json` with everything else — nothing to add per project.

Why always-on: the pass costs roughly nothing at scaffold scale (measured: 0.52s syntactic vs 0.54s type-aware on 150 files, hot cache), and one strong lint beats two commands where people run the weak one by reflex and feel covered. Type-aware rules catch real runtime failures (floating promises, misused promises, unsafe assertions) that the syntactic pass is structurally blind to.

Two mechanical notes:

- Leave `--tsconfig` out of the scripts. Oxlint discovers the relevant `tsconfig.json` for each file on its own, for both the import plugin and the type-aware backend; the flag is only for a non-standard tsconfig name or location, and pinning one file gets in the way in monorepos. `--type-aware` is what engages tsrs.
- Enabling via the script flag (not `options.typeAware` in config) is deliberate: the pre-commit hook runs plain `oxlint`, so it stays fast and syntactic-only **by construction** — no second config to drift. The hook runs the syntactic pass over the whole project (the config passes no file paths, so each tool resolves its own file set) in milliseconds; `lint` in CI is the real gate.

Pin `tsrs` to an exact version in devDependencies. Its version _is_ the TypeScript release it ports, plus its own patch (`7.1.0-rc.3` while TypeScript 7.1 is a release candidate, then `7.1.0`, `7.1.1`; releases before November 2026 looked like `0.25.0-ts7.1.0-beta`). So a tsrs upgrade is a TypeScript upgrade for the lint backend: deliberate, in its own commit, never swept in by a routine `update`. It embeds its own compiler and does not use the project's `typescript` package — the two can be on different TypeScript versions.

`--type-aware` turns on the typescript plugin's **whole** type-aware rule set, not only the ones in `base.json`. Findings will surface from rules you never wrote down — commonly `typescript/prefer-readonly-parameter-types` (by far the loudest on an existing codebase), `typescript/unbound-method`, `typescript/no-redundant-type-constituents`, and `typescript/no-unsafe-type-assertion`. Decide each per project: fix the code, or set the rule `"off"` with a reason. (Example: `unbound-method` fires on every destructured method, so a codebase whose core pattern is `const { method } = ctx` turns it off rather than fight its own idiom.) Use `--type-aware --debug timings -f default` to see which rules cost the most before turning one off for performance; without `-f default` the timings table is dropped when output is piped.

The type-aware (`typescript/`) variants of five rules are `"off"` in `base.json` (`no-implied-eval`, `prefer-promise-reject-errors`, `require-await`, `prefer-includes`, `prefer-string-starts-ends-with`) and stay off even with `--type-aware` — an explicit `off` beats the category default. Only the `typescript/` variants are off: the syntactic `eslint/` and `unicorn/` twins of the same checks stay on, so the behaviour is still caught without the type-aware pass reporting it twice.

In monorepos, type-aware linting needs resolved types: install dependencies and build dependent workspace packages first (install, then build every workspace) so their `.d.ts` files exist, or the backend builds programs against missing shapes. On large repos, measure the pass before assuming parity with the syntactic runtime — program build cost scales with file count and dependency types.

To report type errors alongside lint findings, add `--type-check`. It reports type errors only for the files oxlint lints, from the TypeScript program the backend already built. Files that oxlint ignores are not checked, so it does not replace the `check` (`tsc --noEmit`) script.

Opting out per project: drop `--type-aware` from the `lint` script (and the `tsrs` devDep). The type-aware rules in `base.json` then no-op — they are inert without the flag, same as the five offs.

Without `tsrs` (or `oxlint-tsgolint`) installed, `--type-aware` fails fast with: `Failed to find type-aware linter executable. You may need to add the tsrs or oxlint-tsgolint package to your project?` — so it never silently no-ops.

### 6. Complexity Rules

The oxlint config includes complexity guardrails as errors with high defaults — they're meant to catch egregious cases, not nag on normal code (they're `"error"` like everything else, per the error-only posture):

| Rule                     | Default | What it limits                               |
| ------------------------ | ------- | -------------------------------------------- |
| `complexity`             | 20      | Cyclomatic complexity per function           |
| `max-params`             | 6       | Function parameters                          |
| `max-depth`              | 5       | Block nesting depth                          |
| `max-statements`         | 40      | Statements per function                      |
| `max-lines-per-function` | 150     | Lines per function (skips blanks + comments) |
| `max-nested-callbacks`   | 4       | Nested callback depth                        |
| `max-lines`              | 900     | Lines per file (skips blanks + comments)     |

In test files (`__tests__/**`, `*.test.ts`, `*.spec.ts`), `max-nested-callbacks`, `max-statements`, and `max-lines-per-function` are switched off, since `describe`/`it` nesting naturally inflates them. The same test override switches on four Vitest rules as errors: `require-hook`, `no-focused-tests`, `no-disabled-tests`, and `valid-expect`.

### 7. Oxfmt Config

The formatter config should include:

- `$schema` for editor validation
- explicit defaults for the style choices we want to standardize (`printWidth`, semicolons, quotes, trailing commas, line endings)
- `sortImports: true` so the formatter owns import ordering (the lint `sort-imports` rule is off to avoid fighting it)
- `sortPackageJson: true` to use Oxfmt's package.json ordering
- `ignorePatterns` for common generated output directories

Oxfmt also respects `.gitignore`, skips `node_modules` and lockfiles by default, and supports `.prettierignore` for compatibility. Prefer config-level `ignorePatterns` for new projects.

**oxfmt is pre-1.0 (beta).** Its formatting output can change between minor versions, which surfaces as a large reformatting diff on an otherwise unrelated change. Installing saves a caret range (`^0.82.0` at the time of writing), and for a `0.x` version a caret only allows patch bumps — so day-to-day installs are stable. The risk is a deliberate minor bump (`0.82` → `0.83`). When bumping oxfmt, do it in its own commit and run `format` so the reformat is isolated and reviewable. Pin the exact version (`oxfmt@0.82.0`, no caret) if you want zero drift until you choose to move.

### 8. Git Hooks with prek

Set up [prek](https://github.com/j178/prek) for a pre-commit hook that runs linting and formatting.

prek reads pre-commit's config schema. Local commands live under a `repo = "local"` entry, and each hook needs `id`, `name`, `language`, and `entry`. The flat `[[hooks]]` shape some docs show does not parse — prek rejects it with `missing field 'repos'`.

Create `prek.toml` in the project root:

```toml
[[repos]]
repo = "local"

[[repos.hooks]]
id = "oxlint"
name = "oxlint"
language = "system"
entry = "npx oxlint"
types_or = ["ts", "tsx", "javascript", "jsx"]
pass_filenames = false

[[repos.hooks]]
id = "oxfmt"
name = "oxfmt"
language = "system"
entry = "npx oxfmt --check"
types_or = ["ts", "tsx", "javascript", "jsx", "json"]
pass_filenames = false
```

`language = "system"` runs the command as-is (no managed toolchain), which is why the entries go through `npx`: it finds the project's local binaries under any package manager. `pass_filenames = false` lets each tool resolve its own file set rather than having staged paths appended. Use `types_or` (match any) not `types` (match all) — a file is never both `ts` and `tsx`.

Install the git hooks (prek needs a git repo, so run `git init` first if the project isn't one yet):

```bash
git init   # only if not already a git repo
npx prek install
```

Where the hook lands depends on the Git version. On Git 2.54+ prek registers it in Git config instead (`prek.managedhook` and `hook.prek-managed-pre-commit.*` in `.git/config`), so there is no `.git/hooks/pre-commit` file to look for; on older Git it writes the shim file.

Note: `prek install` exits 0 and registers the hook even when the config is malformed. It prints a parse warning, but nothing fails until commit time, so the warning is easy to miss. Verify with `npx prek validate-config prek.toml` (exit 1 on a malformed config; with no argument it checks nothing and exits 0) and `npx prek run --all-files` (proves the hooks run) after installing.

Add a `prepare` script so the hook installs automatically after a dependency install:

```json
"prepare": "prek install || true"
```

The `|| true` keeps Docker builds alive. `prepare` runs on every dependency install, but a build context has no `.git` (and `--omit=dev` has no prek binary), so a bare `prek install` would exit non-zero and kill the build. prek has no `HUSKY=0` skip. It honours `SKIP=<hook-id>` / `PREK_SKIP`, but those have to be set in the environment, so they are no help in a build context — `|| true` is the guard.

### 9. Dead Code & Dependency Hygiene with Knip

Set up [Knip](https://knip.dev) to find unused files, exports, dependencies, unlisted dependencies, unresolved imports, and unused binaries.

Knip is project-graph tooling, so the correct configuration depends on the repo's real entry points, framework conventions, generated files, workspace boundaries, public API surface, scripts, and dynamic imports. Do **not** stamp a large shared Knip config onto every repo. Prefer Knip's defaults first, then tune from actual findings.

The package scripts include:

```json
"knip": "knip",
"knip:production": "knip --production"
```

Do not create a Knip config by default unless the first run shows false positives or missing coverage. If configuration is needed, create `knip.jsonc` with the schema and tune only what the project needs:

```jsonc
{
  "$schema": "https://unpkg.com/knip@6/schema-jsonc.json",
}
```

One finding is expected on every scaffold: Knip reports `tsrs` as an unused dev dependency, because oxlint invokes it and nothing imports it. That is a known false positive, not something to fix by removing the package: add `"ignoreDependencies": ["tsrs"]` to `knip.jsonc`.

Common tuning:

- add missing runtime entry points to `entry`
- narrow analyzed source files with `project`
- use `ignoreFiles` for generated files, fixtures, or examples that should not count as unused files
- use `ignoreDependencies`, `ignoreUnresolved`, or `ignoreIssues` only for known false positives
- set `includeEntryExports: true` for private apps if unused exports from entry files should be reported
- usually leave `includeEntryExports` off for public libraries, where entry-file exports are public API
- rely on package-manager workspace detection before adding explicit `workspaces`
- prefer real workspace package dependencies over cross-workspace TypeScript path aliases or relative imports

Avoid broad `ignore` patterns. They hide too much. Prefer more specific configuration or better `entry` / `project` coverage.

Do not add Knip to the pre-commit hook. It is a whole-project maintenance check, not a staged-file check. Pre-push or CI enforcement is useful after the initial report is clean or intentionally configured.

### 10. Agent Instructions & Dependency Policy

Standardize the repo's agent-instructions file and record the dependency policy. `AGENTS.md` is the canonical file; `CLAUDE.md` is a symlink to it, so both tools read the same source.

Run the helper from the project root (an optional directory argument targets another folder):

```bash
bash <skill-path>/scripts/setup-agents-md.sh
```

It is idempotent and safe to re-run. It handles every starting state:

- only `CLAUDE.md` → renames it to `AGENTS.md`, links `CLAUDE.md` → `AGENTS.md`
- only `AGENTS.md` → links `CLAUDE.md` → `AGENTS.md`
- a reversed or mis-pointed symlink → repoints it
- both files with **different** content → refuses and asks you to merge by hand (never clobbers)

Then it appends the dependency policy to `AGENTS.md`, once, guarded by a `<!-- sow:dependency-policy -->` marker so re-runs don't duplicate it. The policy also tells future agents to run Knip before handoff when their changes affect the project graph.

The script doesn't carry that text inline — it appends [`assets/dependency-policy.md`](assets/dependency-policy.md) verbatim. That file is the exact content written to `AGENTS.md`. Read it to see what gets appended; edit it to change the policy. There is one copy, so nothing can drift.

## Verification

On a fresh setup, normalize formatting first — an existing codebase has not been run through oxfmt, so `format:check` would fail on every unformatted file and tell you nothing useful:

```bash
# Normalize formatting once (writes changes)
<pkg-manager> run format
```

Then verify:

```bash
# Type check
<pkg-manager> run check

# Lint
<pkg-manager> run lint

# Format check (should pass now)
<pkg-manager> run format:check

# Dead code and dependency hygiene audit
<pkg-manager> run knip
```

Read the results by kind, they are not the same signal:

- **`format:check` failures** mean files need formatting. The fix is running `format` — not a code problem. This is why you normalize first.
- **`check` (tsc) and `lint` failures** are real: existing code that does not meet the stricter type and lint standards. Report these to the user; they may need code changes, not just a reformat.
- **`knip` failures** are project-graph findings. For fresh projects, fix them immediately. For existing projects, classify the findings: fix obvious issues caused by setup, tune precise Knip config for false positives, and ask before deleting unrelated files, removing dependencies, or changing public exports.

In CI, run `format:check` (not `format`) so the build fails on unformatted code instead of silently rewriting it.

Always run `format` after `lint:fix`. Some autofixes (`curly`, `prefer-template`, `consistent-type-imports`) emit code in layout the formatter rejects, so a `format:check` straight after `lint:fix` fails. It settles in one `format` pass: the linter's fixes and the formatter converge and do not oscillate.
