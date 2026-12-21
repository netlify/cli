---
title: Netlify CLI command reference
description: All Netlify CLI commands
---

To get a list of commands, run

```
netlify help
```

To get a list of available sub-commands, arguments & flags run

```
netlify [command] help
```

## Running the CLI from an AI agent

Set `NETLIFY_AGENT` to the name of the AI agent or tool running the CLI, such as `claude-code` or `codex`, optionally with
a version (`my-agent@1.2.0`). Netlify uses it to attribute CLI usage and signups to that agent, and it takes precedence
over the markers agents set on their own, such as `AI_AGENT`.

Use only a product name and version. Never put a token, session ID, or other sensitive value in it: the value is sent to
Netlify and can appear in the login URL the CLI prints.

## Commands

<!-- AUTO-GENERATED-CONTENT:START (GENERATE_COMMANDS_LIST) -->
### [agents](/commands/agents)

Manage Netlify AI agent tasks

| Subcommand | description  |
|:--------------------------- |:-----|
| [`agents:answer`](/commands/agents#agentsanswer) | Answer the questions an agent is waiting on  |
| [`agents:create`](/commands/agents#agentscreate) | Create and run a new agent task on your site  |
| [`agents:diff`](/commands/agents#agentsdiff) | Print the changes an agent run made as a patch  |
| [`agents:follow-up`](/commands/agents#agentsfollow-up) | Send an agent run more work  |
| [`agents:list`](/commands/agents#agentslist) | List agent tasks for the current site  |
| [`agents:logs`](/commands/agents#agentslogs) | Show what the agent did, command by command  |
| [`agents:resume`](/commands/agents#agentsresume) | Continue an agent run’s conversation with your local agent  |
| [`agents:show`](/commands/agents#agentsshow) | Show details of a specific agent task  |
| [`agents:stop`](/commands/agents#agentsstop) | Stop a running agent task  |


### [api](/commands/api)

Run any Netlify API method

### [blobs](/commands/blobs)

Manage objects in Netlify Blobs

| Subcommand | description  |
|:--------------------------- |:-----|
| [`blobs:delete`](/commands/blobs#blobsdelete) | Deletes an object with a given key, if it exists, from a Netlify Blobs store  |
| [`blobs:get`](/commands/blobs#blobsget) | Reads an object with a given key from a Netlify Blobs store and, if it exists, prints the content to the terminal or saves it to a file  |
| [`blobs:list`](/commands/blobs#blobslist) | Lists objects in a Netlify Blobs store  |
| [`blobs:set`](/commands/blobs#blobsset) | Writes to a Netlify Blobs store an object with the data provided in the command or the contents of a file defined by the 'input' parameter  |


### [build](/commands/build)

Build on your local machine

### [claim](/commands/claim)

Claim an anonymously deployed site and link it to your account

### [clone](/commands/clone)

Clone a repository and link it to a Netlify project

### [completion](/commands/completion)

Generate shell completion script

| Subcommand | description  |
|:--------------------------- |:-----|
| [`completion:install`](/commands/completion#completioninstall) | Generates completion script for your preferred shell  |


### [connectors](/commands/connectors)

Manage the connectors of a project, or your own

| Subcommand | description  |
|:--------------------------- |:-----|
| [`connectors:connect`](/commands/connectors#connectorsconnect) | Connect a service to a project  |
| [`connectors:disconnect`](/commands/connectors#connectorsdisconnect) | Disconnect a service from a project, or one of your own from every project  |
| [`connectors:list`](/commands/connectors#connectorslist) | List the connectors of a project, or your own  |


### [create](/commands/create)

Create a new Netlify project using an AI agent

### [curl](/commands/curl)

Run curl (https://curl.se/) with access to projects behind Netlify team login protection

### [database](/commands/database)

Provision a production ready Postgres database with a single command

| Subcommand | description  |
|:--------------------------- |:-----|
| [`database status`](/commands/database#database-status) | Check the status of the database, including applied and pending migrations  |
| [`database init`](/commands/database#database-init) | Interactive setup: install the package, scaffold a starter migration, and verify the database  |
| [`database connect`](/commands/database#database-connect) | Connect to the database  |
| [`database reset`](/commands/database#database-reset) | Reset the local development database, removing all data and tables  |
| [`database migrations`](/commands/database#database-migrations) | Manage database migrations  |


### [deploy](/commands/deploy)

Deploy your project to Netlify

### [dev](/commands/dev)

Local dev server

| Subcommand | description  |
|:--------------------------- |:-----|
| [`dev:exec`](/commands/dev#devexec) | Runs a command within the netlify dev environment. For example, with environment variables from any installed add-ons  |


### [env](/commands/env)

Control environment variables for the current project

| Subcommand | description  |
|:--------------------------- |:-----|
| [`env:clone`](/commands/env#envclone) | Clone environment variables from one project to another  |
| [`env:get`](/commands/env#envget) | Get resolved value of specified environment variable (includes netlify.toml)  |
| [`env:import`](/commands/env#envimport) | Import and set environment variables from .env file  |
| [`env:list`](/commands/env#envlist) | Lists resolved environment variables for project (includes netlify.toml)  |
| [`env:set`](/commands/env#envset) | Set value of environment variable  |
| [`env:unset`](/commands/env#envunset) | Unset an environment variable which removes it from the UI  |


### [functions](/commands/functions)

Manage netlify functions

| Subcommand | description  |
|:--------------------------- |:-----|
| [`functions:build`](/commands/functions#functionsbuild) | Build functions locally  |
| [`functions:create`](/commands/functions#functionscreate) | Create a new function locally  |
| [`functions:invoke`](/commands/functions#functionsinvoke) | Trigger a function while in netlify dev with simulated data, good for testing function calls including Netlify's Event Triggered Functions  |
| [`functions:list`](/commands/functions#functionslist) | List functions that exist locally  |
| [`functions:serve`](/commands/functions#functionsserve) | Serve functions locally  |


### [init](/commands/init)

Configure continuous deployment for a new or existing project. To create a new project without continuous deployment, use `netlify sites:create`

### [link](/commands/link)

Link a local repo or project folder to an existing project on Netlify

### [login](/commands/login)

Login to your Netlify account

### [logs](/commands/logs)

View logs from your project

### [open](/commands/open)

Open settings for the project linked to the current folder

| Subcommand | description  |
|:--------------------------- |:-----|
| [`open:admin`](/commands/open#openadmin) | Opens current project admin UI in Netlify  |
| [`open:site`](/commands/open#opensite) | Opens current project url in browser  |


### [recipes](/commands/recipes)

Create and modify files in a project using pre-defined recipes

| Subcommand | description  |
|:--------------------------- |:-----|
| [`recipes:list`](/commands/recipes#recipeslist) | List the recipes available to create and modify files in a project  |


### [serve](/commands/serve)

Build the project for production and serve locally. This does not watch the code for changes, so if you need to rebuild your project then you must exit and run `serve` again.

### [sites](/commands/sites)

Handle various project operations

| Subcommand | description  |
|:--------------------------- |:-----|
| [`sites:create`](/commands/sites#sitescreate) | Create an empty project (advanced)  |
| [`sites:delete`](/commands/sites#sitesdelete) | Delete a project  |
| [`sites:list`](/commands/sites#siteslist) | List all projects you have access to  |
| [`sites:search`](/commands/sites#sitessearch) | Search for projects by name  |


### [status](/commands/status)

Print status information

| Subcommand | description  |
|:--------------------------- |:-----|
| [`status:hooks`](/commands/status#statushooks) | Print hook information of the linked project  |


### [switch](/commands/switch)

Switch your active Netlify account

### [teams](/commands/teams)

Handle various team operations

| Subcommand | description  |
|:--------------------------- |:-----|
| [`teams:list`](/commands/teams#teamslist) | List all teams you have access to  |


### [unlink](/commands/unlink)

Unlink a local folder from a Netlify project

### [watch](/commands/watch)

Watch for project deploy to finish


<!-- AUTO-GENERATED-CONTENT:END -->

## Agent detection

The CLI reads the `NETLIFY_AGENT` environment variable to learn which AI agent or tool is running it. Agents, MCP servers, and wrappers that invoke the CLI should set it to their name, optionally followed by `@` and a version:

```bash
NETLIFY_AGENT=claude-code@2.1.0 netlify deploy
```

Recognized values are `claude`, `codex`, `copilot`, `gemini`, `cursor`, `opencode`, `kiro`, `cline`, `amp`, `warp`, `claudeai`, and `chatgpt`, plus the aliases `claude-code`, `claude-ai`, `github-copilot`, `github-copilot-cli`, `github-copilot-vscode-agent`, `cursor-cli`, `gemini-cli`, `kiro-cli`, and `warp-oz`. Matching ignores case and treats `_` as `-`. Any other value is recorded as `other`. Characters other than letters, digits, `_`, `.`, and `-` are removed, and values are truncated to 64 characters.

The CLI also recognizes markers that agent products set on their own, such as `AI_AGENT`, `CODEX_CI`, and `GEMINI_CLI`. `NETLIFY_AGENT` takes precedence over all of them, even when its value isn't recognized.

### Login source

A program that runs `netlify login` on a user’s behalf can set `NETLIFY_LOGIN_SOURCE` so a sign-up is credited to it rather than to the CLI. The only recognized value is `mcp`, which the Netlify MCP server sets. Any other value is ignored and the login URL keeps `utm_source=cli`.

## Telemetry

The CLI sends usage telemetry and error reports to `cli.netlify.com`. Usage telemetry covers which commands run, their flags with sensitive values masked, the CLI and Node.js versions, the detected framework and package manager, the AI agent running the CLI, the CI platform, and where the auth token is stored (never the token itself).

To disable telemetry, run `netlify --telemetry-disable`, or set `NETLIFY_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1`. The environment variables also disable error reporting, and are the most reliable option in CI, where the setting saved by `--telemetry-disable` may not persist between runs.
