import { Option } from 'commander'
import terminalLink from 'terminal-link'

import { validateGitRef } from '../../utils/validation.js'
import type BaseCommand from '../base-command.js'
import type { CloneOptionValues } from './option_values.js'

export const createCloneCommand = (program: BaseCommand) =>
  program
    .command('clone')
    // TODO(serhalp): When making this feature public, add this line:
    // When cloning a Netlify site without a connected repository, the repository will be cloned from Netlify's managed git service with automatic credential configuration.
    .description(
      `Clone a repository and link it to a Netlify project

You can clone from:
- A GitHub/GitLab repository URL or shorthand (e.g., owner/repo)
- A Netlify site name (e.g., my-site)
- A Netlify site URL (e.g., https://my-site.netlify.app)

When cloning a Netlify site that has a connected repository, the repository will be cloned from the connected source (GitHub, GitLab, etc.).


If you specify a target directory, the repo will be cloned into that directory. By default, a directory will be created with the name of the repo or site.`,
    )
    .argument('<repository>', 'Repository URL, GitHub shorthand (owner/repo), Netlify site name, or Netlify site URL')
    .argument('[targetDir]', 'directory in which to clone the repository - will be created if it does not exist')
    .option('--id <id>', 'ID of existing Netlify project to link to (only for GitHub/GitLab repos)')
    .option('--name <name>', 'Name of existing Netlify project to link to (only for GitHub/GitLab repos)')
    .addOption(
      new Option(
        '--ref <ref>',
        "Branch, tag or commit SHA to check out after cloning (default: the repository's default branch)",
      ).argParser(validateGitRef),
    )
    .addExamples([
      'netlify clone my-site-name',
      'netlify clone https://my-site.netlify.app',
      'netlify clone https://app.netlify.com/sites/my-site',
      'netlify clone vibecoder/next-unicorn',
      'netlify clone https://github.com/vibecoder/next-unicorn.git',
      'netlify clone git@github.com:vibecoder/next-unicorn.git',
      'netlify clone vibecoder/next-unicorn ./next-unicorn-shh-secret',
      'netlify clone --id 123-123-123-123 vibecoder/next-unicorn',
      'netlify clone --name my-project-name vibecoder/next-unicorn',
      'netlify clone my-site-name ./local-folder',
      'netlify clone my-site-name --ref my-branch',
      'netlify clone vibecoder/next-unicorn --ref v1.2.3',
      'netlify clone vibecoder/next-unicorn --ref 1a2b3c4',
    ])
    .addHelpText('after', () => {
      const docsUrl = 'https://docs.netlify.com/cli/get-started/#link-and-unlink-sites'
      return `For more information about linking projects, see ${terminalLink(docsUrl, docsUrl, { fallback: false })}\n`
    })
    .action(async (repo: string, targetDir: string | undefined, options: CloneOptionValues, command: BaseCommand) => {
      const { clone } = await import('./clone.js')
      await clone(options, command, { repo, targetDir })
    })
