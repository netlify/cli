# Modular packages

We publish the CLI in two shapes from the same build.

- `netlify-cli` has every command built in. This is what most people install.
- `@netlify/cli-core` has the `netlify` binary, login, and project linking. We ship every other command in its own
  `@netlify/cli-<name>` package, which people install together with core.

The modular shape is for places where the full CLI is too large, such as an image that only needs one command.

```bash
npm install -g @netlify/cli-core @netlify/cli-blobs
```

We don't change anything in `src/` for the split. With `npm run build:modular` we read the compiled `dist/` directory
and write the packages to `dist-modular/`. Run `npm run build` on a clean `dist/` first.

## Where the code is

The code in this directory only runs when we build and publish. We don't ship it.

| File            | Purpose                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------- |
| `config.ts`     | Settings we choose by hand, such as the dependencies core may have                       |
| `imports.ts`    | Reading the imports of a compiled file                                                   |
| `owners.ts`     | Deciding which package each file ships in                                                |
| `plan.ts`       | Rewriting the imports that cross a package boundary, and listing what each package holds |
| `build.ts`      | Writing the packages and their tarballs to `dist-modular/`                               |
| `publish.ts`    | Publishing the tarballs                                                                  |
| `plan-error.ts` | The error for a broken rule of the split                                                 |

The code in `src/lib/modular/` runs inside core, when someone runs a command that core does not have.

| File          | Purpose                                                            |
| ------------- | ------------------------------------------------------------------ |
| `load.ts`     | Loading a command from its package. This is the only entry point   |
| `locate.ts`   | Finding a command package next to core or in our install directory |
| `install.ts`  | Installing a command package with npm on first use                 |
| `verify.ts`   | Checking what npm installed against the manifest in core           |
| `lock.ts`     | Letting one process install at a time                              |
| `contract.ts` | Package names and the manifest shape, shared with the build        |

## How we cut the packages

Each command has a small registration file, which we import in `src/commands/main.ts`. In that file we load the real
code of the command with `await import()` inside its action. We cut at that dynamic import.

1. **Core** is everything `bin/run.js` needs to start. That includes every registration file, so help, flags and
   completion work without any command package.
2. **A command package** gets the files that only that command reaches.
3. **A file that several commands share** moves into core when all its dependencies are in `core.allowedDependencies`.
   Otherwise it ships with one of the commands that use it, and the others depend on that command's package. We pick
   the command from `allowedCommandDependencies`. It is the one that all the others may depend on.

We then rewrite the imports that cross a package boundary. In a command we import core by name
(`@netlify/cli-core/dist/utils/command-helpers.js`). In core we load a command through
`loadCommandModule` in `src/lib/modular/load.ts`.

We fail the build, with a message that says what to change, when:

- a core file imports a dependency that is not in `core.allowedDependencies`. This is how we keep core small. Add to
  that list with care.
- an entry of `core.allowedDependencies` is no longer imported by any core file. Remove it from the list.
- a compiled file has no owner. A file that we load by path instead of with an import needs an entry in `pathLoaded`.
- a root dependency ends up in no package. Name the package that needs it in `extraDependencies`.
- several commands share a file that core can't have, and `allowedCommandDependencies` does not say which of them the
  others may depend on. Add the pair. Put the smaller command on the right, so that the large one depends on the small
  one and not the other way round.
- an import makes one command need another command's package, and the pair is not in `allowedCommandDependencies`.
  One import is enough to make a small command install a large one, so we list every pair we accept. Import a file
  that core can hold instead, or add the pair.

Run `npm run build:modular -- --explain` to see why each shared file stayed out of core.

## How we load a command

1. If the command package is installed next to core with the same version, we load it from there. Next to core means
   in a `node_modules` directory that core is also in.
2. Otherwise we look in our own install directory in the OS cache folder, under
   `command-packages/<version>-<hash of where core lives>`.
3. If it is not there, we stop and tell the user which package to install.

Someone can set `NETLIFY_CLI_AUTO_INSTALL=1` to have us install a missing command. In step 3 we then run `npm install`
inside our install directory, check what npm installed, and load it. After that we find the command in step 2, with
or without the variable.

We ship a `command-packages.json` file in core with the integrity of every command tarball of its release. After an
install we compare it with what npm recorded. We delete the install and stop if they differ.

We run npm with `--ignore-scripts`, so we run nothing from a download before we have checked it. A dependency that
only works after its install script has run will be broken in a command that we install this way. We don't check that
in the build, so look for `hasInstallScript` in `package-lock.json` when you add a dependency.

We run npm with the user's own npm settings, so a registry mirror or a proxy applies to these installs too.

## Versions

Core and the command packages always have the same version as `netlify-cli`, and we publish them together from one
commit.

In a command we import core by its package name, so a command works from any directory where Node.js can find core. We
import single files of core that way, such as `@netlify/cli-core/dist/utils/command-helpers.js`. Those files are not a
stable API, and they can change in any release. So we can only load a command that was built from the same commit as
core. We enforce that in three places.

- Each command package has core as a peer dependency with the exact version.
- We ignore a command package next to core that has another version.
- When we install a command ourselves, we ask npm for the exact version, and we check the integrity of the tarball.

There is no compatibility between versions to maintain. After an update of core, every command has to be installed
again with the new version.

Dependencies on other packages keep the ranges from the root `package.json`, like in `netlify-cli`. They are resolved
when someone installs a package.

## Releasing

We run the `publish-modular` job in `.github/workflows/release-please.yml` after `netlify-cli` is published. In it we
run `modular/publish.ts`, where we publish the command packages first and core last. A published core therefore
never points at a command that is not on the registry. We skip packages that are already published, so we can run the
job again after a failure.

A new command means a new package name. Before we can publish it, that package must exist on npm with this repository
set up as its trusted publisher.

## Tests

- In `tests/unit/modular/` we test the rules of the split.
- In `tests/unit/lib/modular/` we test how we find, install and check a command package, and the install lock.
- In `e2e/modular.e2e.ts` we publish the packages to a local registry and install them the ways a user would.
- In the `Modular Integration Tests` workflow we run the integration suite against the modular CLI. We install the
  tarballs into the checkout for that, so we test the modular CLI with the dependencies from our lockfile, like we
  test the full CLI in the other jobs. To do that locally, run
  `npm install --no-save dist-modular/tarballs/*.tgz` and point `NETLIFY_CLI_TEST_BIN` at
  `node_modules/@netlify/cli-core/bin/run.js`.
