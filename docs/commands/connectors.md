---
title: Netlify CLI connectors command
sidebar:
  label: connectors
description: Connect third-party services to a project, for its agent runs or its live app
---

# `connectors`

<!-- AUTO-GENERATED-CONTENT:START (GENERATE_COMMANDS_DOCS) -->
Manage the connectors of a project, or your own
The `connectors` command connects third-party services to a project, for its agent runs or its live app, so they reach those services without API keys in the code.

**Usage**

```bash
netlify connectors
```

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

| Subcommand | description  |
|:--------------------------- |:-----|
| [`connectors:connect`](/commands/connectors#connectorsconnect) | Connect a service to a project  |
| [`connectors:disconnect`](/commands/connectors#connectorsdisconnect) | Disconnect a service from a project, or one of your own from every project  |
| [`connectors:list`](/commands/connectors#connectorslist) | List the connectors of a project, or your own  |


**Examples**

```bash
netlify connectors:list
netlify connectors:connect airtable --surface runtime
netlify connectors:disconnect airtable --surface runtime
```

---
## `connectors:connect`

Connect a service to a project
Opens the project's Connectors page, where you sign in to the service, and waits for the connection. Agent runs use it unless --surface runtime names the live app.

**Usage**

```bash
netlify connectors:connect
```

**Arguments**

- service - the connector to connect, such as `airtable`

**Flags**

- `check` (*boolean*) - report whether the service is connected, without opening the page
- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `surface` (*agent | runtime*) - what uses the connector: agent runs (default) or the live app
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify connectors:connect airtable
netlify connectors:connect airtable --surface runtime
netlify connectors:connect airtable --surface runtime --check
netlify connectors:connect airtable --project my-site-name
```

---
## `connectors:disconnect`

Disconnect a service from a project, or one of your own from every project
Without a linked project or --project, removes your own connection from every project that uses it.

**Usage**

```bash
netlify connectors:disconnect
```

**Arguments**

- service - the connector to disconnect, or the ID of one of your own

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `force` (*boolean*) - Bypasses prompts & Force the command to run.
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `surface` (*agent | runtime*) - what uses the connector: agent runs or the live app
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify connectors:disconnect airtable --surface runtime
netlify connectors:disconnect airtable --project my-site-name --force
```

---
## `connectors:list`

List the connectors of a project, or your own
Lists the connectors of the linked project or the one --project names. Anywhere else, lists your own connectors and the projects that use them.

**Usage**

```bash
netlify connectors:list
```

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify connectors:list
netlify connectors:list --project my-site-name
netlify connectors:list --json
```

---

<!-- AUTO-GENERATED-CONTENT:END -->
