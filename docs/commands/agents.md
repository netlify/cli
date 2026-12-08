---
title: Netlify CLI agents command
sidebar:
  label: agents
description: Manage Netlify AI agent tasks for automated development workflows
---

# `agents`

<!-- AUTO-GENERATED-CONTENT:START (GENERATE_COMMANDS_DOCS) -->
Manage Netlify AI agent tasks
The `agents` command will help you run AI agents on your Netlify sites to automate development tasks

Note: Agent tasks execute remotely on Netlify infrastructure, not locally. Use agents:logs, agents:answer and agents:follow-up to work with a run from here, and agents:pull to continue it locally.

**Usage**

```bash
netlify agents
```

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

| Subcommand | description  |
|:--------------------------- |:-----|
| [`agents:answer`](/commands/agents#agentsanswer) | Answer the questions an agent is waiting on  |
| [`agents:create`](/commands/agents#agentscreate) | Create and run a new agent task on your site  |
| [`agents:diff`](/commands/agents#agentsdiff) | Print the changes an agent run made as a patch  |
| [`agents:follow-up`](/commands/agents#agentsfollow-up) | Send an agent run more work  |
| [`agents:list`](/commands/agents#agentslist) | List agent tasks for the current site  |
| [`agents:logs`](/commands/agents#agentslogs) | Show what the agent did, command by command  |
| [`agents:pull`](/commands/agents#agentspull) | Continue an agent run locally  |
| [`agents:show`](/commands/agents#agentsshow) | Show details of a specific agent task  |
| [`agents:stop`](/commands/agents#agentsstop) | Stop a running agent task  |


**Examples**

```bash
netlify agents:create --prompt "Add a contact form"
netlify agents:list --status running
netlify agents:show 60c7c3b3e7b4a0001f5e4b3a
netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a --follow
netlify agents:pull 60c7c3b3e7b4a0001f5e4b3a
```

---
## `agents:answer`

Answer the questions an agent is waiting on
Without answers, prompts for them interactively; in a non-interactive shell it prints the questions and exits 4. For a multi-select question, pass a JSON array such as '["A","B"]'.

**Usage**

```bash
netlify agents:answer
```

**Arguments**

- id - agent run ID
- answers - one answer per question, in order ("-" skips a question)

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `instruction` (*string*) - guidance for the agent when skipping
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `session` (*string*) - session ID (defaults to the latest session)
- `skip` (*boolean*) - skip the questions and let the agent decide
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in
- `wait` (*boolean*) - follow the agent until it stops again

**Examples**

```bash
netlify agents:answer 60c7c3b3e7b4a0001f5e4b3a
netlify agents:answer 60c7c3b3e7b4a0001f5e4b3a "Create a menu page" "Email signup form" --wait
netlify agents:answer 60c7c3b3e7b4a0001f5e4b3a --skip --instruction "Use your best judgement"
```

---
## `agents:create`

Create and run a new agent task on your site

**Usage**

```bash
netlify agents:create
```

**Arguments**

- prompt - the prompt for the agent to execute

**Flags**

- `agent` (*string*) - agent type (claude, codex, antigravity)
- `branch` (*string*) - git branch to work on
- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `model` (*string*) - model to use for the agent
- `project` (*string*) - project ID or name (if not in a linked directory)
- `prompt` (*string*) - agent prompt
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:create
netlify agents:create "Fix the login bug"
netlify agents:create --prompt "Add dark mode" --agent claude
netlify agents:create -p "Update README" -a codex -b feature-branch
netlify agents:create "Add tests" --project my-site-name
```

---
## `agents:diff`

Print the changes an agent run made as a patch
Prints the whole run's changes, or one session's with --session. Output is a plain patch when piped, so it can go straight to git apply.

**Usage**

```bash
netlify agents:diff
```

**Arguments**

- id - agent run ID

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `session` (*string*) - only the changes made in this session
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a
netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a --session 60c7c3b3e7b4a0001f5e4b3b
netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a | git apply --3way
```

---
## `agents:follow-up`

Send an agent run more work
Starts a new session on the run with the same agent and model as the last one, unless overridden.

**Usage**

```bash
netlify agents:follow-up
```

**Arguments**

- id - agent run ID
- prompt - what the agent should do next

**Flags**

- `agent` (*string*) - agent type (claude, codex, antigravity)
- `ask` (*boolean*) - ask a question without letting the agent change files
- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `full` (*boolean*) - with --wait, show complete command output
- `json` (*boolean*) - output result as JSON
- `model` (*string*) - model to use for the agent
- `project` (*string*) - project ID or name (if not in a linked directory)
- `prompt` (*string*) - agent prompt
- `wait` (*boolean*) - follow the agent until it stops
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:follow-up 60c7c3b3e7b4a0001f5e4b3a "Also add a footer"
netlify agents:follow-up 60c7c3b3e7b4a0001f5e4b3a "Add tests" --wait
netlify agents:continue 60c7c3b3e7b4a0001f5e4b3a --ask "Which files did you change and why?"
```

---
## `agents:list`

List agent tasks for the current site

**Usage**

```bash
netlify agents:list
```

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `status` (*string*) - filter by status (new, running, done, error, cancelled)
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:list
netlify agents:list --status running
netlify agents:list --json
```

---
## `agents:logs`

Show what the agent did, command by command
Prints the activity log of the run's latest session (or --session). With --follow, streams new steps until the agent stops. Exits 0 when the agent finished, 4 when it is waiting for an answer, and 1 when it failed or was stopped.

**Usage**

```bash
netlify agents:logs
```

**Arguments**

- id - agent run ID

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `follow` (*boolean*) - keep streaming until the agent stops
- `full` (*boolean*) - show complete command output instead of the first lines
- `json` (*boolean*) - output as JSON (newline-delimited when following)
- `project` (*string*) - project ID or name (if not in a linked directory)
- `session` (*string*) - session ID (defaults to the latest session)
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a
netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a --follow
netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a --session 60c7c3b3e7b4a0001f5e4b3b --full
```

---
## `agents:pull`

Continue an agent run locally
Creates a git branch from the commit the run started on, commits the run's changes to it, and writes the run's history (prompts, answers to the agent's questions, and results) to .netlify/agent-runs/<id>.md for your local agent to read.

**Usage**

```bash
netlify agents:pull
```

**Arguments**

- id - agent run ID

**Flags**

- `branch` (*string*) - name of the branch to create (default: agents/<id>)
- `exclude` (*string*) - leave these files out of the applied changes (git apply --exclude patterns)
- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `no-commit` (*boolean*) - stage the changes on the new branch without committing them
- `project` (*string*) - project ID or name (if not in a linked directory)
- `session` (*string*) - pull the run as it was after this session
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:pull 60c7c3b3e7b4a0001f5e4b3a
netlify agents:pull 60c7c3b3e7b4a0001f5e4b3a --branch contact-page --exclude netlify.toml
```

---
## `agents:show`

Show details of a specific agent task

**Usage**

```bash
netlify agents:show
```

**Arguments**

- id - agent task ID to show

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:show 60c7c3b3e7b4a0001f5e4b3a
netlify agents:show 60c7c3b3e7b4a0001f5e4b3a --json
```

---
## `agents:stop`

Stop a running agent task

**Usage**

```bash
netlify agents:stop
```

**Arguments**

- id - agent task ID to stop

**Flags**

- `filter` (*string*) - For monorepos, specify the name of the application to run the command in
- `json` (*boolean*) - output result as JSON
- `project` (*string*) - project ID or name (if not in a linked directory)
- `debug` (*boolean*) - Print debugging information
- `auth` (*string*) - Netlify auth token - can be used to run this command without logging in

**Examples**

```bash
netlify agents:stop 60c7c3b3e7b4a0001f5e4b3a
```

---

<!-- AUTO-GENERATED-CONTENT:END -->
