import { chalk } from '../../utils/command-helpers.js'
import requiresSiteInfoWithProject from '../../utils/hooks/requires-site-info-with-project.js'
import type BaseCommand from '../base-command.js'
import type {
  AgentsAnswerOptionValues,
  AgentsCreateOptionValues,
  AgentsDiffOptionValues,
  AgentsFollowUpOptionValues,
  AgentsListOptionValues,
  AgentsLogsOptionValues,
  AgentsOptionValues,
  AgentsResumeOptionValues,
  AgentsShowOptionValues,
  AgentsStopOptionValues,
} from './option_values.js'

const agents = (_options: AgentsOptionValues, command: BaseCommand) => {
  command.help()
}

export const createAgentsCommand = (program: BaseCommand) => {
  program
    .command('agents:create')
    .alias('agents:run')
    .argument('[prompt]', 'the prompt for the agent to execute')
    .description('Create and run a new agent task on your site')
    .option('-p, --prompt <prompt>', 'agent prompt')
    .option('-a, --agent <agent>', 'agent type (`claude`, `codex`, `antigravity`, `opencode`)')
    .option('-m, --model <model>', 'model to use for the agent')
    .option('-b, --branch <branch>', 'git branch to work on')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .option('--json', 'output result as JSON')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:create',
      'netlify agents:create "Fix the login bug"',
      'netlify agents:create --prompt "Add dark mode" --agent claude',
      'netlify agents:create -p "Update README" -a codex -b feature-branch',
      'netlify agents:create "Add tests" --project my-site-name',
    ])
    .action(async (prompt: string, options: AgentsCreateOptionValues, command: BaseCommand) => {
      const { agentsCreate } = await import('./agents-create.js')
      await agentsCreate(prompt, options, command)
    })

  program
    .command('agents:list')
    .description('List agent tasks for the current site')
    .option('--json', 'output result as JSON')
    .option('-s, --status <status>', 'filter by status (new, running, done, error, cancelled)')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples(['netlify agents:list', 'netlify agents:list --status running', 'netlify agents:list --json'])
    .action(async (options: AgentsListOptionValues, command: BaseCommand) => {
      const { agentsList } = await import('./agents-list.js')
      await agentsList(options, command)
    })

  program
    .command('agents:show')
    .argument('<id>', 'agent task ID to show')
    .description('Show details of a specific agent task')
    .option('--json', 'output result as JSON')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:show 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:show 60c7c3b3e7b4a0001f5e4b3a --json',
    ])
    .action(async (id: string, options: AgentsShowOptionValues, command: BaseCommand) => {
      const { agentsShow } = await import('./agents-show.js')
      await agentsShow(id, options, command)
    })

  program
    .command('agents:stop')
    .argument('<id>', 'agent task ID to stop')
    .description('Stop a running agent task')
    .option('--json', 'output result as JSON')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples(['netlify agents:stop 60c7c3b3e7b4a0001f5e4b3a'])
    .action(async (id: string, options: AgentsStopOptionValues, command: BaseCommand) => {
      const { agentsStop } = await import('./agents-stop.js')
      await agentsStop(id, options, command)
    })

  program
    .command('agents:logs')
    .argument('<id>', 'agent run ID')
    .description(
      `Show what the agent did, command by command
Prints the activity log of the run's latest session (or --session). With --follow, streams new steps until the agent stops. Exits 0 when the agent finished, 4 when it is waiting for an answer, and 1 when it failed or was stopped.`,
    )
    .option('--session <session>', 'session ID (defaults to the latest session)')
    .option('-f, --follow', 'keep streaming until the agent stops')
    .option('--full', 'show complete command output instead of the first lines')
    .option('--json', 'output as JSON (newline-delimited when following)')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a --follow',
      'netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a --session 60c7c3b3e7b4a0001f5e4b3b --full',
    ])
    .action(async (id: string, options: AgentsLogsOptionValues, command: BaseCommand) => {
      const { agentsLogs } = await import('./agents-logs.js')
      await agentsLogs(id, options, command)
    })

  program
    .command('agents:answer')
    .argument('<id>', 'agent run ID')
    .argument('[answers...]', 'one answer per question, in order ("-" skips a question)')
    .description(
      `Answer the questions an agent is waiting on
Without answers, prompts for them interactively; in a non-interactive shell it prints the questions and exits 4. For a multi-select question, pass a JSON array such as '["A","B"]'.`,
    )
    .option('--session <session>', 'session ID (defaults to the latest session)')
    .option('--skip', 'skip the questions and let the agent decide')
    .option('--instruction <instruction>', 'guidance for the agent when skipping')
    .option('-w, --wait', 'follow the agent until it stops again')
    .option('--json', 'output result as JSON')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:answer 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:answer 60c7c3b3e7b4a0001f5e4b3a "Create a menu page" "Email signup form" --wait',
      'netlify agents:answer 60c7c3b3e7b4a0001f5e4b3a --skip --instruction "Use your best judgement"',
    ])
    .action(async (id: string, answers: string[], options: AgentsAnswerOptionValues, command: BaseCommand) => {
      const { agentsAnswer } = await import('./agents-answer.js')
      await agentsAnswer(id, answers, options, command)
    })

  program
    .command('agents:follow-up')
    .alias('agents:continue')
    .argument('<id>', 'agent run ID')
    .argument('[prompt]', 'what the agent should do next')
    .description(
      `Send an agent run more work
Starts a new session on the run with the same agent and model as the last one, unless overridden.`,
    )
    .option('-p, --prompt <prompt>', 'agent prompt')
    .option('-a, --agent <agent>', 'agent type (`claude`, `codex`, `antigravity`, `opencode`)')
    .option('-m, --model <model>', 'model to use for the agent')
    .option('--ask', 'ask a question without letting the agent change files')
    .option('-w, --wait', 'follow the agent until it stops')
    .option('--full', 'with --wait, show complete command output')
    .option('--json', 'output result as JSON')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:follow-up 60c7c3b3e7b4a0001f5e4b3a "Also add a footer"',
      'netlify agents:follow-up 60c7c3b3e7b4a0001f5e4b3a "Add tests" --wait',
      'netlify agents:continue 60c7c3b3e7b4a0001f5e4b3a --ask "Which files did you change and why?"',
    ])
    .action(
      async (id: string, prompt: string | undefined, options: AgentsFollowUpOptionValues, command: BaseCommand) => {
        const { agentsFollowUp } = await import('./agents-follow-up.js')
        await agentsFollowUp(id, prompt, options, command)
      },
    )

  program
    .command('agents:diff')
    .argument('<id>', 'agent run ID')
    .description(
      `Print the changes an agent run made as a patch
Prints the whole run's changes, or one session's with --session. Output is a plain patch when piped, so it can go straight to git apply. Run git apply from the repository root: in a subdirectory it skips files outside that directory.`,
    )
    .option('--session <session>', 'only the changes made in this session')
    .option('--json', 'output result as JSON')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a --session 60c7c3b3e7b4a0001f5e4b3b',
      'netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a | git apply --3way --allow-empty',
    ])
    .action(async (id: string, options: AgentsDiffOptionValues, command: BaseCommand) => {
      const { agentsDiff } = await import('./agents-diff.js')
      await agentsDiff(id, options, command)
    })

  program
    .command('agents:resume')
    .argument('<id>', 'agent run ID')
    .description(
      `Continue an agent run’s conversation with your local agent
Saves the run’s conversation where its agent’s CLI (Claude Code, Codex, Antigravity, OpenCode or Muse Code) looks for sessions, then opens it. With --json or in a non-interactive shell, prints the command that resumes it instead. Use agents:diff for the code.`,
    )
    .option('--session <session>', 'the conversation as it was after this session')
    .option('--stdout', 'print the agent’s own transcript (JSON lines) instead of saving it')
    .option('--output <dir>', 'save the agent’s raw session files to this directory instead')
    .option('--force', 'replace a local copy of this conversation that differs from the run')
    .option('--json', 'output result as JSON')
    .option('--project <project>', 'project ID or name (if not in a linked directory)')
    .hook('preAction', requiresSiteInfoWithProject)
    .addExamples([
      'netlify agents:resume 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a | git apply --3way --allow-empty && netlify agents:resume 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:resume 60c7c3b3e7b4a0001f5e4b3a --json',
      'netlify agents:resume 60c7c3b3e7b4a0001f5e4b3a --stdout | jq -c \'select(.type == "assistant")\'',
    ])
    .action(async (id: string, options: AgentsResumeOptionValues, command: BaseCommand) => {
      const { agentsResume } = await import('./agents-resume.js')
      await agentsResume(id, options, command)
    })

  const name = chalk.greenBright('`agents`')

  return program
    .command('agents')
    .description(
      `Manage Netlify AI agent tasks
The ${name} command will help you run AI agents on your Netlify sites to automate development tasks

Note: Agent tasks execute remotely on Netlify infrastructure, not locally. Use agents:logs, agents:answer, agents:follow-up and agents:diff to work with a run from here.`,
    )
    .addExamples([
      'netlify agents:create --prompt "Add a contact form"',
      'netlify agents:list --status running',
      'netlify agents:show 60c7c3b3e7b4a0001f5e4b3a',
      'netlify agents:logs 60c7c3b3e7b4a0001f5e4b3a --follow',
      'netlify agents:diff 60c7c3b3e7b4a0001f5e4b3a | git apply --3way --allow-empty',
    ])
    .action(agents)
}
